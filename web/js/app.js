// 应用入口，负责串起摄像头/模拟源、单帧推理链路、状态机与各视图模块
import { CONFIG, loadUserConfig } from './config.js';
import { $, setText, setAttr } from './util/dom.js';
import { fmtDuration } from './util/math.js';
import { TimeWindow } from './util/ring-buffer.js';

import { SessionStateMachine, SessionState, SessionEvent } from './core/session-state-machine.js';
import { RenderLoop } from './core/render-loop.js';
import { FaceEngine } from './core/face-engine.js';
import { FeatureExtractor } from './core/features.js';
import { Calibrator, CalibState } from './core/calibration.js';
import { IndicatorEngine } from './core/indicators.js';
import { FusionEngine } from './core/fusion.js';
import { AlarmSystem } from './core/alarm.js';
import { SessionRecorder } from './core/recorder.js';
import { SimulatedDriver } from './core/sim-driver.js';
import { evaluateFaceQuality, LightingMonitor } from './core/quality.js';

import { Overlay } from './ui/overlay.js';
import { Dashboard } from './ui/dashboard.js';
import { Timeline } from './ui/timeline.js';
import { ReportView } from './ui/report.js';
import { SettingsPanel } from './ui/settings.js';
import { AnalysisPanel } from './ui/analysis-ui.js';
import { EvaluationPanel } from './ui/evaluation-ui.js';
import { SessionStage } from './ui/session-stage.js';
import { AlarmVisuals } from './ui/alarm-visuals.js';
import { AppChrome } from './ui/app-chrome.js';
import { WorkbenchCharts } from './ui/workbench-charts.js';
import { FramePresenter } from './ui/frame-presenter.js';
import { bindVideoControls } from './ui/video-controls.js';
import { exportSessionJson, exportSessionCsv, exportReportHtml } from './ui/export-report.js';
import { ViewRouter } from './ui/view-router.js';
import { createSettingsHandlers } from './ui/settings-wiring.js';
import {
  bootEngine,
  startCamera,
  switchCamera,
  setSimulate,
  cancelStart,
  resetSession,
  stopSession,
  failStart,
} from './ui/session-actions.js';
import { toast, toastOk, toastWarn, toastConfirm } from './ui/toast.js';
import { initMotion } from './ui/motion.js';
import { installTestHooks } from './test-hooks.js';

class App {
  constructor() {
    // 必须先载入本地配置，后续模块构造时会读 CONFIG
    loadUserConfig();

    this.sm = new SessionStateMachine();
    this.engine = new FaceEngine();
    this.camera = null;
    this.extractor = new FeatureExtractor();
    this.calibrator = new Calibrator();
    this.indicators = new IndicatorEngine();
    this.fusion = new FusionEngine();
    this.alarm = new AlarmSystem();
    this.recorder = new SessionRecorder();
    this.sim = new SimulatedDriver();
    this.lighting = new LightingMonitor();

    this.calib = null;
    this.lastFeat = null;
    this.lastInd = null;
    this.lastFusion = null;
    this.deviceInfo = null;

    this.simulate = false;
    this.lastFrameAt = 0;
    this.startAbort = false;
    this._seq = 0;
    this._wd = makeWatch();
    this.rawWin = new TimeWindow(CONFIG.window.waveSec * 1000, 40);

    this.loop = new RenderLoop({
      onFrame: (now) => this._tick(now),
      targetFps: () => CONFIG.capture.targetFps,
    });

    this._initUi();
    this.charts = new WorkbenchCharts({ onResize: () => this._onResize() });
    this.stage = new SessionStage();
    this.alarmUi = new AlarmVisuals();
    this.chrome = new AppChrome({
      video: this.video,
      onThemeChanged: () => this._onTheme(),
      onLayoutChanged: () => this._onResize(),
    });
    this.router = new ViewRouter(this);
    this.presenter = new FramePresenter(this);

    this._bindUi();
    this.router.bind();
    this.chrome.syncButtonStates();
    this.chrome.initTheme();
    this.chrome.initProMode();

    this.chrome.bindCrossTabSync(() => {
      setText($('#sPerclos'), `最近 ${CONFIG.window.perclosSec} 秒`);
      this.settings._build();
      this.settings._syncSwitches();
    });

    this.showIdleStage();
    this.preflight = null;
    this._runPreflight();
    initMotion();
  }

