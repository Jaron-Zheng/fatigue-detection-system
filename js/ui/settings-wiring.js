import { $, setText, toggleClass } from '../util/dom.js';
import { CONFIG } from '../config.js';
import { TimeWindow } from '../util/ring-buffer.js';
import { toastWarn } from './toast.js';

export function createSettingsHandlers(app) {
  function syncRender() {
    toggleClass(app.video, 'mirrored', CONFIG.render.mirror);
    toggleClass($('#btnMirror'), 'is-on', CONFIG.render.mirror);
    toggleClass($('#btnMesh'), 'is-on', CONFIG.render.showMesh);
  }

  return {
    onWindowChange() {
      const ms = CONFIG.window.waveSec * 1000;
      app.indicators.syncWindows();
      app.rawWin = new TimeWindow(ms, 40);
      app.charts.setWindowMs(ms);
      setText($('#sPerclos'), `最近 ${CONFIG.window.perclosSec} 秒`);
    },

    onRenderChange: syncRender,

    onTestAlarm: async (lv = 'moderate') => {
      await app.alarm.unlock();
      app.alarm.test(lv);
      app.alarmUi.flash(lv);
    },

    onCameraChange: (id) => app._switchCamera(id),

    onDelegateChange() {
      toastWarn('推理模式已切换', '需要重新开始检测才会生效');
    },

    onSimulateChange(on) {
      const stage = on ? $('#selDemoStart')?.value || 'awake' : null;
      app._setSimulate(on, stage);
    },
  };
}
