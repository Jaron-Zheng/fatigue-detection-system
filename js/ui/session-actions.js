import { $, setText, toggleClass } from '../util/dom.js';
import { CONFIG } from '../config.js';
import { SessionEvent, SessionState } from '../core/session-state-machine.js';
import { CameraSource } from '../core/face-engine.js';
import { SimulatedDriver } from '../core/sim-driver.js';
import { pushHistory, summaryToEntry } from '../core/history.js';
import { toast, toastOk, toastError } from './toast.js';

export async function bootEngine(app) {
  if (app.engine.ready) return;
  if (app._engineBooting) return app._engineBooting;

  const box = $('#bootBox');
  box.hidden = false;

  let pending = null;
  let raf = null;
  let tmr = null;

  function flush() {
    if (raf) {
      cancelAnimationFrame(raf);
      raf = null;
    }
    if (tmr) {
      clearTimeout(tmr);
      tmr = null;
    }
    if (!pending) return;

    const { text, percent, extra } = pending;
    pending = null;
    setText($('#bootMsg'), text);
    $('#bootBar').style.width = `${percent}%`;
    app.dash.setStatus(text, 'var(--warn)', true);
    if (extra && extra.step) {
      app.stage.updateBootStep(extra.step, extra.status || 'active', extra.detail || '');
    }
  }

  // 后台标签页 rAF 会停，补个 500ms 定时兜底防进度条卡死
  const onProgress = (text, percent, extra = {}) => {
    pending = { text, percent, extra };
    if (raf) cancelAnimationFrame(raf);
    raf = requestAnimationFrame(flush);
    if (tmr) clearTimeout(tmr);
    tmr = setTimeout(flush, 500);
  };

  function onVis() {
    if (!document.hidden) flush();
  }
  document.addEventListener('visibilitychange', onVis);

  app._engineBooting = (async () => {
    try {
      await app.engine.init(onProgress);
      flush();
      toastOk('推理引擎就绪', `${app.engine.delegate} 模式 · 模型已就绪`);
    } finally {
      document.removeEventListener('visibilitychange', onVis);
      box.hidden = true;
      app._engineBooting = null;
    }
  })();

  return app._engineBooting;
}

export async function startCamera(app) {
  if (!app.camera) app.camera = new CameraSource(app.video);
  app.dash.setStatus('正在开启摄像头', 'var(--warn)', true);

  let meta;
  try {
    meta = await app.camera.start(app._cameraId || null);
  } catch (err) {
    if (isSuperseded(err)) return;
    throw err;
  }

  // 等授权弹窗期间用户可能已经取消或切了演示，拿到流也得立刻关掉
  if (app.startAbort || app.simulate) {
    app.camera.stop();
    return;
  }

  app.deviceInfo = meta;
  if (app.camera.deviceId) app._cameraId = app.camera.deviceId;

  const cams = await app.camera.listCameras();
  app.settings.setCameras(cams, app._cameraId);
  toggleClass(app.video, 'mirrored', CONFIG.render.mirror);
  app.dash.setStatus('摄像头已就绪', 'var(--warn)', true);
}

export async function switchCamera(app, id) {
  const prevId = app._cameraId || null;
  app._cameraId = id || null;

  if (app.state !== 'running' && app.state !== 'paused' && app.state !== 'calibrating') return;
  if (app.simulate || !app.camera) return;

  try {
    app.camera.stop();
    await app.camera.start(app._cameraId);
    app.engine.resetStats();
    app.recalibrate();
    toastOk('已切换摄像头', '正在重新校准');
  } catch (e) {
    if (isSuperseded(e)) return;
    toastError('切换失败', e.message);

    // 切不过去就回滚原镜头，别让画面黑着
    app._cameraId = prevId;
    try {
      await app.camera.start(prevId);
      if (app.camera.deviceId) app._cameraId = app.camera.deviceId;
      toast('已恢复原摄像头', '切换未成功，继续使用原设备', 'info', 3000);
    } catch (e2) {
      if (isSuperseded(e2)) return;
      app._onTrackLost(e2);
    }
  }
}