  get state() {
    return this.sm.state;
  }

  isRunning() {
    return this.sm.is(SessionState.RUNNING);
  }

  _initUi() {
    this.video = $('#video');
    this.overlay = new Overlay($('#overlay'));
    this.dash = new Dashboard();
    this.timeline = new Timeline('timeline', 'eventCount');
    this.report = new ReportView({
      onStart: () => this.start(false),
      onDemo: () => {
        this.settings.swSimulate.checked = true;
        this._setSimulate(true, 'awake');
        if (this.sm.is(SessionState.IDLE, SessionState.REPORT, SessionState.ERROR)) {
          this.start(true);
        }
      },
      onToggleProMode: () => this.chrome && this.chrome.toggleProMode(),
    });
    this.analysis = new AnalysisPanel(() => this.recorder.samples);
    this.evaluation = new EvaluationPanel(
      () => this.engine,
      () => this._bootEngine()
    );
    this.settings = new SettingsPanel(createSettingsHandlers(this));
    setText($('#sPerclos'), `最近 ${CONFIG.window.perclosSec} 秒`);
  }

  _bindUi() {
    $('#btnStart').addEventListener('click', () => this.start(false));
    $('#btnProMode').addEventListener('click', () => this.chrome.toggleProMode());
    $('#btnPause').addEventListener('click', () => this.togglePause());
    $('#btnStop').addEventListener('click', () => this._confirmStop());
    $('#btnRecalib').addEventListener('click', () => this.recalibrate());
    $('#btnTheme').addEventListener('click', () => this.chrome.toggleTheme());

    bindVideoControls(this);

    $('#btnFilterEvents').addEventListener('click', (ev) => {
      const onlyAbn = !this.timeline.onlyAbnormal;
      this.timeline.setFilter(onlyAbn);
      ev.currentTarget.textContent = onlyAbn ? '显示全部' : '仅看异常';
    });

    $('#btnExportJson').addEventListener('click', () => {
      exportSessionJson(this.recorder, {
        lastInd: this.lastInd,
        lastFusion: this.lastFusion,
        meta: this._engineMeta(),
      });
    });
    $('#btnExportCsv').addEventListener('click', () => exportSessionCsv(this.recorder));
    $('#btnPrint').addEventListener('click', () => exportReportHtml(this.recorder));
    $('#btnBackWork').addEventListener('click', () => this.start(this.simulate));

    this.alarm.onVisualAlarm = (lv) => this.alarmUi.flash(lv);
    this.alarm.onRecovery = (ev) => this.alarmUi.notifyRecovery(ev);

    // 采样只放内存，跑检测时弹窗拦一下误关标签页
    window.addEventListener('beforeunload', (ev) => {
      if (!this.sm.is(SessionState.RUNNING, SessionState.CALIBRATING, SessionState.PAUSED)) return;
      ev.preventDefault();
      ev.returnValue = '';
    });
  }

  async _runPreflight() {
    try {
      const { runPreflight, preflightSummaryLabel } = await import('./core/preflight.js');
      this.preflight = await runPreflight();

      const listEl = $('#preflightList');
      if (!listEl) return;
      const statusLabels = { ok: '正常', warn: '降级', fail: '异常' };
      const nodes = [];
      for (let i = 0; i < this.preflight.items.length; i++) {
        const item = this.preflight.items[i];
        const li = document.createElement('li');
        li.className = 'preflight-item';
        li.dataset.status = item.status;

        const dot = document.createElement('span');
        dot.className = 'preflight-dot';
        const labelEl = document.createElement('span');
        labelEl.className = 'preflight-label';
        labelEl.textContent = item.label;
        const statusEl = document.createElement('span');
        statusEl.className = 'preflight-status';
        statusEl.textContent = statusLabels[item.status];
        const detailEl = document.createElement('span');
        detailEl.className = 'preflight-detail';
        detailEl.textContent = item.detail;

        li.append(dot, labelEl, statusEl, detailEl);
        nodes.push(li);
      }
      listEl.replaceChildren(...nodes);

      const titleEl = $('#preflightTitle');
      if (titleEl) titleEl.textContent = `启动自检 · ${preflightSummaryLabel(this.preflight.summary)}`;
    } catch (err) {
      const listEl = $('#preflightList');
      if (listEl) listEl.textContent = `自检未完成：${String(err && err.message ? err.message : err)}`;
    }
  }

