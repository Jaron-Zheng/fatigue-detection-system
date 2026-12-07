import { $, setAttr } from '../util/dom.js';
import { toastAlarm, toastOk } from './toast.js';
import { CONFIG } from '../config.js';

const alarmCopy = {
  mild: ['检测到轻度疲劳', '建议开窗通风，保持清醒'],
  moderate: ['检测到中度疲劳', '请尽快寻找服务区休息'],
  severe: ['检测到重度疲劳', '请立即停车休息'],
};

export class AlarmVisuals {
  constructor() {
    this.veil = $('#alarmVeil');
    this.veilTimer = null;
  }

  flash(level) {
    if (!CONFIG.alarm.flashEnabled) return;
    setAttr(this.veil, 'data-level', level);
    this.veil.classList.add('on');
    clearTimeout(this.veilTimer);
    let dur = 1400;
    if (level === 'severe') dur = 3400;
    else if (level === 'moderate') dur = 2200;
    this.veilTimer = setTimeout(() => this.hideVeil(), dur);
  }

  hideVeil() {
    this.veil.classList.remove('on');
  }

  notify(level, fusion = null, evt = null) {
    let [head, msg] = alarmCopy[level] || alarmCopy.mild;
    if (evt && evt.escalating) head += '，疲劳在加重';
    if (evt && evt.count > 1) msg = `第 ${evt.count} 次提醒 · ${msg}`;

    if (fusion && Array.isArray(fusion.topFactors) && fusion.topFactors.length) {
      const items = [];
      for (const f of fusion.topFactors.slice(0, 3)) {
        items.push(`${f.label} ${f.points.toFixed(1)} 分`);
      }
      msg += `。主要贡献：${items.join('、')}`;
    }
    toastAlarm(level, head, msg);
  }

  notifyRecovery(evt) {
    const sec = (evt.durationMs / 1000).toFixed(1);
    toastOk('已恢复清醒', `本次疲劳段持续约 ${sec} 秒，检测继续进行`, 4200);
  }
}
