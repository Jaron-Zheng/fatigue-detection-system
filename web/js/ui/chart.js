import { fitCanvas, cssVar } from '../util/dom.js';
import { CONFIG } from '../config.js';

const bandTokens = {
  awake: '--ok-soft',
  mild: '--warn-soft',
  moderate: '--caution-soft',
  severe: '--danger-soft',
};
const refTokens = { mild: '--lv-mild', moderate: '--lv-moderate', severe: '--lv-severe' };
const lvShort = { mild: '轻度', moderate: '中度', severe: '重度' };

// ctx.font 不认 CSS var()，这里只能手动跟 tokens.css 保持一致
const axisFont =
  '10px "SF Pro Text", -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", "Microsoft YaHei", "Helvetica Neue", Arial, sans-serif';

export function levelBands() {
  return CONFIG.fusion.levels.map((lv) => ({
    from: lv.min,
    to: lv.max,
    color: cssVar(bandTokens[lv.key] ?? '--fill-tertiary', 'rgba(127,127,127,0.12)'),
  }));
}

export function levelRefLines({ withValue = false } = {}) {
  const out = [];
  for (const lv of CONFIG.fusion.levels) {
    const tok = refTokens[lv.key];
    if (!tok) continue;
    out.push({
      y: lv.min,
      color: cssVar(tok, '#888888'),
      label: withValue ? `${lvShort[lv.key]} ${lv.min}` : lvShort[lv.key],
    });
  }
  return out;
}

export class LineChart {
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.opts = {
      padding: { top: 10, right: 8, bottom: 18, left: 34 },
      yMin: null,
      yMax: null,
      windowMs: 30000,
      series: [],
      bands: [],
      refLines: [],
      yTicks: 4,
      showXAxis: true,
      interactive: false,
      ...opts,
    };
    this.w = 0;
    this.h = 0;
    this.ctx = canvas.getContext('2d');
    this._hx = null;
    this._lastData = null;
    this._lastTs = null;
    this._rafPending = false;