export function setSimulate(app, on, startStage = null) {
  app.simulate = on;
  app.sim.reset();

  if (on) {
    if (app.camera) app.camera.stop();
    if (startStage) app.sim.setStartStage(startStage);
    if (app.settings && app.settings.open) app.settings.hide();

    toast(
      '演示模式已开启',
      '按预设剧本模拟一段由清醒到重度疲劳的过程，不使用摄像头' + stageTip(startStage),
      'info',
      4200
    );

    if (app.sm.send(SessionEvent.SIM_ENTER, { simulated: true })) {
      app.startAbort = true;
      app.loop.stop();
      app.calib = SimulatedDriver.calibration();
      app._beginRunning();
      app.router.gotoView('viewWork');
    }
  } else {
    toast('演示模式已关闭', '请重新开始检测以启用真实摄像头', 'info', 3000);
    if (app.sm.send(SessionEvent.SIM_EXIT)) {
      app.startAbort = true;
      if (app.camera) app.camera.stop();
      app.loop.stop();
      app.alarm.reset();
      app.alarmUi.hideVeil();
      app.overlay.clear();
      app.showIdleStage();
      app.dash.setStatus('未启动', 'var(--text-tertiary)', false);
    }
  }
}

export function resetSession(app) {
  app.indicators.reset();
  app.fusion.reset();
  app.alarm.reset();
  app.rawWin.clear();
  app.timeline.clear();
  app.lastInd = null;
  app.lastFusion = null;
  app.lastFeat = null;
  app.overlay.clear();
}

export function cancelStart(app, status = '未启动') {
  app.loop.stop();
  hideBootBox();
  app.sm.send(SessionEvent.CANCEL);
  app.alarm.reset();
  app.alarmUi.hideVeil();
  app.overlay.clear();
  app.timeline.clear();
  app.showIdleStage();
  app.dash.setStatus(status, 'var(--text-tertiary)', false);
}

export function failStart(app, err) {
  if (app.camera) app.camera.stop();
  hideBootBox();
  app.sm.send(SessionEvent.FAIL);
  app.loop.stop();
  app.alarm.reset();
  app.alarmUi.hideVeil();
  app.overlay.clear();
  app.timeline.clear();

  const msg = (err && err.message) || String(err);
  app.stage.showError(msg, {
    onRetry: () => app.start(false),
    onSimulate: () => {
      setSimulate(app, true);
      app.settings.swSimulate.checked = true;
      app.start(true);
    },
  });
  app.dash.setStatus('启动失败', 'var(--danger)', false);
  toastError('启动失败', msg);
  console.error(err);
}

export function stopSession(app) {
  if (app.sm.is(SessionState.BOOTING, SessionState.CALIBRATING)) {
    app.startAbort = true;
    if (app.camera) app.camera.stop();
    app.alarm.reset();
    app.alarmUi.hideVeil();
    cancelStart(app, '已取消启动');
    toast('已取消启动', '当前初始化/校准流程已停止', 'info', 2200);
    return;
  }

  if (!app.sm.send(SessionEvent.FINISH)) {
    toast('当前没有可结束的检测', '会话未开始或已结束', 'info', 3000);
    return;
  }

  app.loop.stop();
  app.recorder.end();
  if (app.camera) app.camera.stop();
  app.alarm.reset();
  app.alarmUi.hideVeil();
  app.dash.setStatus('已结束', 'var(--text-tertiary)', false);

  const sum = app.recorder.summary(app.lastInd, app.lastFusion, app._engineMeta());
  pushHistory(summaryToEntry(sum));
  // 先把报告页切出来再画图，不然 display:none 下 canvas 宽高都是 0
  app.router.switchView('viewReport');
  app.report.render(sum, app.recorder.samples);
  window.scrollTo({ top: 0, behavior: 'smooth' });
  toastOk('检测结束', `已生成报告 · 时长 ${sum.durationText}`);
}

function isSuperseded(err) {
  return Boolean(err && err.message === 'CAMERA_SUPERSEDED');
}

function hideBootBox() {
  const el = document.getElementById('bootBox');
  if (el) el.hidden = true;
}

function stageTip(stage) {
  if (stage === 'moderate') {
    return '，从中度疲劳阶段开始（约 30 秒后出现中度提醒，再约 40 秒升级为重度）';
  }
  return stage === 'mild' ? '，从轻度疲劳阶段开始' : '';
}
