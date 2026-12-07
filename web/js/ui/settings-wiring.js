import { $, setText, toggleClass } from '../util/dom.js';
import { CONFIG } from '../config.js';
import { TimeWindow } from '../util/ring-buffer.js';
import { toastWarn } from './toast.js';

export function createSettingsHandlers(app) {
  function applyRender() {
    const { mirror, showMesh } = CONFIG.render;
    toggleClass(app.video, 'mirrored', mirror);
    toggleClass($('#btnMirror'), 'is-on', mirror);
    toggleClass($('#btnMesh'), 'is-on', showMesh);
  }

  return {
    onWindowChange() {
      const winMs = CONFIG.window.waveSec * 1000;
      app.indicators.syncWindows();
      app.rawWin = new TimeWindow(winMs, 40);
      app.charts.setWindowMs(winMs);
      setText($('#sPerclos'), `最近 ${CONFIG.window.perclosSec} 秒`);
    },

    onRenderChange: applyRender,

    async onTestAlarm(lvl = 'moderate') {
      await app.alarm.unlock();
      app.alarm.test(lvl);
      app.alarmUi.flash(lvl);
    },

    onCameraChange(devId) {
      return app._switchCamera(devId);
    },

    onDelegateChange() {
      toastWarn('推理模式已切换', '需要重新开始检测才会生效');
    },

    onSimulateChange(on) {
      let initStage = null;
      if (on) initStage = $('#selDemoStart')?.value || 'awake';
      app._setSimulate(on, initStage);
    },
  };
}
