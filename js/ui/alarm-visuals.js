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
    const ms = level === 'severe' ? 3400 : level === 'moderate' ? 2200 : 1400;
    this.veilTimer = setTimeout(() => this.hideVeil(), ms);
  }

  hideVeil() {
    this.veil.classList.remove('on');
  }

  notify(level, fusion = null, evt = null) {
    const pair = alarmCopy[level] || alarmCopy.mild;
    let title = pair[0];
    let desc = pair[1];
    if (evt && evt.escalating) title += '，疲劳在加重';
    if (evt && evt.count > 1) desc = `第 ${evt.count} 次提醒 · ${desc}`;

    if (fusion && Array.isArray(fusion.topFactors) && fusion.topFactors.length) {
      const top = [];
      const arr = fusion.topFactors.slice(0, 3);
      for (let i = 0; i < arr.length; i++) {
        top.push(`${arr[i].label} ${arr[i].points.toFixed(1)} 分`);
      }
      desc += `。主要贡献：${top.join('、')}`;
    }
    toastAlarm(level, title, desc);
  }

  notifyRecovery(evt) {
    toastOk('已恢复清醒', `本次疲劳段持续约 ${(evt.durationMs / 1000).toFixed(1)} 秒，检测继续进行`, 4200);
  }
}