    if (this.opts.interactive) this._bindHover();
  }

  resize() {
    const ret = fitCanvas(this.canvas);
    this.ctx = ret.ctx;
    this.w = ret.w;
    this.h = ret.h;
  }

  // 节点 display:none 时画布会被夹成 1x1，恢复可见靠每帧核对 CSS 宽高自愈
  _ensureSize() {
    const rc = this.canvas.getBoundingClientRect();
    const cw = Math.max(1, Math.round(rc.width));
    const ch = Math.max(1, Math.round(rc.height));
    if (cw !== this.w || ch !== this.h) this.resize();
  }

  render(data, nowTs) {
    this._ensureSize();
    const ctx = this.ctx;
    const w = this.w;
    const h = this.h;
    const o = this.opts;
    const pad = o.padding;
    const pw = Math.max(1, w - pad.left - pad.right);
    const ph = Math.max(1, h - pad.top - pad.bottom);

    ctx.clearRect(0, 0, w, h);

    const tEnd = nowTs;
    const tStart = nowTs - o.windowMs;

    let yMin = o.yMin;
    let yMax = o.yMax;
    if (yMin === null || yMax === null) {
      let lo = Infinity;
      let hi = -Infinity;
      for (const s of o.series) {
        const arr = data[s.key] || [];
        for (let i = 0; i < arr.length; i++) {
          const v = arr[i].v;
          if (!Number.isFinite(v)) continue;
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
      if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
        lo = 0;
        hi = 1;
      }
      if (hi - lo < 1e-6) hi = lo + 1;
      const margin = (hi - lo) * 0.16;
      if (yMin === null) yMin = lo - margin;
      if (yMax === null) yMax = hi + margin;
    }

    const ySpan = yMax - yMin || 1;
    const tSpan = tEnd - tStart || 1;
    const xOf = (t) => pad.left + ((t - tStart) / tSpan) * pw;
    const yOf = (v) => pad.top + ph - ((v - yMin) / ySpan) * ph;

    for (const b of o.bands) {
      const y1 = yOf(Math.min(b.to, yMax));
      const y2 = yOf(Math.max(b.from, yMin));
      if (y2 <= y1) continue;
      ctx.fillStyle = b.color;
      ctx.fillRect(pad.left, y1, pw, y2 - y1);
    }

    const gridClr = cssVar('--chart-grid', 'rgba(0,0,0,0.06)');
    const axisClr = cssVar('--chart-axis', '#aeaeb2');
    ctx.strokeStyle = gridClr;
    ctx.lineWidth = 1;
    ctx.fillStyle = axisClr;
    ctx.font = axisFont;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';

    for (let i = 0; i <= o.yTicks; i++) {
      const v = yMin + (ySpan * i) / o.yTicks;
      const y = Math.round(yOf(v)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(pad.left + pw, y);
      ctx.stroke();
      ctx.fillText(fmtTick(v, ySpan), pad.left - 6, y);
    }

    if (o.showXAxis) {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      const stepMs = pickXStep(Math.max(0, tEnd - tStart)) * 1000;
      for (let ts = tEnd; ts >= tStart; ts -= stepMs) {
        const x = Math.round(xOf(ts)) + 0.5;
        ctx.strokeStyle = gridClr;
        ctx.beginPath();
        ctx.moveTo(x, pad.top);
        ctx.lineTo(x, pad.top + ph);
        ctx.stroke();

        const ago = Math.round((tEnd - ts) / 1000);
        ctx.fillStyle = axisClr;
        ctx.fillText(ago === 0 ? '现在' : `-${ago}s`, x, pad.top + ph + 4);
      }
    }

    for (const r of o.refLines) {
      if (!Number.isFinite(r.y) || r.y < yMin || r.y > yMax) continue;
      const y = Math.round(yOf(r.y)) + 0.5;

      ctx.save();
      ctx.strokeStyle = r.color || axisClr;
      ctx.lineWidth = 1.2;
      ctx.setLineDash(r.dash || [4, 4]);
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(pad.left + pw, y);
      ctx.stroke();
      ctx.restore();

      if (r.label) {
        const tw = ctx.measureText(r.label).width;
        const lx = pad.left + pw - 5;
        const ly = y - 3;
        ctx.fillStyle = cssVar('--bg-elevated', '#fff');
        ctx.globalAlpha = 0.82;
        ctx.fillRect(lx - tw - 4, ly - 11, tw + 8, 13);
        ctx.globalAlpha = 1;
        ctx.fillStyle = r.color || axisClr;
        ctx.textAlign = 'right';
        ctx.textBaseline = 'bottom';
        ctx.fillText(r.label, lx, ly);
      }
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.left, pad.top, pw, ph);
    ctx.clip();

    for (const s of o.series) {
      const raw = data[s.key] || [];
      if (raw.length < 2) continue;

      // 同一像素列只留最新点，省得高频点叠着画
      const pts = [];
      let lastX = -1e9;
      for (let i = 0; i < raw.length; i++) {
        const p = raw[i];
        if (!Number.isFinite(p.v) || p.t < tStart - 500) continue;
        const px = xOf(p.t);
        const py = yOf(p.v);
        if (px - lastX < 0.75) {
          pts[pts.length - 1] = { x: px, y: py };
        } else {
          pts.push({ x: px, y: py });
          lastX = px;
        }
      }
      if (pts.length < 2) continue;

      if (s.fill) {
        const g = ctx.createLinearGradient(0, pad.top, 0, pad.top + ph);
        g.addColorStop(0, s.fill);
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pad.top + ph);
        for (let k = 0; k < pts.length; k++) ctx.lineTo(pts[k].x, pts[k].y);
        ctx.lineTo(pts[pts.length - 1].x, pad.top + ph);
        ctx.closePath();
        ctx.fill();
      }

      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.width || 1.8;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.setLineDash(s.dash || []);
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k].x, pts[k].y);
      ctx.stroke();
      ctx.setLineDash([]);

      const tail = pts[pts.length - 1];
      ctx.fillStyle = s.color;
      ctx.beginPath();
      ctx.arc(tail.x, tail.y, 2.8, 0, Math.PI * 2);
      ctx.fill();

      ctx.globalAlpha = 0.22;
      ctx.beginPath();
      ctx.arc(tail.x, tail.y, 6.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    ctx.restore();

    this._lastData = data;
    this._lastTs = nowTs;
    if (o.interactive && this._hx !== null) {
      this._paintHover(ctx, pad, pw, ph, tStart, tEnd, xOf, yOf);
    }
  }

  _bindHover() {
    this._rafPending = false;
    this.canvas.addEventListener('mousemove', (ev) => {
      this._hx = Math.max(0, Math.min(this.w, ev.offsetX));
      this._reqRedraw();
    });
    this.canvas.addEventListener('mouseleave', () => {
      this._hx = null;
      this._reqRedraw();
    });
  }

  _reqRedraw() {
    if (this._rafPending) return;
    this._rafPending = true;
    requestAnimationFrame(() => {
      this._rafPending = false;
      if (this._lastData) this.render(this._lastData, this._lastTs);
    });
  }

  _paintHover(ctx, pad, pw, ph, tStart, tEnd, xOf, yOf) {
    let best = null;
    for (const s of this.opts.series) {
      const list = this._lastData[s.key] || [];
      for (let i = 0; i < list.length; i++) {
        const pt = list[i];
        if (!Number.isFinite(pt.v) || pt.t < tStart || pt.t > tEnd) continue;
        const d = Math.abs(xOf(pt.t) - this._hx);
        if (!best || d < best.d) best = { d, t: pt.t, v: pt.v, color: s.color };
      }
      if (best) break;
    }
    if (!best) return;

    const px = xOf(best.t);
    const py = yOf(best.v);
    const gx = Math.round(px) + 0.5;

    ctx.save();
    ctx.strokeStyle = cssVar('--chart-axis', '#aeaeb2');
    ctx.globalAlpha = 0.55;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(gx, pad.top);
    ctx.lineTo(gx, pad.top + ph);
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = best.color;
    ctx.beginPath();
    ctx.arc(px, py, 3.5, 0, Math.PI * 2);
    ctx.fill();

    const sec = Math.max(0, Math.round(best.t / 1000));
    const txt = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')} · ${best.v.toFixed(1)}`;

    ctx.font = axisFont;
    const tw = ctx.measureText(txt).width + 12;
    const th = 18;
    const tx = Math.min(Math.max(pad.left, px - tw / 2), pad.left + pw - tw);
    let ty = py - th - 8;
    if (ty < pad.top) ty = Math.min(py + 8, pad.top + ph - th);

    ctx.fillStyle = cssVar('--bg-elevated', '#fff');
    ctx.strokeStyle = cssVar('--chart-grid', 'rgba(0,0,0,0.12)');
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.rect(tx, ty, tw, th);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = cssVar('--text', '#1d1d1f');
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(txt, tx + tw / 2, ty + th / 2 + 0.5);
  }
}