  _onResize() {
    this.overlay.resize();
    this.charts.resizeAll();
    this.drawCharts(performance.now());
    this.report.redraw();
  }

  _onTheme() {
    this.overlay.refreshTheme();
    this.charts.refreshColors();
    this.drawCharts(performance.now());
    this.report.redraw();
  }

  drawCharts(now) {
    const waves = this.indicators.waveforms();
    this.charts.draw({ ...waves, raw: this.rawWin.toArray() }, this.calib, now);
  }

  showIdleStage() {
    this.stage.showIdle(() => this.start(false));
  }

  _engineMeta() {
    return {
      delegate: this.simulate ? '模拟' : this.engine.delegate,
      avgMs: this.engine.avgInferMs,
      frames: this.engine.stats.infer,
    };
  }

  async start(skipCalib = false) {
    if (this.sm.is(SessionState.RUNNING, SessionState.CALIBRATING, SessionState.BOOTING)) {
      this.router.gotoView('viewWork');
      toast('已有进行中的检测', '已回到工作台；如需重新开始，请先结束当前检测', 'info', 3600);
      return;
    }
    if (this.sm.is(SessionState.PAUSED)) {
      this.router.gotoView('viewWork');
      toast('检测处于暂停状态', '已回到工作台；点“继续”恢复检测，或先结束再重新开始', 'info', 3600);
      return;
    }

    if (this.sm.is(SessionState.REPORT)) {
      resetSession(this);
      this.report.resetReport();
    }
    if (!this.sm.send(SessionEvent.START)) return;

    this.startAbort = false;
    // await 回来对一遍序号，免得旧启动流程晚返回把新会话盖掉
    const seq = ++this._seq;
    this.router.switchView('viewWork');
    this.stage.showBoot();
    this.dash.setStatus('正在初始化', 'var(--warn)', true);

    // 等完模型再 unlock 会丢掉点击手势，AudioContext 容易被浏览器挂起
    await this.alarm.unlock();
    if (this._isAborted(seq)) return;

    try {
      if (this.simulate) {
        this.deviceInfo = { label: '模拟驾驶员（合成特征）', width: 0, height: 0 };
      } else {
        // 趁用户点击手势还没过期先把摄像头拉起来，和引擎加载并行
        const camJob = this._openCam();
        // 先挂空 catch，防止引擎先报错时控制台冒 unhandledrejection
        camJob.catch(() => {});

        try {
          await this._bootEngine();
        } catch (err) {
          await camJob.catch(() => {});
          throw err;
        }
        if (this._isAborted(seq)) return;

        // 引擎已就绪后单独给摄像头留 40s 兜底，避免权限弹窗或驱动卡死一直转圈
        let timeoutId = null;
        try {
          await Promise.race([
            camJob,
            new Promise((_, reject) => {
              timeoutId = setTimeout(() => {
                reject(
                  new Error(
                    '摄像头启动超时（引擎已就绪，等待摄像头 40 秒无响应）。' +
                      '请确认已授权摄像头权限，关闭其他占用摄像头的程序后重试。'
                  )
                );
              }, 40000);
            }),
          ]);
        } finally {
          if (timeoutId !== null) clearTimeout(timeoutId);
        }
        if (this._isAborted(seq)) return;
      }
    } catch (err) {
      if (this._isAborted(seq)) return;
      failStart(this, err);
      return;
    }

    this.overlay.resize();
    this.charts.resizeAll();

    if (skipCalib || this.simulate) {
      this.calib = this.simulate ? SimulatedDriver.calibration() : this.calibrator.useFallback();
      if (!this.sm.send(SessionEvent.BEGIN_RUNNING, { calibration: this.calib, simulated: this.simulate })) return;
      this._beginRunning();
      if (!this.simulate) toastWarn('已跳过校准', '改用通用固定阈值，不同人的眼型差异可能带来误判');
      return;
    }

    if (!this.sm.send(SessionEvent.BEGIN_CALIBRATION)) return;
    this._goCalib();
  }

