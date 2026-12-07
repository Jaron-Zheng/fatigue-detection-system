// 视频叠加层绘制：真实模式画 478 点网格/轮廓/姿态轴，演示模式画参数驱动示意脸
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
    const { w, h, ctx } = fitCanvas(this.canvas);
    this.w = w;
    this.h = h;
    this.ctx = ctx;
  }

  clear() {
    if (!this.w) this.resize();
    this.ctx.clearRect(0, 0, this.w, this.h);
  }

  draw(feat, state, videoSize) {
    if (!this.w) this.resize();
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.w, this.h);
    if (!feat || !feat.ok || !feat.landmarks) return;

    const landmarks = feat.landmarks;
    const toCanvas = this._makeMapper(videoSize);
    const col = this.colors;
    const opt = CONFIG.render;

    if (opt.showMesh) {
      if (this.meshEdges) {
        // 先按脸廓 clip 一圈，免得网格线扎到外面去
        ctx.save();
        this._pathPts(ctx, landmarks, CONTOUR_FACE_OVAL, toCanvas, true);
        ctx.clip();
        ctx.strokeStyle = col.meshLine;
        ctx.lineWidth = 1;
        const path = new Path2D();
        for (let i = 0; i < this.meshEdges.length; i++) {
          const [a, b] = this.meshEdges[i];
          const p0 = toCanvas(landmarks[a]);
          const p1 = toCanvas(landmarks[b]);
          path.moveTo(p0.x, p0.y);
          path.lineTo(p1.x, p1.y);
        }
        ctx.stroke(path);
        ctx.restore();
      } else {
        ctx.fillStyle = col.mesh;
        const path = new Path2D();
        for (let i = 0; i < MESH_SPARSE.length; i++) {
          const pt = toCanvas(landmarks[MESH_SPARSE[i]]);
          path.moveTo(pt.x + 0.9, pt.y);
          path.arc(pt.x, pt.y, 0.9, 0, Math.PI * 2);
        }
        ctx.fill(path);
        if (!this._noEdges) this._loadEdges();
      }
    }

    if (opt.showContours) {
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';

      ctx.lineWidth = 1.5;
      this._pathPts(ctx, landmarks, CONTOUR_FACE_OVAL, toCanvas, true);
      ctx.strokeStyle = col.oval;
      ctx.stroke();

      ctx.strokeStyle = 'rgba(255,255,255,0.4)';
      ctx.lineWidth = 1.25;
      this._pathPts(ctx, landmarks, CONTOUR_LEFT_BROW, toCanvas, false);
      ctx.stroke();
      this._pathPts(ctx, landmarks, CONTOUR_RIGHT_BROW, toCanvas, false);
      ctx.stroke();

      const closed = Boolean(state && state.closed);
      const eyeCol = closed ? col.eyeClosed : col.eye;
      ctx.strokeStyle = eyeCol;
      ctx.lineWidth = closed ? 2.5 : 1.5;
      ctx.shadowColor = eyeCol;
      ctx.shadowBlur = closed ? 9 : 0;
      this._pathPts(ctx, landmarks, CONTOUR_LEFT_EYE, toCanvas, true);
      ctx.stroke();
      this._pathPts(ctx, landmarks, CONTOUR_RIGHT_EYE, toCanvas, true);
      ctx.stroke();
      ctx.shadowBlur = 0;

      const open = Boolean(state && state.mouthOpen);
      ctx.strokeStyle = open ? col.mouth : 'rgba(255,255,255,0.5)';
      ctx.lineWidth = open ? 2.1 : 1.5;
      if (open) {
        ctx.shadowColor = col.mouth;
        ctx.shadowBlur = 8;
      }
      this._pathPts(ctx, landmarks, CONTOUR_LIPS_OUTER, toCanvas, true);
      ctx.stroke();
      this._pathPts(ctx, landmarks, CONTOUR_LIPS_INNER, toCanvas, true);
      ctx.stroke();
      ctx.shadowBlur = 0;
    }

    if (opt.showIris && landmarks.length > IRIS_LEFT_CENTER) {
      ctx.strokeStyle = col.iris;
      ctx.fillStyle = col.iris;
      ctx.lineWidth = 1.25;
      for (const ring of [IRIS_LEFT, IRIS_RIGHT]) {
        this._pathPts(ctx, landmarks, ring, toCanvas, true);
        ctx.stroke();
      }
      for (const centerIdx of [IRIS_LEFT_CENTER, IRIS_RIGHT_CENTER]) {
        const pt = toCanvas(landmarks[centerIdx]);
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 1.8, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    this._drawAxes(ctx, feat, toCanvas(landmarks[NOSE_TIP]), feat.scale);
  }

  // 演示模式没真画面，按合成的 EAR/MAR/欧拉角画张示意脸
  drawSynthetic(feat, state) {
    if (!this.w) this.resize();
    const ctx = this.ctx;
    const w = this.w;
    const h = this.h;
    ctx.clearRect(0, 0, w, h);
    if (!feat) return;

    const midX = w / 2;
    const midY = h * 0.46;
    const rad = Math.min(w, h) * 0.26;
    const yawR = (feat.yaw || 0) * DEG2RAD;
    const rollR = (feat.roll || 0) * DEG2RAD;
    const pitchR = (feat.pitch || 0) * DEG2RAD;

    const open = clamp((feat.ear - 0.055) / (0.3 - 0.055), 0, 1);
    const jaw = clamp(feat.jawOpen ?? clamp((feat.mar - 0.06) / (0.85 - 0.06), 0, 1), 0, 1);
    const lv = (state && state.level) || 'awake';
    const lvPalette = {
      awake: cssVar('--lv-awake', '#1fa355'),
      mild: cssVar('--lv-mild', '#a87705'),
      moderate: cssVar('--lv-moderate', '#f2680c'),
      severe: cssVar('--lv-severe', '#e02b2b'),
    };
    const tone = lvPalette[lv] || lvPalette.awake;

    let tired = 0;
    if (lv === 'severe') tired = 1;
    else if (lv === 'moderate') tired = 0.6;
    else if (lv === 'mild') tired = 0.3;
    const bobY = Math.sin((feat.ts || 0) / 1900) * rad * 0.012;

    ctx.save();
    ctx.translate(midX + Math.sin(yawR) * rad * 0.55, midY + Math.sin(pitchR) * rad * 0.38 + bobY);
    ctx.rotate(rollR);
    const scaleX = Math.cos(yawR);

    ctx.strokeStyle = hexAlpha(tone, 0.55);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(0, 0, rad * 1.28, 0, Math.PI * 2);
    ctx.stroke();

    this._drawFakeHead(ctx, rad, scaleX);
    this._drawFakeFace(ctx, rad, scaleX, open, jaw, tired, state, Math.sin(yawR));
    ctx.restore();

    const pillTxt = `演示模式 · ${feat.phase || '--'}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const pillW = Math.max(150, ctx.measureText(pillTxt).width + 64);
    const pillH = 28;
    const pillY = h - 52;

    ctx.fillStyle = 'rgba(0,0,0,0.5)';
    ctx.strokeStyle = hexAlpha(tone, 0.55);
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.roundRect(w / 2 - pillW / 2, pillY, pillW, pillH, pillH / 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = tone;
    ctx.beginPath();
    ctx.arc(w / 2 - pillW / 2 + 16, pillY + pillH / 2, 3.2, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.font = '600 13px Inter, system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText(pillTxt, w / 2 + 8, pillY + pillH / 2 + 0.5);

    ctx.font = '400 11px Inter, system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.textBaseline = 'alphabetic';
    const hint = document.body.classList.contains('pro-mode')
      ? '示意脸由 EAR / MAR / 头部角度直接驱动，用于演示与自动化测试'
      : '这是模拟出来的脸，不使用摄像头';
    ctx.fillText(hint, w / 2, h - 14);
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

  // 懒加载 MediaPipe 官方三角网格边表，并只保留稀疏子集内的连边
  async _loadEdges() {
    try {
      const vendorUrl = new URL('../../vendor', import.meta.url).href;
      const mod = await import(`${vendorUrl}/tasks-vision/vision_bundle.mjs`);
      const edges = mod.FaceLandmarker.FACE_LANDMARKS_TESSELATION;
      if (!Array.isArray(edges) || !edges.length) throw new Error('empty tessellation');

      const wanted = new Set(MESH_SPARSE);
      const pairs = [];
      for (let i = 0; i < edges.length; i++) {
        const seg = edges[i];
        if (wanted.has(seg.start) && wanted.has(seg.end)) pairs.push([seg.start, seg.end]);
      }
      this.meshEdges = pairs;
    } catch {
      // 边表加载失败就不再重试了，退回稀疏点云
      this._noEdges = true;
    }
  }

  _drawFakeHead(ctx, rad, fx) {
    const halfW = rad * 0.72 * Math.max(0.72, fx);
    const halfH = rad * 1.02;
    ctx.beginPath();
    ctx.moveTo(0, -halfH);
    ctx.bezierCurveTo(halfW * 0.82, -halfH, halfW, -halfH * 0.55, halfW * 0.98, -halfH * 0.08);
    ctx.bezierCurveTo(halfW * 0.96, halfH * 0.4, halfW * 0.5, halfH * 0.9, 0, halfH * 0.98);
    ctx.bezierCurveTo(-halfW * 0.5, halfH * 0.9, -halfW * 0.96, halfH * 0.4, -halfW * 0.98, -halfH * 0.08);
    ctx.bezierCurveTo(-halfW, -halfH * 0.55, -halfW * 0.82, -halfH, 0, -halfH);
    ctx.closePath();
    ctx.fillStyle = 'rgba(255,255,255,0.035)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.5)';
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }

  _drawFakeFace(ctx, rad, fx, open, jaw, fatigueWeight, state, gaze = 0) {
    const mouthOpen = Boolean(state && state.mouthOpen);
    const ey = -rad * 0.02;
    const eyeDx = rad * 0.33 * Math.max(0.78, fx);
    const eyeHw = rad * 0.17;
    const topH = rad * 0.115 * (0.06 + 0.94 * open) * (1 - fatigueWeight * 0.32);
    const botH = rad * 0.068;

    const sides = [-1, 1];
    for (let i = 0; i < sides.length; i++) {
      const side = sides[i];
      const cx = side * eyeDx;
      const drop = fatigueWeight * rad * 0.055 + (1 - open) * rad * 0.018;
      const by = ey - rad * 0.15 - drop;
      const xIn = cx - side * eyeHw * 1.0;
      const xOut = cx + side * eyeHw * 1.18;

      ctx.strokeStyle = 'rgba(255,255,255,0.6)';
      ctx.lineWidth = rad * 0.024;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(xIn, by + rad * 0.012 + fatigueWeight * rad * 0.026);
      ctx.quadraticCurveTo(cx, by - rad * 0.05, xOut, by + rad * 0.014);
      ctx.stroke();
      ctx.lineCap = 'butt';

      if (topH > rad * 0.012) {
        const eyePath = () => {
          ctx.beginPath();
          ctx.moveTo(cx - eyeHw, ey);
          ctx.quadraticCurveTo(cx, ey - topH * 2.0, cx + eyeHw, ey);
          ctx.quadraticCurveTo(cx, ey + botH * 2.0, cx - eyeHw, ey);
          ctx.closePath();
        };

        eyePath();
        ctx.fillStyle = 'rgba(8,12,17,0.88)';
        ctx.fill();

        ctx.save();
        eyePath();
        ctx.clip();
        const irisR = rad * 0.062;
        const irisX = cx + gaze * rad * 0.035;
        const irisY = ey - topH * 0.22 + botH * 0.2;

        ctx.fillStyle = 'rgba(122,146,178,0.92)';
        ctx.beginPath();
        ctx.arc(irisX, irisY, irisR, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = 'rgba(4,8,12,0.75)';
        ctx.beginPath();
        ctx.arc(irisX, irisY, irisR * 0.45, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = 'rgba(255,255,255,0.9)';
        ctx.beginPath();
        ctx.arc(irisX - irisR * 0.32, irisY - irisR * 0.36, irisR * 0.24, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        ctx.strokeStyle = 'rgba(255,255,255,0.85)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(cx - eyeHw, ey);
        ctx.quadraticCurveTo(cx, ey - topH * 2.0, cx + eyeHw, ey);
        ctx.stroke();

        ctx.strokeStyle = 'rgba(255,255,255,0.28)';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(cx - eyeHw, ey);
        ctx.quadraticCurveTo(cx, ey + botH * 2.0, cx + eyeHw, ey);
        ctx.stroke();
      } else {
        ctx.strokeStyle = this.colors.eyeClosed;
        ctx.lineWidth = 2.2;
        ctx.lineCap = 'round';
        ctx.shadowColor = this.colors.eyeClosed;
        ctx.shadowBlur = 9;
        ctx.beginPath();
        ctx.moveTo(cx - eyeHw, ey - rad * 0.012);
        ctx.quadraticCurveTo(cx, ey + rad * 0.05, cx + eyeHw, ey - rad * 0.012);
        ctx.stroke();
        ctx.shadowBlur = 0;
        ctx.lineCap = 'butt';
      }
    }

    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 1.5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(gaze * rad * 0.02, rad * 0.02);
    ctx.quadraticCurveTo(gaze * rad * 0.045, rad * 0.16, gaze * rad * 0.015, rad * 0.235);
    ctx.stroke();
    ctx.lineCap = 'butt';

    const mouthHw = rad * 0.2 * Math.max(0.8, fx);
    const mouthY = rad * 0.5;
    const lipTop = mouthY - rad * 0.026 - jaw * rad * 0.05;
    const lipBot = mouthY + rad * 0.028 + jaw * rad * 0.34;
    const round = clamp((jaw - 0.35) / 0.65, 0, 1);
    const bcy = mouthY + (lipBot - mouthY) * (1 - round * 0.45);
    const bcx = mouthHw * (1 - round * 0.15);

    ctx.beginPath();
    ctx.moveTo(-mouthHw, mouthY - rad * 0.006);
    ctx.quadraticCurveTo(-mouthHw * 0.5, lipTop, 0, lipTop);
    ctx.quadraticCurveTo(mouthHw * 0.5, lipTop, mouthHw, mouthY - rad * 0.006);
    ctx.quadraticCurveTo(bcx, bcy, 0, lipBot - round * rad * 0.02);
    ctx.quadraticCurveTo(-bcx, bcy, -mouthHw, mouthY - rad * 0.006);
    ctx.closePath();

    ctx.fillStyle = jaw > 0.06 ? 'rgba(10,7,11,0.92)' : 'rgba(255,255,255,0.05)';
    ctx.fill();

    ctx.strokeStyle = mouthOpen ? this.colors.mouth : 'rgba(255,255,255,0.5)';
    ctx.lineWidth = mouthOpen ? 2.1 : 1.5;
    if (mouthOpen) {
      ctx.shadowColor = this.colors.mouth;
      ctx.shadowBlur = 8;
    }
    ctx.stroke();
    ctx.shadowBlur = 0;
  }

  // 归一化坐标按 object-fit: cover 映射回 canvas，镜像方向跟 video 同步
  _makeMapper(videoSize) {
    const vidW = (videoSize && videoSize.vw) || 4;
    const vidH = (videoSize && videoSize.vh) || 3;
    const cvsW = this.w;
    const cvsH = this.h;
    const scale = Math.max(cvsW / vidW, cvsH / vidH);
    const drawW = vidW * scale;
    const drawH = vidH * scale;
    const offX = (cvsW - drawW) / 2;
    const offY = (cvsH - drawH) / 2;
    const flipped = CONFIG.render.mirror;
    return (pt) => {
      const nx = flipped ? 1 - pt.x : pt.x;
      return { x: offX + nx * drawW, y: offY + pt.y * drawH };
    };
  }

  _pathPts(ctx, landmarks, indices, map, closed) {
    ctx.beginPath();
    for (let i = 0; i < indices.length; i++) {
      const pt = map(landmarks[indices[i]]);
      if (i === 0) ctx.moveTo(pt.x, pt.y);
      else ctx.lineTo(pt.x, pt.y);
    }
    if (closed) ctx.closePath();
  }

  // 在鼻尖处画红/绿/蓝三轴，直观反映当前解算出的头部姿态
  _drawAxes(ctx, feat, origin, scale) {
    if (!Number.isFinite(feat.pitch)) return;

    const arm = Math.max(30, Math.min(70, (scale || 0.2) * this.w * 0.5));
    const flip = CONFIG.render.mirror ? -1 : 1;
    const rx = feat.pitch * DEG2RAD;
    const ry = feat.yaw * DEG2RAD * flip;
    const rz = feat.roll * DEG2RAD * flip;

    const cp = Math.cos(rx);
    const sp = Math.sin(rx);
    const cy = Math.cos(ry);
    const sy = Math.sin(ry);
    const cr = Math.cos(rz);
    const sr = Math.sin(rz);

    // 取 Rz(roll) * Ry(yaw) * Rx(pitch) 前两行做正交投影
    const axes = [
      [[cr * cy, sr * cy], '#ff453a'],
      [[cr * sy * sp - sr * cp, sr * sy * sp + cr * cp], '#30d158'],
      [[cr * sy * cp + sr * sp, sr * sy * cp - cr * sp], '#0a84ff'],
    ];

    ctx.save();
    ctx.globalAlpha = 0.95;
    ctx.lineWidth = 1.6;
    ctx.lineCap = 'round';
    for (let i = 0; i < axes.length; i++) {
      const [dir, col] = axes[i];
      const tx = origin.x + dir[0] * arm;
      const ty = origin.y - dir[1] * arm;
      ctx.strokeStyle = col;
      ctx.beginPath();
      ctx.moveTo(origin.x, origin.y);
      ctx.lineTo(tx, ty);
      ctx.stroke();

      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(tx, ty, 1.7, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    ctx.beginPath();
    ctx.arc(origin.x, origin.y, 2.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

function hexAlpha(hex, a) {
  const hit = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!hit) return `rgba(255,255,255,${a})`;
  const rgb = parseInt(hit[1], 16);
  const r = (rgb >> 16) & 255;
  const g = (rgb >> 8) & 255;
  const b = rgb & 255;
  return `rgba(${r},${g},${b},${a})`;
}
