// 会话生命周期动作：引擎启动、摄像头切换、演示开关、异常中止与收尾出报告
import { $, setText, toggleClass } from '../util/dom.js';
import { CONFIG } from '../config.js';
import { SessionEvent, SessionState } from '../core/session-state-machine.js';
import { CameraSource } from '../core/face-engine.js';
import { SimulatedDriver } from '../core/sim-driver.js';
import { pushHistory, summaryToEntry } from '../core/history.js';
import { toast, toastOk, toastError } from './toast.js';

/**
 * 初始化推理引擎并推进启动进度条
 * 重复进来直接复用进行中的 Promise
 */
export async function bootEngine(app) {
  if (app.engine.ready) return;
  if (app._engineBooting) return app._engineBooting;

  const panel = $('#bootBox');
  panel.hidden = false;

  let queued = null;
  let rafId = null;
  let timerId = null;

  function flush() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (timerId) {
      clearTimeout(timerId);
      timerId = null;
    }
    if (!queued) return;

    const { text, percent, extra } = queued;
    queued = null;
    setText($('#bootMsg'), text);
    $('#bootBar').style.width = `${percent}%`;
    app.dash.setStatus(text, 'var(--warn)', true);
    if (extra?.step) {
      app.stage.updateBootStep(extra.step, extra.status || 'active', extra.detail || '');
    }
  }

  // 切后台后 rAF 不跑了，挂个 500ms timer 兜着，免得进度卡住
  function pushStep(text, percent, extra = {}) {
    queued = { text, percent, extra };
    if (rafId) cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(flush);
    if (timerId) clearTimeout(timerId);
    timerId = setTimeout(flush, 500);
  }

  const handleVis = () => {
    if (!document.hidden) flush();
  };
  document.addEventListener('visibilitychange', handleVis);

  app._engineBooting = (async () => {
    try {
      await app.engine.init(pushStep);
      flush();
      toastOk('推理引擎就绪', `${app.engine.delegate} 模式 · 模型已就绪`);
    } finally {
      document.removeEventListener('visibilitychange', handleVis);
      panel.hidden = true;
      app._engineBooting = null;
    }
  })();

  return app._engineBooting;
}

// 开摄像头并顺手把设备列表同步进设置抽屉
export async function startCamera(app) {
  if (!app.camera) app.camera = new CameraSource(app.video);
  app.dash.setStatus('正在开启摄像头', 'var(--warn)', true);

  let info;
  const targetId = app._cameraId || null;
  try {
    info = await app.camera.start(targetId);
  } catch (err) {
    if (isSuperseded(err)) return;
    throw err;
  }

  // 等摄像头授权那会儿用户可能点了取消或者切演示，流拿回来直接停掉
  if (app.startAbort || app.simulate) {
    app.camera.stop();
    return;
  }

  app.deviceInfo = info;
  if (app.camera.deviceId) app._cameraId = app.camera.deviceId;

  const devices = await app.camera.listCameras();
  app.settings.setCameras(devices, app._cameraId);
  toggleClass(app.video, 'mirrored', CONFIG.render.mirror);
  app.dash.setStatus('摄像头已就绪', 'var(--warn)', true);
}

// 运行中换摄像头：清掉旧推理统计，重新走一遍个人校准
export async function switchCamera(app, id) {
  const oldId = app._cameraId || null;
  app._cameraId = id || null;

  const active = app.state === 'running' || app.state === 'paused' || app.state === 'calibrating';
  if (!active || app.simulate || !app.camera) return;

  try {
    app.camera.stop();
    await app.camera.start(app._cameraId);
    app.engine.resetStats();
    app.recalibrate();
    toastOk('已切换摄像头', '正在重新校准');
  } catch (err) {
    if (isSuperseded(err)) return;
    toastError('切换失败', err.message);

    // 新镜头起不来就退回原来的，别黑屏
    app._cameraId = oldId;
    try {
      await app.camera.start(oldId);
      if (app.camera.deviceId) app._cameraId = app.camera.deviceId;
      toast('已恢复原摄像头', '切换未成功，继续使用原设备', 'info', 3000);
    } catch (fallbackErr) {
      if (isSuperseded(fallbackErr)) return;
      app._onTrackLost(fallbackErr);
    }
  }
}

/** 切换演示模式；打开时先停真实摄像头再直接进入模拟态 */
export function setSimulate(app, on, startStage = null) {
  app.simulate = on;
  app.sim.reset();

  if (!on) {
    clearDemoQuery();
    toast('演示模式已关闭', '请重新开始检测以启用真实摄像头', 'info', 3000);
    if (!app.sm.send(SessionEvent.SIM_EXIT)) return;
    app.startAbort = true;
    if (app.camera) app.camera.stop();
    app.loop.stop();
    app.alarm.reset();
    app.alarmUi.hideVeil();
    app.overlay.clear();
    app.showIdleStage();
    app.dash.setStatus('未启动', 'var(--text-tertiary)', false);
    return;
  }

  if (app.camera) app.camera.stop();
  if (startStage) app.sim.setStartStage(startStage);
  if (app.settings?.open) app.settings.hide();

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

// 遇到致命错误时收尾，给用户留重试和切演示两个出口
export function failStart(app, err) {
  if (app.camera) app.camera.stop();
  hideBootBox();
  app.sm.send(SessionEvent.FAIL);
  app.loop.stop();
  app.alarm.reset();
  app.alarmUi.hideVeil();
  app.overlay.clear();
  app.timeline.clear();

  const errMsg = (err && err.message) || String(err);
  app.stage.showError(errMsg, {
    onRetry: () => app.start(false),
    onSimulate: () => {
      setSimulate(app, true);
      app.settings.swSimulate.checked = true;
      app.start(true);
    },
  });
  app.dash.setStatus('启动失败', 'var(--danger)', false);
  toastError('启动失败', errMsg);
  console.error(err);
}

// 结束检测切去报告页；还在初始化或校准的话直接算取消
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

  const summary = app.recorder.summary(app.lastInd, app.lastFusion, app._engineMeta());
  pushHistory(summaryToEntry(summary));
  // 得先切到报告页再 render，隐藏状态下 canvas 尺寸是 0
  app.router.switchView('viewReport');
  app.report.render(summary, app.recorder.samples);
  window.scrollTo({ top: 0, behavior: 'auto' });
  toastOk('检测结束', `已生成报告 · 时长 ${summary.durationText}`);
}

function isSuperseded(err) {
  return !!(err && err.message === 'CAMERA_SUPERSEDED');
}

function hideBootBox() {
  const node = document.getElementById('bootBox');
  if (node) node.hidden = true;
}

function stageTip(stage) {
  if (stage === 'mild') return '，从轻度疲劳阶段开始';
  if (stage === 'moderate') {
    return '，从中度疲劳阶段开始（约 30 秒后出现中度提醒，再约 40 秒升级为重度）';
  }
  return '';
}

function clearDemoQuery() {
  if (typeof location === 'undefined' || typeof history === 'undefined') return;
  try {
    const url = new URL(location.href);
    if (!url.searchParams.has('demo')) return;
    url.searchParams.delete('demo');
    history.replaceState(null, '', url.pathname + url.search + url.hash);
  } catch {
    // 非标准协议下忽略地址栏清理
  }
}