  _isAborted(seq) {
    if (seq !== undefined && seq !== this._seq) return true;
    if (!this.startAbort) return false;
    if (this.camera) this.camera.stop();
    cancelStart(this, '已取消启动');
    return true;
  }

  _bootEngine() {
    return bootEngine(this);
  }

  async _openCam() {
    await startCamera(this);
    if (this.camera) this.camera.onTrackLost = (err) => this._onTrackLost(err);
  }

  _switchCamera(id) {
    return switchCamera(this, id);
  }

  _goCalib() {
    this._resetWatch();
    this.extractor.reset();
    this.calibrator.start(performance.now());
    this.stage.showCalibrating(() => {
      if (this.state !== SessionState.CALIBRATING) return;
      this.calib = this.calibrator.useFallback();
      if (!this.sm.send(SessionEvent.BEGIN_RUNNING, { calibration: this.calib })) return;
      this._beginRunning();
      toastWarn('已跳过校准', '改用通用固定阈值，不同人的眼型差异可能带来误判');
    });
    this.dash.setStatus('校准中', 'var(--warn)', true);
    this.loop.start();
  }

  recalibrate() {
    if (this.simulate) {
      toastWarn('演示模式无需校准');
      return;
    }
    if (!this.sm.send(SessionEvent.RECALIBRATE)) {
      toast('当前无法重新校准', '重新校准只在检测进行中或暂停时可用', 'info', 3200);
      return;
    }
    // 重新校准相当于开启新基准，顺手清掉旧滑窗与时间轴免得前后口径混在一起
    this.indicators.reset();
    this.fusion.reset();
    this.alarm.reset();
    this.rawWin.clear();
    this.timeline.clear();
    this._goCalib();
  }

  _resetWatch() {
    this._wd = makeWatch();
    this.lighting.reset();
  }

  _beginRunning() {
    this._resetWatch();
    this.stage.hide();
    this.extractor.reset();
    this.indicators.reset();
    this.fusion.reset();
    this.alarm.reset();
    this.rawWin.clear();
    this.timeline.clear();
    this.timeline.setBase(performance.now());
    this.recorder.begin(this.calib, this.deviceInfo);
    this._setPauseBtn(true);
    this.dash.updateCalibration(this.calib, {
      avgMs: this.engine.avgInferMs,
      delegate: this.simulate ? '模拟' : this.engine.delegate || '--',
    });
    this.dash.setStatus(this.simulate ? '演示中' : '检测中', 'var(--ok)', true);
    this.loop.start();
  }

  togglePause() {
    this._autoPaused = false;
    if (this.sm.send(SessionEvent.PAUSE)) {
      this.loop.stop();
      this.stage.showPaused();
      this._setPauseBtn(false);
      this.dash.setStatus('已暂停', 'var(--text-tertiary)', false);
    } else if (this.sm.send(SessionEvent.RESUME)) {
      this.stage.hide();
      this._setPauseBtn(true);
      this.dash.setStatus(this.simulate ? '演示中' : '检测中', 'var(--ok)', true);
      this.loop.start();
    } else {
      toast('当前没有进行中的检测', '会话未开始或已结束，无法暂停或继续', 'info', 3200);
    }
  }

  _setPauseBtn(running) {
    setAttr($('#pauseIcon'), 'href', running ? '#i-pause' : '#i-play');
    setText($('#pauseLabel'), running ? '暂停' : '继续');
  }

