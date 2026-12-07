import { el, clear, setText, svgUse } from '../util/dom.js';
import { eventLabel } from '../core/recorder.js';
import { CONFIG } from '../config.js';

const iconMap = {
  blink: 'i-eye',
  microsleep: 'i-eye-closed',
  critical_closure: 'i-eye-closed',
  yawn: 'i-yawn',
  nod: 'i-nod',
  distraction: 'i-look-away',
  face_lost: 'i-face-off',
  face_found: 'i-user',
  quality_low: 'i-sun-low',
  quality_ok: 'i-check',
  alarm: 'i-bell',
  calibrated: 'i-target',
  session_start: 'i-play',
  session_end: 'i-stop',
};

const sevMap = {
  microsleep: 'danger',
  critical_closure: 'danger',
  yawn: 'warn',
  nod: 'warn',
  distraction: 'warn',
  quality_low: 'warn',
  face_lost: 'info',
  face_found: 'info',
  quality_ok: 'info',
  calibrated: 'info',
  session_start: 'info',
  session_end: 'info',
  blink: 'info',
  yawn_end: 'info',
};

export class Timeline {
  constructor(hostId, countId) {
    this.host = document.getElementById(hostId);
    this.countEl = document.getElementById(countId);
    this.t0 = performance.now();
    this.total = 0;
    this.onlyAbnormal = false;
    this.buffer = [];
    this._empty = true;
  }

  setBase(t0) {
    this.t0 = t0;
  }

  setFilter(onlyAbnormal) {
    this.onlyAbnormal = onlyAbnormal;
    this._repaint();
  }

  clear() {
    this.buffer = [];
    this.total = 0;
    this._empty = true;
    if (this.host) {
      clear(this.host);
      this.host.appendChild(el('div.empty', { text: '暂无事件' }));
    }
    if (this.countEl) setText(this.countEl, '0 条');
  }

  add(events) {
    if (!this.host || !events || !events.length) return;

    for (const ev of events) {
      // 眨眼太密，只记总数不上屏
      if (ev.type === 'blink' || ev.type === 'yawn_end') {
        this.total++;
        continue;
      }

      // 同类报警折叠到顶部一行，不然刷屏
      if (ev.type === 'alarm' && this._mergeAlarm(ev)) {
        this.total++;
        if (this.countEl) setText(this.countEl, `${this.total} 条`);
        continue;
      }

      this.buffer.unshift(ev);
      this.total++;
      if (this.buffer.length > 120) this.buffer.pop();

      if (this._hitFilter(ev)) {
        if (this._empty) {
          clear(this.host);
          this._empty = false;
        }
        this.host.insertBefore(this._makeRow(ev), this.host.firstChild);
        while (this.host.children.length > 120) this.host.removeChild(this.host.lastChild);
      }
    }

    if (this.countEl) setText(this.countEl, `${this.total} 条`);
  }

  _mergeAlarm(ev) {
    const head = this.buffer[0];
    if (!head || head.type !== 'alarm' || head.alarmLevel !== ev.alarmLevel) return false;

    head._mergeCount = (head._mergeCount || 1) + 1;
    head._lastTs = ev.ts;
    head.ts = ev.ts;
    if (ev.message) head.message = ev.message;
    if (ev.suppressed) head._hasSuppressed = true;

    if (this.host && !this._empty && this._hitFilter(head)) {
      const top = this.host.firstChild;
      if (top && top._evRef === head) this._patchRow(top, head);
    }
    return true;
  }

  _hitFilter(ev) {
    return !this.onlyAbnormal || ev.level === 'warn' || ev.level === 'danger';
  }

  _repaint() {
    if (!this.host) return;
    clear(this.host);

    const arr = this.buffer.filter((x) => this._hitFilter(x));
    if (!arr.length) {
      this.host.appendChild(el('div.empty', { text: this.onlyAbnormal ? '暂无异常事件' : '暂无事件' }));
      this._empty = true;
      return;
    }

    this._empty = false;
    arr.forEach((x) => this.host.appendChild(this._makeRow(x)));
  }

  _makeRow(ev) {
    const txt = this._fmtDetail(ev);
    const ic = el('div.tl-icon', { 'aria-hidden': 'true' });
    ic.appendChild(svgUse(iconMap[ev.type] || 'i-activity'));

    const row = el('div.tl-item', { dataset: { level: this._getLevel(ev) } }, [
      el('div.tl-time', { text: fmtClock(ev.ts, this.t0) }),
      ic,
      el('div.tl-text', {}, [
        el('b', { text: eventLabel(ev.type) }),
        txt ? el('div.tl-detail', { text: txt }) : null,
      ]),
    ]);
    // 挂个引用，合并报警时核对顶部 DOM 是不是同一条
    row._evRef = ev;
    return row;
  }

  _patchRow(row, ev) {
    const tEl = row.querySelector('.tl-time');
    if (tEl) tEl.textContent = fmtClock(ev.ts, this.t0);

    const txt = this._fmtDetail(ev);
    const dEl = row.querySelector('.tl-detail');
    if (txt) {
      if (dEl) {
        dEl.textContent = txt;
      } else {
        const wrap = row.querySelector('.tl-text');
        if (wrap) wrap.appendChild(el('div.tl-detail', { text: txt }));
      }
    } else if (dEl) {
      dEl.remove();
    }
  }

  _getLevel(ev) {
    if (ev.type === 'alarm') {
      const m = { mild: 'warn', moderate: 'caution', severe: 'danger' };
      return m[ev.alarmLevel] || (ev.level === 'danger' ? 'danger' : 'warn');
    }
    return sevMap[ev.type] || ev.level || 'info';
  }

  _fmtDetail(ev) {
    if (ev.type === 'microsleep') {
      const th = (CONFIG.event.microsleepMs / 1000).toFixed(1);
      const sec = ((ev.durationMs || 0) / 1000).toFixed(2);
      return `长闭眼 ≥${th}s：${sec} 秒`;
    }
    if (ev.message) {
      if (ev._mergeCount && ev._mergeCount > 1) {
        return `${ev.message} · ×${ev._mergeCount}${ev._hasSuppressed ? '（含冷却期内重复）' : ''}`;
      }
      return ev.message;
    }
    return Number.isFinite(ev.durationMs) ? `持续 ${(ev.durationMs / 1000).toFixed(2)}s` : '';
  }
}

function fmtClock(ts, base) {
  const d = Math.max(0, ts - base);
  const mm = String(Math.floor(d / 60000)).padStart(2, '0');
  const ss = String(Math.floor((d % 60000) / 1000)).padStart(2, '0');
  return `${mm}:${ss}`;
}
