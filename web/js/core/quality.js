// 光照采样与人脸取景门控，用来挡掉过暗、背光和大角度侧脸帧
import { CONFIG } from '../config.js';
import { clamp } from '../util/math.js';

export class LightingMonitor {
  constructor() {
    this.W = 64;
    this.H = 36;
    this.ctx = null;
    this.reset();
  }

  reset() {
    this.lastAt = 0;
    this.result = { valid: true, label: '光照良好', average: 0, contrast: 0, darkRatio: 0, brightRatio: 0 };
  }

  // 按 lightingIntervalMs 节流抽样亮度与对比度，不用每帧都算
  evaluate(video, now) {
    const qualityCfg = CONFIG.quality;
    if (!qualityCfg.lightingEnabled || now - this.lastAt < qualityCfg.lightingIntervalMs) return this.result;
    if (!video || video.readyState < 2 || !video.videoWidth) return this.result;
    this.lastAt = now;

    try {
      const ctx = this._surface();
      ctx.drawImage(video, 0, 0, video.videoWidth, video.videoHeight, 0, 0, this.W, this.H);
      const pixels = ctx.getImageData(0, 0, this.W, this.H).data;
      const pixelCount = pixels.length / 4;
      let sum = 0;
      let sumSq = 0;
      let lowCount = 0;
      let highCount = 0;

      // 降采样到 64x36，用 Rec.709 算亮度均值和标准差来判暗/曝/背光
      for (let i = 0; i < pixels.length; i += 4) {
        const lum = 0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2];
        sum += lum;
        sumSq += lum * lum;
        if (lum < 45) lowCount++;
        if (lum > 235) highCount++;
      }

      const mean = sum / pixelCount;
      const stdDev = Math.sqrt(Math.max(0, sumSq / pixelCount - mean * mean));
      const darkRatio = lowCount / pixelCount;
      const brightRatio = highCount / pixelCount;

      let note = '光照良好';
      if (darkRatio > 0.5 || mean < 55) note = '光线偏暗，建议增加正面照明';
      else if (brightRatio > 0.35) note = '画面过曝，请避开强光直射';
      else if (stdDev < 18) note = '对比度不足，可能存在背光';

      this.result = {
        valid: note === '光照良好',
        label: note,
        average: mean,
        contrast: stdDev,
        darkRatio,
        brightRatio,
      };
    } catch {
      // 跨域视频调 getImageData 会抛 SecurityError，这里给 valid=null 代表无法判断
      this.result = { valid: null, label: '光照未知', average: 0, contrast: 0, darkRatio: 0, brightRatio: 0 };
    }
    return this.result;
  }

  _surface() {
    if (this.ctx) return this.ctx;
    let canvas;
    if (typeof OffscreenCanvas !== 'function') {
      // 旧环境没 OffscreenCanvas 就退回普通 canvas
      canvas = document.createElement('canvas');
      canvas.width = this.W;
      canvas.height = this.H;
    } else {
      canvas = new OffscreenCanvas(this.W, this.H);
    }
    // 频繁 readback 提示浏览器留在软件缓冲，省得每半秒从 GPU 回拷一次
    this.ctx = canvas.getContext('2d', { willReadFrequently: true });
    return this.ctx;
  }
}

// 人脸取景门控：距离不对、偏心、或者转头歪头太厉害就标无效
export function evaluateFaceQuality(landmarks, aspect, feat, calib) {
  const qualityCfg = CONFIG.quality;
  if (!qualityCfg.enabled) return { valid: true, reasons: [], label: '未启用门控' };
  if (!landmarks || !landmarks.length) return { valid: false, reasons: ['未检测到人脸'], label: '无人脸' };

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < landmarks.length; i++) {
    const pt = landmarks[i];
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }

  const boxWidth = maxX - minX;
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const offset = Math.hypot((cx - 0.5) * aspect, cy - 0.5);
  const reasons = [];
  if (boxWidth < qualityCfg.minFaceWidthRatio) reasons.push('面部距离过远，请靠近摄像头');
  if (boxWidth > qualityCfg.maxFaceWidthRatio) reasons.push('面部距离过近，请稍微后退');
  if (offset > qualityCfg.maxCenterOffset) reasons.push('请将面部移到画面中央');

  // 故意不卡 pitch（低头）：犯困本来就爱低头，拦掉了反而在该报时失声
  const baseYaw = calib ? calib.yaw0 : 0;
  const baseRoll = calib ? calib.roll0 : 0;
  const yawDiff = Math.abs((feat.yaw || 0) - baseYaw);
  const rollDiff = Math.abs((feat.roll || 0) - baseRoll);
  if (yawDiff > qualityCfg.maxYawDeg) reasons.push('头部侧转过大，请正对摄像头');
  if (rollDiff > qualityCfg.maxRollDeg) reasons.push('头部侧倾过大，请扶正头部');

  return {
    valid: reasons.length === 0,
    reasons,
    label: reasons.length ? '质量不足' : '良好',
    faceWidthRatio: clamp(boxWidth, 0, 1),
    centerOffset: offset,
    yawDev: yawDiff,
    rollDev: rollDiff,
  };
}