  async _confirmStop() {
    if (this.sm.is(SessionState.RUNNING, SessionState.PAUSED)) {
      const elapsedMs = this.lastInd
        ? this.lastInd.sessionMs
        : this.recorder.startedPerf
          ? performance.now() - this.recorder.startedPerf
          : 0;
      if (elapsedMs >= 30000) {
        const ok = await toastConfirm(
          '结束本次检测？',
          `已持续检测 ${fmtDuration(elapsedMs)}，结束后将停止采集并生成完整检测报告。`,
          { confirmText: '结束并生成报告', cancelText: '继续检测' }
        );
        if (!ok || !this.sm.is(SessionState.RUNNING, SessionState.PAUSED)) return;
      }
    }
    this.stop();
  }

  stop() {
    stopSession(this);
  }

  _setSimulate(on, startStage = null) {
    setSimulate(this, on, startStage);
  }

  // 单帧主链路: 特征提取 -> 标定/检测 -> 滑窗指标与融合 -> 报警和界面刷新
  _tick(now) {
    this.lastFrameAt = now;
    this.presenter.trackFps(now);
    this.presenter.checkFrameRateHealth(now);

    const aspect = this.camera ? this.camera.aspect : 4 / 3;
    let feat;
    if (this.simulate) {
      feat = this.sim.frame(now);
    } else {
      const detection = this.engine.detect(this.video, now);
      if (!detection) {
        this._watchStall(now);
        return;
      }
      this._wd.lastInferAt = now;
      this._watchDark(now);
      feat = this.extractor.extract(detection, now, aspect);
    }
    this.lastFeat = feat;

    if (this.state === SessionState.CALIBRATING) {
      const done = this.calibrator.feed(feat, now);
      this.stage.updateCalibProgress(this.calibrator.progress(), feat.ok);
      this.presenter.drawOverlay(feat, { closed: false, mouthOpen: false });
      if (done) this._finishCalib();
      return;
    }
    if (this.state !== SessionState.RUNNING) return;

    const quality =
      !this.simulate && feat.ok
        ? {
            face: evaluateFaceQuality(feat.landmarks, aspect, feat, this.calib),
            lighting: this.lighting.evaluate(this.video, now),
          }
        : null;

    // 更新 PERCLOS / 眨眼 / 哈欠 / 点头窗口并算融合分
    const indicators = this.indicators.update(feat, this.calib, quality);
    const fusion = this.fusion.evaluate(indicators);
    this.indicators.pushScore(now, fusion.score);
    this.rawWin.push(now, fusion.raw);
    this.lastInd = indicators;
    this.lastFusion = fusion;

    const newEvents = this.indicators.drainNewEvents();
    if (newEvents.length > 0) {
      this.recorder.addEvents(newEvents);
      this.timeline.add(newEvents);
    }

    const reasonTag = fusion.override === 'critical_closure' ? '持续闭眼' : '';
    const alarmEvent = this.alarm.update(fusion.level, now, reasonTag);
    if (alarmEvent) {
      this.recorder.addEvent(alarmEvent);
      this.timeline.add([alarmEvent]);
      if (alarmEvent.type !== 'recovery' && !alarmEvent.suppressed) {
        this.alarmUi.notify(fusion.level, fusion, alarmEvent);
      }
    }

    this.recorder.sample(indicators, fusion, feat);
    this.presenter.present(feat, indicators, fusion, now);
  }

