import { CONFIG } from '../config.js';
import { fitCanvas, cssVar } from '../util/dom.js';
import {
  MESH_SPARSE,
  CONTOUR_LEFT_EYE,
  CONTOUR_RIGHT_EYE,
  CONTOUR_LIPS_INNER,
  CONTOUR_LIPS_OUTER,
  CONTOUR_FACE_OVAL,
  CONTOUR_LEFT_BROW,
  CONTOUR_RIGHT_BROW,
  IRIS_LEFT,
  IRIS_RIGHT,
  IRIS_LEFT_CENTER,
  IRIS_RIGHT_CENTER,
  NOSE_TIP,
} from '../core/landmarks.js';
import { DEG2RAD, clamp } from '../util/math.js';

export class Overlay {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.colors = this._readColors();
    this.w = 0;
    this.h = 0;
    this.meshEdges = null;
    this._noEdges = false;
  }

  refreshTheme() {
    this.colors = this._readColors();
  }

  resize() {
    const res = fitCanvas(this.canvas);
    this.w = res.w;
    this.h = res.h;
    this.ctx = res.ctx;
  }

  clear() {
    if (!this.w) this.resize();
    this.ctx.clearRect(0, 0, this.w, this.h);
  }

  draw(feat, state, videoSize) {
    if (!this.w) this.resize();
    const c = this.ctx;
    c.clearRect(0, 0, this.w, this.h);
    if (!feat || !feat.ok || !feat.landmarks) return;

    const pts = feat.landmarks;
    const map = this._makeMapper(videoSize);
    const pal = this.colors;
    const cfg = CONFIG.render;

    if (cfg.showMesh) {
      if (this.meshEdges) {
        // 裁在脸廓里面，线框就不会跑出边缘
        c.save();
        this._pathPts(c, pts, CONTOUR_FACE_OVAL, map, true);
        c.clip();
        c.strokeStyle = pal.meshLine;
        c.lineWidth = 1;
        const p = new Path2D();
        for (const [a, b] of this.meshEdges) {
          const p0 = map(pts[a]);
          const p1 = map(pts[b]);
          p.moveTo(p0.x, p0.y);
          p.lineTo(p1.x, p1.y);
        }
        c.stroke(p);
        c.restore();
      } else {
        c.fillStyle = pal.mesh;
        const p = new Path2D();
        for (const idx of MESH_SPARSE) {
          const pt = map(pts[idx]);
          p.moveTo(pt.x + 0.9, pt.y);
          p.arc(pt.x, pt.y, 0.9, 0, Math.PI * 2);
        }
        c.fill(p);
        if (!this._noEdges) this._loadEdges();
      }
    }

    if (cfg.showContours) {
      c.lineJoin = 'round';
      c.lineCap = 'round';

      c.lineWidth = 1.5;
      this._pathPts(c, pts, CONTOUR_FACE_OVAL, map, true);
      c.strokeStyle = pal.oval;
      c.stroke();

      c.strokeStyle = 'rgba(255,255,255,0.4)';
      c.lineWidth = 1.25;
      this._pathPts(c, pts, CONTOUR_LEFT_BROW, map, false);
      c.stroke();
      this._pathPts(c, pts, CONTOUR_RIGHT_BROW, map, false);
      c.stroke();

      const closed = Boolean(state && state.closed);
      const eyeCol = closed ? pal.eyeClosed : pal.eye;
      c.strokeStyle = eyeCol;
      c.lineWidth = closed ? 2.5 : 1.5;
      c.shadowColor = eyeCol;
      c.shadowBlur = closed ? 9 : 0;
      this._pathPts(c, pts, CONTOUR_LEFT_EYE, map, true);
      c.stroke();
      this._pathPts(c, pts, CONTOUR_RIGHT_EYE, map, true);
      c.stroke();
      c.shadowBlur = 0;

      const open = Boolean(state && state.mouthOpen);
      c.strokeStyle = open ? pal.mouth : 'rgba(255,255,255,0.5)';
      c.lineWidth = open ? 2.1 : 1.5;
      if (open) {
        c.shadowColor = pal.mouth;
        c.shadowBlur = 8;
      }
      this._pathPts(c, pts, CONTOUR_LIPS_OUTER, map, true);
      c.stroke();
      this._pathPts(c, pts, CONTOUR_LIPS_INNER, map, true);
      c.stroke();
      c.shadowBlur = 0;
    }

    if (cfg.showIris && pts.length > IRIS_LEFT_CENTER) {
      c.strokeStyle = pal.iris;
      c.fillStyle = pal.iris;
      c.lineWidth = 1.25;
      [IRIS_LEFT, IRIS_RIGHT].forEach((ring) => {
        this._pathPts(c, pts, ring, map, true);
        c.stroke();
      });
      [IRIS_LEFT_CENTER, IRIS_RIGHT_CENTER].forEach((ci) => {
        const pt = map(pts[ci]);
        c.beginPath();
        c.arc(pt.x, pt.y, 1.8, 0, Math.PI * 2);
        c.fill();
      });
    }

    this._drawAxes(c, feat, map(pts[NOSE_TIP]), feat.scale);
  }

  drawSynthetic(feat, state) {
    if (!this.w) this.resize();
    const c = this.ctx;
    const w = this.w;
    const h = this.h;
    c.clearRect(0, 0, w, h);
    if (!feat) return;

    const cx = w / 2;
    const cy = h * 0.46;
    const r = Math.min(w, h) * 0.26;
    const yr = (feat.yaw || 0) * DEG2RAD;
    const rr = (feat.roll || 0) * DEG2RAD;
    const pr = (feat.pitch || 0) * DEG2RAD;

    const open = clamp((feat.ear - 0.055) / (0.3 - 0.055), 0, 1);
    const jaw = clamp(feat.jawOpen ?? clamp((feat.mar - 0.06) / (0.85 - 0.06), 0, 1), 0, 1);
    const lv = (state && state.level) || 'awake';
    const lvCol = {
      awake: cssVar('--lv-awake', '#1fa355'),
      mild: cssVar('--lv-mild', '#a87705'),
      moderate: cssVar('--lv-moderate', '#f2680c'),
      severe: cssVar('--lv-severe', '#e02b2b'),
    };
    const tone = lvCol[lv] || lvCol.awake;

    const wt = lv === 'severe' ? 1 : lv === 'moderate' ? 0.6 : lv === 'mild' ? 0.3 : 0;
    const dy = Math.sin((feat.ts || 0) / 1900) * r * 0.012;

    c.save();
    c.translate(cx + Math.sin(yr) * r * 0.55, cy + Math.sin(pr) * r * 0.38 + dy);
    c.rotate(rr);
    const fx = Math.cos(yr);

    c.strokeStyle = hexAlpha(tone, 0.55);
    c.lineWidth = 1.5;
    c.beginPath();
    c.arc(0, 0, r * 1.28, 0, Math.PI * 2);
    c.stroke();

    this._drawFakeHead(c, r, fx);
    this._drawFakeFace(c, r, fx, open, jaw, wt, state, Math.sin(yr));
    c.restore();

    const pillTxt = `演示模式 · ${feat.phase || '--'}`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    const pw = Math.max(150, c.measureText(pillTxt).width + 64);
    const ph = 28;
    const py = h - 52;

    c.fillStyle = 'rgba(0,0,0,0.5)';
    c.strokeStyle = hexAlpha(tone, 0.55);
    c.lineWidth = 1.2;
    c.beginPath();
    c.roundRect(w / 2 - pw / 2, py, pw, ph, ph / 2);
    c.fill();
    c.stroke();

    c.fillStyle = tone;
    c.beginPath();
    c.arc(w / 2 - pw / 2 + 16, py + ph / 2, 3.2, 0, Math.PI * 2);
    c.fill();

    c.fillStyle = 'rgba(255,255,255,0.92)';
    c.font = '600 13px Inter, system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
    c.fillText(pillTxt, w / 2 + 8, py + ph / 2 + 0.5);

    c.font = '400 11px Inter, system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
    c.fillStyle = 'rgba(255,255,255,0.55)';
    c.textBaseline = 'alphabetic';
    const cap = document.body.classList.contains('pro-mode')
      ? '示意脸由 EAR / MAR / 头部角度直接驱动，用于演示与自动化测试'
      : '这是模拟出来的脸，不使用摄像头';
    c.fillText(cap, w / 2, h - 14);
  }

  _readColors() {
    return {
      mesh: cssVar('--mesh', 'rgba(255,255,255,0.25)'),
      meshLine: cssVar('--mesh-line', 'rgba(255,255,255,0.14)'),
      eye: cssVar('--mesh-eye', 'rgba(255,255,255,0.92)'),
      eyeClosed: cssVar('--mesh-eye-closed', '#ff453a'),
      mouth: cssVar('--mesh-mouth', '#ffd60a'),
      oval: cssVar('--mesh-oval', 'rgba(255,255,255,0.62)'),
      iris: cssVar('--mesh-iris', 'rgba(255,255,255,0.5)'),
    };
  }

  async _loadEdges() {
    try {
      const base = new URL('../../vendor', import.meta.url).href;
      const mod = await import(`${base}/tasks-vision/vision_bundle.mjs`);
      const tess = mod.FaceLandmarker.FACE_LANDMARKS_TESSELATION;
      if (!Array.isArray(tess) || !tess.length) throw new Error('empty tessellation');

      const keep = new Set(MESH_SPARSE);
      const out = [];
      for (const seg of tess) {
        if (keep.has(seg.start) && keep.has(seg.end)) out.push([seg.start, seg.end]);
      }
      this.meshEdges = out;
    } catch {
      // 拿不到边表就算了，后面直接画点云不重试
      this._noEdges = true;
    }
  }

  _drawFakeHead(c, r, fx) {
    const hw = r * 0.72 * Math.max(0.72, fx);
    const hh = r * 1.02;
    c.beginPath();
    c.moveTo(0, -hh);
    c.bezierCurveTo(hw * 0.82, -hh, hw, -hh * 0.55, hw * 0.98, -hh * 0.08);
    c.bezierCurveTo(hw * 0.96, hh * 0.4, hw * 0.5, hh * 0.9, 0, hh * 0.98);
    c.bezierCurveTo(-hw * 0.5, hh * 0.9, -hw * 0.96, hh * 0.4, -hw * 0.98, -hh * 0.08);
    c.bezierCurveTo(-hw, -hh * 0.55, -hw * 0.82, -hh, 0, -hh);
    c.closePath();
    c.fillStyle = 'rgba(255,255,255,0.035)';
    c.fill();
    c.strokeStyle = 'rgba(255,255,255,0.5)';
    c.lineWidth = 1.6;
    c.stroke();
  }

  _drawFakeFace(c, r, fx, open, jaw, wt, state, gaze = 0) {
    const mouthOpen = Boolean(state && state.mouthOpen);
    const ey = -r * 0.02;
    const span = r * 0.33 * Math.max(0.78, fx);
    const ehw = r * 0.17;
    const up = r * 0.115 * (0.06 + 0.94 * open) * (1 - wt * 0.32);
    const lo = r * 0.068;

    for (const side of [-1, 1]) {
      const ex = side * span;
      const drop = wt * r * 0.055 + (1 - open) * r * 0.018;
      const by = ey - r * 0.15 - drop;
      const xIn = ex - side * ehw * 1.0;
      const xOut = ex + side * ehw * 1.18;

      c.strokeStyle = 'rgba(255,255,255,0.6)';
      c.lineWidth = r * 0.024;
      c.lineCap = 'round';
      c.beginPath();
      c.moveTo(xIn, by + r * 0.012 + wt * r * 0.026);
      c.quadraticCurveTo(ex, by - r * 0.05, xOut, by + r * 0.014);
      c.stroke();
      c.lineCap = 'butt';

      if (up > r * 0.012) {
        const eyePath = () => {
          c.beginPath();
          c.moveTo(ex - ehw, ey);
          c.quadraticCurveTo(ex, ey - up * 2.0, ex + ehw, ey);
          c.quadraticCurveTo(ex, ey + lo * 2.0, ex - ehw, ey);
          c.closePath();
        };

        eyePath();
        c.fillStyle = 'rgba(8,12,17,0.88)';
        c.fill();

        c.save();
        eyePath();
        c.clip();
        const ir = r * 0.062;
        const ix = ex + gaze * r * 0.035;
        const iy = ey - up * 0.22 + lo * 0.2;

        c.fillStyle = 'rgba(122,146,178,0.92)';
        c.beginPath();
        c.arc(ix, iy, ir, 0, Math.PI * 2);
        c.fill();

        c.fillStyle = 'rgba(4,8,12,0.75)';
        c.beginPath();
        c.arc(ix, iy, ir * 0.45, 0, Math.PI * 2);
        c.fill();

        c.fillStyle = 'rgba(255,255,255,0.9)';
        c.beginPath();
        c.arc(ix - ir * 0.32, iy - ir * 0.36, ir * 0.24, 0, Math.PI * 2);
        c.fill();
        c.restore();

        c.strokeStyle = 'rgba(255,255,255,0.85)';
        c.lineWidth = 1.5;
        c.beginPath();
        c.moveTo(ex - ehw, ey);
        c.quadraticCurveTo(ex, ey - up * 2.0, ex + ehw, ey);
        c.stroke();

        c.strokeStyle = 'rgba(255,255,255,0.28)';
        c.lineWidth = 1.1;
        c.beginPath();
        c.moveTo(ex - ehw, ey);
        c.quadraticCurveTo(ex, ey + lo * 2.0, ex + ehw, ey);
        c.stroke();
      } else {
        c.strokeStyle = this.colors.eyeClosed;
        c.lineWidth = 2.2;
        c.lineCap = 'round';
        c.shadowColor = this.colors.eyeClosed;
        c.shadowBlur = 9;
        c.beginPath();
        c.moveTo(ex - ehw, ey - r * 0.012);
        c.quadraticCurveTo(ex, ey + r * 0.05, ex + ehw, ey - r * 0.012);
        c.stroke();
        c.shadowBlur = 0;
        c.lineCap = 'butt';
      }
    }

    c.strokeStyle = 'rgba(255,255,255,0.35)';
    c.lineWidth = 1.5;
    c.lineCap = 'round';
    c.beginPath();
    c.moveTo(gaze * r * 0.02, r * 0.02);
    c.quadraticCurveTo(gaze * r * 0.045, r * 0.16, gaze * r * 0.015, r * 0.235);
    c.stroke();
    c.lineCap = 'butt';

    const mhw = r * 0.2 * Math.max(0.8, fx);
    const my = r * 0.5;
    const ty = my - r * 0.026 - jaw * r * 0.05;
    const by = my + r * 0.028 + jaw * r * 0.34;
    const rd = clamp((jaw - 0.35) / 0.65, 0, 1);
    const bcy = my + (by - my) * (1 - rd * 0.45);
    const bcx = mhw * (1 - rd * 0.15);

    c.beginPath();
    c.moveTo(-mhw, my - r * 0.006);
    c.quadraticCurveTo(-mhw * 0.5, ty, 0, ty);
    c.quadraticCurveTo(mhw * 0.5, ty, mhw, my - r * 0.006);
    c.quadraticCurveTo(bcx, bcy, 0, by - rd * r * 0.02);
    c.quadraticCurveTo(-bcx, bcy, -mhw, my - r * 0.006);
    c.closePath();

    c.fillStyle = jaw > 0.06 ? 'rgba(10,7,11,0.92)' : 'rgba(255,255,255,0.05)';
    c.fill();

    c.strokeStyle = mouthOpen ? this.colors.mouth : 'rgba(255,255,255,0.5)';
    c.lineWidth = mouthOpen ? 2.1 : 1.5;
    if (mouthOpen) {
      c.shadowColor = this.colors.mouth;
      c.shadowBlur = 8;
    }
    c.stroke();
    c.shadowBlur = 0;
  }

  // 按 object-fit: cover 把归一化坐标映回画布，镜像翻转和 video 保持一致
  _makeMapper(videoSize) {
    const sw = (videoSize && videoSize.vw) || 4;
    const sh = (videoSize && videoSize.vh) || 3;
    const bw = this.w;
    const bh = this.h;
    const k = Math.max(bw / sw, bh / sh);
    const dw = sw * k;
    const dh = sh * k;
    const ox = (bw - dw) / 2;
    const oy = (bh - dh) / 2;
    const mir = CONFIG.render.mirror;
    return (pt) => ({ x: ox + (mir ? 1 - pt.x : pt.x) * dw, y: oy + pt.y * dh });
  }

  _pathPts(c, pts, idxs, map, closed) {
    c.beginPath();
    for (let i = 0; i < idxs.length; i++) {
      const p = map(pts[idxs[i]]);
      if (i === 0) c.moveTo(p.x, p.y);
      else c.lineTo(p.x, p.y);
    }
    if (closed) c.closePath();
  }

  _drawAxes(c, feat, origin, scale) {
    if (!Number.isFinite(feat.pitch)) return;

    const len = Math.max(30, Math.min(70, (scale || 0.2) * this.w * 0.5));
    const sgn = CONFIG.render.mirror ? -1 : 1;
    const pr = feat.pitch * DEG2RAD;
    const yr = feat.yaw * DEG2RAD * sgn;
    const rr = feat.roll * DEG2RAD * sgn;

    const cp = Math.cos(pr),
      sp = Math.sin(pr);
    const cy = Math.cos(yr),
      sy = Math.sin(yr);
    const cr = Math.cos(rr),
      sr = Math.sin(rr);

    // Rz(roll)*Ry(yaw)*Rx(pitch) 前两行投影
    const axes = [
      [[cr * cy, sr * cy], '#ff453a'],
      [[cr * sy * sp - sr * cp, sr * sy * sp + cr * cp], '#30d158'],
      [[cr * sy * cp + sr * sp, sr * sy * cp - cr * sp], '#0a84ff'],
    ];

    c.save();
    c.globalAlpha = 0.95;
    c.lineWidth = 1.6;
    c.lineCap = 'round';
    for (const [dir, col] of axes) {
      const tx = origin.x + dir[0] * len;
      const ty = origin.y - dir[1] * len;
      c.strokeStyle = col;
      c.beginPath();
      c.moveTo(origin.x, origin.y);
      c.lineTo(tx, ty);
      c.stroke();

      c.fillStyle = col;
      c.beginPath();
      c.arc(tx, ty, 1.7, 0, Math.PI * 2);
      c.fill();
    }

    c.fillStyle = 'rgba(255,255,255,0.9)';
    c.beginPath();
    c.arc(origin.x, origin.y, 2.2, 0, Math.PI * 2);
    c.fill();
    c.restore();
  }
}

function hexAlpha(hex, a) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return `rgba(255,255,255,${a})`;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
