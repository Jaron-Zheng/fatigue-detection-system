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

const severityMap = {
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

    for (let i = 0; i < events.length; i++) {
      const item = events[i];
      // 眨眼太频繁，刷列表没意义，只累总数
      if (item.type === 'blink' || item.type === 'yawn_end') {
        this.total++;
        continue;
      }

      // 连续同级报警并到第一条上，省得刷屏；冷却期抑制的重复帧不虚增事件总数
      if (item.type === 'alarm' && this._mergeAlarm(item)) {
        if (!item.suppressed) {
          this.total++;
          if (this.countEl) setText(this.countEl, `${this.total} 条`);
        }
        continue;
      }

      if (item.type === 'alarm' && item.suppressed) {
        continue;
      }

      this.buffer.unshift(item);
      this.total++;
      if (this.buffer.length > 120) this.buffer.pop();

      if (this._hitFilter(item)) {
        if (this._empty) {
          clear(this.host);
          this._empty = false;
        }
        this.host.insertBefore(this._makeRow(item), this.host.firstChild);
        while (this.host.children.length > 120) this.host.removeChild(this.host.lastChild);
      }
    }

    if (this.countEl) setText(this.countEl, `${this.total} 条`);
  }

  _mergeAlarm(ev) {
    const first = this.buffer[0];
    if (!first || first.type !== 'alarm' || first.alarmLevel !== ev.alarmLevel) return false;

    first._mergeCount = (first._mergeCount || 1) + 1;
    first._lastTs = ev.ts;
    first.ts = ev.ts;
    if (ev.message && !ev.suppressed) first.message = ev.message;
    if (ev.suppressed) first._hasSuppressed = true;

    if (this.host && !this._empty && this._hitFilter(first)) {
      const topNode = this.host.firstChild;
      if (topNode && topNode._evRef === first) this._patchRow(topNode, first);
    }
    return true;
  }

  _hitFilter(ev) {
    return !this.onlyAbnormal || ev.level === 'warn' || ev.level === 'danger';
  }

  _repaint() {
    if (!this.host) return;
    clear(this.host);

    const visible = this.buffer.filter((item) => this._hitFilter(item));
    if (!visible.length) {
      const emptyTxt = this.onlyAbnormal ? '暂无异常事件' : '暂无事件';
      this.host.appendChild(el('div.empty', { text: emptyTxt }));
      this._empty = true;
      return;
    }

    this._empty = false;
    for (const item of visible) {
      this.host.appendChild(this._makeRow(item));
    }
  }

  _makeRow(ev) {
    const detail = this._fmtDetail(ev);
    const iconBox = el('div.tl-icon', { 'aria-hidden': 'true' });
    iconBox.appendChild(svgUse(iconMap[ev.type] || 'i-activity'));

    const node = el('div.tl-item', { dataset: { level: this._getLevel(ev) } }, [
      el('div.tl-time', { text: fmtClock(ev.ts, this.t0) }),
      iconBox,
      el('div.tl-text', {}, [
        el('b', { text: eventLabel(ev.type) }),
        detail ? el('div.tl-detail', { text: detail }) : null,
      ]),
    ]);
    // 留个原对象引用，折叠报警时比对顶部节点对不对得上
    node._evRef = ev;
    return node;
  }

  _patchRow(row, ev) {
    const timeEl = row.querySelector('.tl-time');
    if (timeEl) timeEl.textContent = fmtClock(ev.ts, this.t0);

    const detail = this._fmtDetail(ev);
    const detailEl = row.querySelector('.tl-detail');
    if (!detail) {
      if (detailEl) detailEl.remove();
      return;
    }
    if (detailEl) {
      detailEl.textContent = detail;
    } else {
      const txtBox = row.querySelector('.tl-text');
      if (txtBox) txtBox.appendChild(el('div.tl-detail', { text: detail }));
    }
  }

  _getLevel(ev) {
    if (ev.type !== 'alarm') {
      return severityMap[ev.type] || ev.level || 'info';
    }
    const lvlMap = { mild: 'warn', moderate: 'caution', severe: 'danger' };
    return lvlMap[ev.alarmLevel] || (ev.level === 'danger' ? 'danger' : 'warn');
  }

  _fmtDetail(ev) {
    if (ev.type === 'microsleep') {
      const minSec = (CONFIG.event.microsleepMs / 1000).toFixed(1);
      const durSec = ((ev.durationMs || 0) / 1000).toFixed(2);
      return `长闭眼 ≥${minSec}s：${durSec} 秒`;
    }
    if (ev.message) {
      if (ev._mergeCount && ev._mergeCount > 1) {
        const suffix = ev._hasSuppressed ? '（含冷却期内重复）' : '';
        return `${ev.message} · ×${ev._mergeCount}${suffix}`;
      }
      return ev.message;
    }
    return Number.isFinite(ev.durationMs) ? `持续 ${(ev.durationMs / 1000).toFixed(2)}s` : '';
  }
}

function fmtClock(ts, base) {
  const diff = Math.max(0, ts - base);
  const min = String(Math.floor(diff / 60000)).padStart(2, '0');
  const sec = String(Math.floor((diff % 60000) / 1000)).padStart(2, '0');
  return `${min}:${sec}`;
}