  // 4 秒没推理结果时，先补救暂停态、再提示 mute，最后才把 GPU 降成 CPU
  _watchStall(now) {
    const watch = this._wd;
    if (!watch.lastInferAt) watch.lastInferAt = now;
    if (now - watch.lastInferAt < 4000) return;

    const video = this.video;
    const cam = this.camera;

    if (video && video.srcObject && video.paused && cam && now - watch.lastPlayFixAt > 3000) {
      watch.lastPlayFixAt = now;
      cam.ensurePlaying(2).then(
        () => {
          watch.lastInferAt = performance.now();
          toast('画面已恢复播放', '刚才浏览器暂停了摄像头画面，系统已自动恢复', 'info', 2600);
        },
        (err) => {
          if (!this.sm.is(SessionState.CALIBRATING, SessionState.RUNNING)) return;
          failStart(
            this,
            new Error(
              '摄像头已授权，但浏览器拒绝播放画面（常见于 iPhone 低电量模式或浏览器自动播放限制）。请点击“重试”。',
              { cause: err }
            )
          );
        }
      );
      return;
    }

    if (cam && cam.stream && !cam.healthy && now - watch.mutedWarnedAt > 15000) {
      watch.mutedWarnedAt = now;
      toastWarn(
        '摄像头暂时没有画面',
        '设备可能被其他应用占用、隐私挡板关闭或系统暂停了供帧。若持续无画面，请在设置中切换摄像头。',
        6000
      );
    }

    if (!watch.cpuFallbackDone && this.engine.consecutiveFailures >= 20 && this.engine.delegate !== 'CPU') {
      watch.cpuFallbackDone = true;
      this.engine.fallbackToCpu().then((ok) => {
        if (ok) {
          watch.lastInferAt = performance.now();
          toastWarn('已切换为 CPU 推理', '当前显卡的 GPU 推理持续失败，系统已自动改用 CPU 模式（帧率可能略降）', 5200);
          this.dash.updateEngineInfo({ avgMs: this.engine.avgInferMs, delegate: 'CPU' });
        } else if (this.sm.is(SessionState.CALIBRATING, SessionState.RUNNING)) {
          failStart(
            this,
            new Error('推理引擎在当前设备上持续失败（GPU 与 CPU 模式均不可用）。请更新显卡驱动或更换浏览器后重试。')
          );
        }
      });
    }
  }

  // 连续多帧发黑且几乎无对比度，多半是盖了挡板或者误选了红外镜头
  _watchDark(now) {
    const watch = this._wd;
    const lighting = this.lighting.evaluate(this.video, now);
    // LightingMonitor 按间隔节流，同一批采样别重复累加
    if (!lighting || lighting.valid === null || watch.lastLightAt === this.lighting.lastAt) return;
    watch.lastLightAt = this.lighting.lastAt;

    watch.darkFrames = lighting.average < 8 && lighting.contrast < 6 ? watch.darkFrames + 1 : 0;
    if (watch.darkFrames >= 4 && now - watch.darkWarnedAt > 30000) {
      watch.darkWarnedAt = now;
      this.dash.setStatus('画面全黑', 'var(--warn)', true);
      toastWarn(
        '摄像头画面全黑',
        '摄像头已开启但画面没有内容：请检查镜头是否被遮挡 / 隐私挡板是否关闭；若电脑有多个摄像头（如红外摄像头），请在设置中切换到普通彩色摄像头。',
        8000
      );
    }
  }

  _onTrackLost(err) {
    if (this.simulate) return;
    // 已有一定样本就直接收尾出报告，别白跑一趟
    if (this.sm.is(SessionState.RUNNING, SessionState.PAUSED) && this.recorder.samples.length > 30) {
      toastWarn('摄像头连接已断开', '本次检测已提前结束并生成报告', 6000);
      stopSession(this);
      return;
    }
    if (!this.sm.is(SessionState.CALIBRATING, SessionState.RUNNING, SessionState.PAUSED, SessionState.BOOTING)) return;
    failStart(this, err);
  }

  _finishCalib() {
    const res = this.calibrator.result;
    this.calib = res;

    if (this.calibrator.state === CalibState.FAILED) {
      toastWarn('校准未成功', `${res.reason}，已改用通用标准。建议把光线调亮一点再重新校准。`);
    } else {
      toastOk('校准完成', `已记住你睁眼的样子，判定标准已按你的面部特征调整 · 质量${res.qualityLabel}`);
    }

    if (!this.sm.send(SessionEvent.CALIBRATION_DONE, { calibration: res })) return;
    // 注意 timeline record 要插在 _beginRunning() 之后，否则会被里面的 clear() 清掉
    this.stage.showCalibrated();
    this._beginRunning();
    this.timeline.add([
      {
        type: 'calibrated',
        ts: performance.now(),
        level: 'info',
        message: `睁眼基准 ${res.earBaseline.toFixed(3)}，闭眼判定线 ${res.earCloseThresh.toFixed(3)}`,
      },
    ]);
  }
}