export function renderDistribution(container, ratios, labels, colors) {
  container.innerHTML = '';
  const keys = ['awake', 'mild', 'moderate', 'severe'];
  keys.forEach((k) => {
    const pct = (ratios[k] || 0) * 100;
    if (pct <= 0.05) return;

    const seg = document.createElement('div');
    seg.className = 'dist-seg';
    seg.style.flexBasis = pct + '%';
    seg.style.background = colors[k];
    seg.textContent = pct >= 8 ? `${pct.toFixed(1)}%` : '';
    seg.title = `${labels[k]} ${pct.toFixed(1)}%`;
    container.appendChild(seg);
  });

  if (!container.children.length) {
    const empty = document.createElement('div');
    empty.className = 'dist-seg';
    empty.style.flexBasis = '100%';
    empty.style.background = 'var(--fill-tertiary)';
    container.appendChild(empty);
  }
}

function pickXStep(spanMs) {
  const rough = spanMs / 4 / 1000;
  const cands = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
  for (let i = 0; i < cands.length; i++) {
    if (cands[i] >= rough) return cands[i];
  }
  return cands[cands.length - 1];
}

function fmtTick(val, span) {
  if (span >= 50) return String(Math.round(val));
  if (span >= 5) return val.toFixed(1);
  return val.toFixed(2);
}
