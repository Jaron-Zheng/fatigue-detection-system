// 轻量 Canvas 折线图与等级时长占比条，支持 DPR 自适应和悬停读数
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

// canvas 的 ctx.font 不解析 CSS 变量，改 tokens.css 字体栈时这里要同步
const axisFont =
  '10px "SF Pro Text", -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", "Microsoft YaHei", "Helvetica Neue", Arial, sans-serif';

export function levelBands() {
  const out = [];
  for (const lv of CONFIG.fusion.levels) {
    const tok = bandTokens[lv.key] ?? '--fill-tertiary';
    out.push({
      from: lv.min,
      to: lv.max,
      color: cssVar(tok, 'rgba(127,127,127,0.12)'),
    });
  }
  return out;
}

export function levelRefLines({ withValue = false } = {}) {
  const out = [];
  const levels = CONFIG.fusion.levels;
  for (let i = 0; i < levels.length; i++) {
    const lv = levels[i];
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
    const { ctx, w, h } = fitCanvas(this.canvas);
    this.ctx = ctx;
    this.w = w;
    this.h = h;
  }

  // 容器藏起来时 rect 宽高是 0，画布会缩到 1x1，切回来靠渲染前核对尺寸重新 fit
  _ensureSize() {
    const rect = this.canvas.getBoundingClientRect();
    const nextW = Math.max(1, Math.round(rect.width));
    const nextH = Math.max(1, Math.round(rect.height));
    if (nextW !== this.w || nextH !== this.h) this.resize();
  }

  render(data, nowTs) {
    this._ensureSize();
    const { ctx, w, h, opts } = this;
    const pad = opts.padding;
    const plotW = Math.max(1, w - pad.left - pad.right);
    const plotH = Math.max(1, h - pad.top - pad.bottom);

    ctx.clearRect(0, 0, w, h);

    const tEnd = nowTs;
    const tStart = nowTs - opts.windowMs;

    let yMin = opts.yMin;
    let yMax = opts.yMax;
    if (yMin === null || yMax === null) {
      let lo = Infinity;
      let hi = -Infinity;
      for (const ser of opts.series) {
        const list = data[ser.key] || [];
        for (const item of list) {
          const val = item.v;
          if (!Number.isFinite(val)) continue;
          if (val < lo) lo = val;
          if (val > hi) hi = val;
        }
      }
      if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
        lo = 0;
        hi = 1;
      }
      if (hi - lo < 1e-6) hi = lo + 1;
      const padY = (hi - lo) * 0.16;
      if (yMin === null) yMin = lo - padY;
      if (yMax === null) yMax = hi + padY;
    }

    const ySpan = yMax - yMin || 1;
    const tSpan = tEnd - tStart || 1;
    const xOf = (t) => pad.left + ((t - tStart) / tSpan) * plotW;
    const yOf = (v) => pad.top + plotH - ((v - yMin) / ySpan) * plotH;

    for (let i = 0; i < opts.bands.length; i++) {
      const band = opts.bands[i];
      const y1 = yOf(Math.min(band.to, yMax));
      const y2 = yOf(Math.max(band.from, yMin));
      if (y2 <= y1) continue;
      ctx.fillStyle = band.color;
      ctx.fillRect(pad.left, y1, plotW, y2 - y1);
    }

    const gridCol = cssVar('--chart-grid', 'rgba(0,0,0,0.06)');
    const axisCol = cssVar('--chart-axis', '#aeaeb2');
    ctx.strokeStyle = gridCol;
    ctx.lineWidth = 1;
    ctx.fillStyle = axisCol;
    ctx.font = axisFont;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';

    for (let i = 0; i <= opts.yTicks; i++) {
      const val = yMin + (ySpan * i) / opts.yTicks;
      // 落到半像素中心，1px 网格线才不会发虚
      const y = Math.round(yOf(val)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(pad.left + plotW, y);
      ctx.stroke();
      ctx.fillText(fmtTick(val, ySpan), pad.left - 6, y);
    }

    if (opts.showXAxis) {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      const step = pickXStep(Math.max(0, tEnd - tStart)) * 1000;
      for (let ts = tEnd; ts >= tStart; ts -= step) {
        const x = Math.round(xOf(ts)) + 0.5;
        ctx.strokeStyle = gridCol;
        ctx.beginPath();
        ctx.moveTo(x, pad.top);
        ctx.lineTo(x, pad.top + plotH);
        ctx.stroke();

        const secAgo = Math.round((tEnd - ts) / 1000);
        const label = secAgo === 0 ? '现在' : `-${secAgo}s`;
        ctx.fillStyle = axisCol;
        ctx.fillText(label, x, pad.top + plotH + 4);
      }
    }

    for (const ref of opts.refLines) {
      if (!Number.isFinite(ref.y) || ref.y < yMin || ref.y > yMax) continue;
      const y = Math.round(yOf(ref.y)) + 0.5;

      ctx.save();
      ctx.strokeStyle = ref.color || axisCol;
      ctx.lineWidth = 1.2;
      ctx.setLineDash(ref.dash || [4, 4]);
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(pad.left + plotW, y);
      ctx.stroke();
      ctx.restore();

      if (ref.label) {
        const textW = ctx.measureText(ref.label).width;
        const lx = pad.left + plotW - 5;
        const ly = y - 3;
        ctx.fillStyle = cssVar('--bg-elevated', '#fff');
        ctx.globalAlpha = 0.82;
        ctx.fillRect(lx - textW - 4, ly - 11, textW + 8, 13);
        ctx.globalAlpha = 1;
        ctx.fillStyle = ref.color || axisCol;
        ctx.textAlign = 'right';
        ctx.textBaseline = 'bottom';
        ctx.fillText(ref.label, lx, ly);
      }
    }

    // 把折线和填充区域裁剪在坐标轴矩形内，避免边界点溢出到刻度文字上
    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.left, pad.top, plotW, plotH);
    ctx.clip();

    for (const ser of opts.series) {
      const raw = data[ser.key] || [];
      if (raw.length < 2) continue;

      // 挤在同一像素列里的点只留最后一个，免得密密麻麻叠着描
      const poly = [];
      let prevX = -1e9;
      for (let i = 0; i < raw.length; i++) {
        const pt = raw[i];
        if (!Number.isFinite(pt.v) || pt.t < tStart - 500) continue;
        const px = xOf(pt.t);
        const py = yOf(pt.v);
        if (px - prevX < 0.75) {
          poly[poly.length - 1] = { x: px, y: py };
        } else {
          poly.push({ x: px, y: py });
          prevX = px;
        }
      }
      if (poly.length < 2) continue;

      if (ser.fill) {
        const grad = ctx.createLinearGradient(0, pad.top, 0, pad.top + plotH);
        grad.addColorStop(0, ser.fill);
        grad.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(poly[0].x, pad.top + plotH);
        for (const pt of poly) ctx.lineTo(pt.x, pt.y);
        ctx.lineTo(poly[poly.length - 1].x, pad.top + plotH);
        ctx.closePath();
        ctx.fill();
      }

      ctx.strokeStyle = ser.color;
      ctx.lineWidth = ser.width || 1.8;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.setLineDash(ser.dash || []);
      ctx.beginPath();
      ctx.moveTo(poly[0].x, poly[0].y);
      for (let k = 1; k < poly.length; k++) ctx.lineTo(poly[k].x, poly[k].y);
      ctx.stroke();
      ctx.setLineDash([]);

      const endPt = poly[poly.length - 1];
      ctx.fillStyle = ser.color;
      ctx.beginPath();
      ctx.arc(endPt.x, endPt.y, 2.8, 0, Math.PI * 2);
      ctx.fill();

      ctx.globalAlpha = 0.22;
      ctx.beginPath();
      ctx.arc(endPt.x, endPt.y, 6.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    ctx.restore();

    this._lastData = data;
    this._lastTs = nowTs;
    if (opts.interactive && this._hx !== null) {
      this._paintHover(ctx, pad, plotW, plotH, tStart, tEnd, xOf, yOf);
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

  // 合并同一帧内多次 mousemove，最多每帧重绘一次
  _reqRedraw() {
    if (this._rafPending) return;
    this._rafPending = true;
    requestAnimationFrame(() => {
      this._rafPending = false;
      if (this._lastData) this.render(this._lastData, this._lastTs);
    });
  }

  _paintHover(ctx, pad, plotW, plotH, tStart, tEnd, xOf, yOf) {
    let best = null;
    for (const series of this.opts.series) {
      const arr = this._lastData[series.key] || [];
      for (let i = 0; i < arr.length; i++) {
        const pt = arr[i];
        if (!Number.isFinite(pt.v) || pt.t < tStart || pt.t > tEnd) continue;
        const dist = Math.abs(xOf(pt.t) - this._hx);
        if (!best || dist < best.d) best = { d: dist, t: pt.t, v: pt.v, color: series.color };
      }
      if (best) break;
    }
    if (!best) return;

    const px = xOf(best.t);
    const py = yOf(best.v);
    const lineX = Math.round(px) + 0.5;

    ctx.save();
    ctx.strokeStyle = cssVar('--chart-axis', '#aeaeb2');
    ctx.globalAlpha = 0.55;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(lineX, pad.top);
    ctx.lineTo(lineX, pad.top + plotH);
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = best.color;
    ctx.beginPath();
    ctx.arc(px, py, 3.5, 0, Math.PI * 2);
    ctx.fill();

    const sec = Math.max(0, Math.round(best.t / 1000));
    const clock = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
    const txt = `${clock} · ${best.v.toFixed(1)}`;

    ctx.font = axisFont;
    const boxW = ctx.measureText(txt).width + 12;
    const boxH = 18;
    const boxX = Math.min(Math.max(pad.left, px - boxW / 2), pad.left + plotW - boxW);
    const aboveY = py - boxH - 8;
    const boxY = aboveY < pad.top ? Math.min(py + 8, pad.top + plotH - boxH) : aboveY;

    ctx.fillStyle = cssVar('--bg-elevated', '#fff');
    ctx.strokeStyle = cssVar('--chart-grid', 'rgba(0,0,0,0.12)');
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.rect(boxX, boxY, boxW, boxH);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = cssVar('--text', '#1d1d1f');
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(txt, boxX + boxW / 2, boxY + boxH / 2 + 0.5);
  }
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function fmtRingDuration(ms) {
  const sec = Math.max(0, Math.round((ms || 0) / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/** 渲染清醒/轻度/中度/重度四段扁平圆环饼图 */
export function renderDistribution(container, ratios, labels, colors, opts = {}) {
  container.innerHTML = '';
  const keys = ['awake', 'mild', 'moderate', 'severe'];
  const durations = opts.durations || {};
  const legendRoot = opts.legendRoot || null;
  const shortLabels = { awake: '清醒', mild: '轻度', moderate: '中度', severe: '重度' };

  const entries = keys.map((key) => ({
    key,
    ratio: Math.max(0, Number(ratios?.[key]) || 0),
    durMs: Math.max(0, Number(durations[key]) || 0),
    label: shortLabels[key] || labels?.[key] || key,
    fullLabel: labels?.[key] || shortLabels[key] || key,
    color: colors?.[key] || 'var(--fill-tertiary)',
  }));

  const active = entries.filter((e) => e.ratio > 0.0005);
  const totalRatio = active.reduce((sum, e) => sum + e.ratio, 0);
  const totalMs = entries.reduce((sum, e) => sum + e.durMs, 0);
  const hasData = !opts.insufficient && totalRatio > 0;

  const size = 220;
  const cx = size / 2;
  const cy = size / 2;
  const r = 80;
  const circum = 2 * Math.PI * r;

  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
  svg.setAttribute('class', 'dist-donut-svg');
  svg.setAttribute('aria-hidden', 'true');

  const track = document.createElementNS(SVG_NS, 'circle');
  track.setAttribute('cx', String(cx));
  track.setAttribute('cy', String(cy));
  track.setAttribute('r', String(r));
  track.setAttribute('class', 'dist-donut-track');
  svg.appendChild(track);

  if (hasData) {
    const ringGroup = document.createElementNS(SVG_NS, 'g');
    ringGroup.setAttribute('transform', `rotate(-90 ${cx} ${cy})`);

    let offset = 0;
    for (const item of active) {
      const share = item.ratio / totalRatio;
      const rawLen = share * circum;
      const gap = active.length > 1 ? Math.min(2.4, rawLen * 0.3) : 0;
      const dash = Math.max(1, rawLen - gap);

      const arc = document.createElementNS(SVG_NS, 'circle');
      arc.setAttribute('cx', String(cx));
      arc.setAttribute('cy', String(cy));
      arc.setAttribute('r', String(r));
      arc.setAttribute('class', 'dist-arc');
      arc.style.stroke = item.color;
      arc.setAttribute('stroke-dasharray', `${dash.toFixed(2)} ${(circum - dash).toFixed(2)}`);
      arc.setAttribute('stroke-dashoffset', `${(-(offset + gap / 2)).toFixed(2)}`);

      const tip = document.createElementNS(SVG_NS, 'title');
      tip.textContent = `${item.fullLabel} ${(item.ratio * 100).toFixed(1)}% · ${fmtRingDuration(item.durMs)}`;
      arc.appendChild(tip);

      ringGroup.appendChild(arc);
      offset += rawLen;
    }
    svg.appendChild(ringGroup);
  }

  const center = document.createElement('div');
  center.className = 'dist-donut-center';
  const lblEl = document.createElement('span');
  lblEl.className = 'dist-center-label';
  const valEl = document.createElement('strong');
  valEl.className = 'dist-center-val tnum';
  const subEl = document.createElement('span');
  subEl.className = 'dist-center-sub tnum';

  if (!hasData) {
    lblEl.textContent = '暂无数据';
    valEl.textContent = '--';
    subEl.textContent = '有效时长不足';
  } else {
    const fatigueRatio = entries.filter((e) => e.key !== 'awake').reduce((s, e) => s + e.ratio, 0) / totalRatio;
    if (fatigueRatio <= 0.0005) {
      lblEl.textContent = '全程清醒';
      valEl.textContent = '100%';
    } else {
      lblEl.textContent = '疲劳占比';
      valEl.textContent = `${(fatigueRatio * 100).toFixed(1)}%`;
    }
    subEl.textContent = totalMs > 0 ? `有效 ${fmtRingDuration(totalMs)}` : '';
  }
  center.append(lblEl, valEl, subEl);
  container.append(svg, center);

  if (legendRoot) {
    for (const node of legendRoot.querySelectorAll('.dist-legend-item[data-level]')) {
      const info = entries.find((e) => e.key === node.dataset.level);
      node.classList.toggle('is-zero', !hasData || !info || info.ratio <= 0.0005);
    }
  }

  const ariaSummary = hasData
    ? entries.map((e) => `${e.label} ${(e.ratio * 100).toFixed(1)}%`).join('，')
    : '暂无有效数据';
  container.setAttribute('aria-label', `各状态时长占比圆环图：${ariaSummary}`);
}

// 选最接近 4 等分跨度的“整洁”秒数刻度步长
function pickXStep(spanMs) {
  const target = spanMs / 4 / 1000;
  const steps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
  for (const step of steps) {
    if (step >= target) return step;
  }
  return steps[steps.length - 1];
}

function fmtTick(val, span) {
  return span >= 50 ? String(Math.round(val)) : span >= 5 ? val.toFixed(1) : val.toFixed(2);
}