function makeWatch() {
  return {
    lastInferAt: 0,
    lastPlayFixAt: 0,
    darkFrames: 0,
    darkWarnedAt: 0,
    mutedWarnedAt: 0,
    cpuFallbackDone: false,
    lastLightAt: 0,
  };
}

// 支持地址栏 ?demo=1 / mild / moderate 直接免摄像头进演示
function checkDemoQuery(inst) {
  const arg = new URLSearchParams(location.search).get('demo');
  if (!arg) return;
  const stage = ['awake', 'mild', 'moderate'].includes(arg) ? arg : 'awake';
  inst.settings.swSimulate.checked = true;
  inst.simulate = true;
  inst.sim.reset();
  inst.sim.setStartStage(stage);
  inst.start(true);
}

// 按 ?pwa=1/0 控制 Service Worker，默认不启用免得本地调试被缓存拖住
async function initPwa() {
  if (!('serviceWorker' in navigator)) return;
  const query = new URLSearchParams(location.search);

  try {
    if (query.get('pwa') === '0') {
      localStorage.removeItem('fatigue.pwa');
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(registrations.map((r) => r.unregister()));
      if ('caches' in window) {
        const names = await caches.keys();
        for (const name of names) await caches.delete(name);
      }
      console.log('[PWA] 已注销离线缓存服务并清理缓存');
      return;
    }

    const turnOn = query.get('pwa') === '1';
    if (turnOn) localStorage.setItem('fatigue.pwa', '1');
    if (localStorage.getItem('fatigue.pwa') !== '1') return;

    const showReady = (extra) => {
      toastOk(
        '离线模式已就绪',
        `已缓存首页与全部源码${extra ? `（${extra}）` : ''}，断网后仍可打开本页并运行演示模式。` +
          '真实摄像头检测需在线完成一次后才能离线使用（模型文件按需缓存）。',
        7000
      );
    };
    const showErr = () => {
      toastWarn(
        '离线资源准备失败',
        '部分文件未能缓存（网络中断或资源缺失）。请联网后刷新页面重试；访问 ?pwa=0 可关闭离线模式。',
        8000
      );
    };

    let notified = false;
    navigator.serviceWorker.addEventListener('message', (ev) => {
      const msg = ev.data || {};
      if (msg.type === 'SW_READY' && turnOn && !notified) {
        notified = true;
        showReady(msg.precached ? `${msg.precached} 个文件` : '');
      }
    });

    if (turnOn) {
      toast('正在准备离线资源…', '首页与全部源码将写入本地缓存，完成后会再次提示。', 'info', 4000);
    }

    const reg = await navigator.serviceWorker.register('./sw.js');
    console.log('[PWA] 离线缓存服务已注册:', reg.scope);

    const watchSw = (worker) => {
      if (!worker) return;
      worker.addEventListener('statechange', () => {
        if (worker.state === 'activated' && turnOn && !notified) {
          notified = true;
          showReady('');
        } else if (worker.state === 'redundant' && !navigator.serviceWorker.controller) {
          showErr();
        }
      });
    };

    watchSw(reg.installing);
    reg.addEventListener('updatefound', () => watchSw(reg.installing));

    // SW 之前已经激活过时不会再触发 statechange，这里补一次提示
    if (turnOn && reg.active && !reg.installing && !reg.waiting && !notified) {
      notified = true;
      showReady('');
    }
  } catch (err) {
    console.warn('[PWA] 离线缓存服务注册失败:', err);
    if (query.get('pwa') === '1') {
      toastWarn(
        '离线模式开启失败',
        'Service Worker 注册被浏览器拒绝（需 https 或 localhost）。不影响正常在线使用。',
        8000
      );
    }
  }
}

const app = new App();
installTestHooks(app, SessionState);
checkDemoQuery(app);
initPwa();

console.log('[system] 系统初始化完成（本地浏览器推理）');
