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

  evaluate(video, now) {
    const cfg = CONFIG.quality;
    if (!cfg.lightingEnabled || now - this.lastAt < cfg.lightingIntervalMs) return this.result;
    if (!video || video.readyState < 2 || !video.videoWidth) return this.result;
    this.lastAt = now;

    try {
      const c = this._surface();
      c.drawImage(video, 0, 0, video.videoWidth, video.videoHeight, 0, 0, this.W, this.H);
      const data = c.getImageData(0, 0, this.W, this.H).data;
      const n = data.length / 4;
      let sum = 0;
      let sq = 0;
      let dark = 0;
      let bright = 0;

      // 缩到 64x36 按 Rec.709 算亮度均值与标准差，判过暗/过曝/背光
      for (let i = 0; i < data.length; i += 4) {
        const y = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
        sum += y;
        sq += y * y;
        if (y < 45) dark++;
        if (y > 235) bright++;
      }

      const avg = sum / n;
      const std = Math.sqrt(Math.max(0, sq / n - avg * avg));
      const dr = dark / n;
      const br = bright / n;

      let tag = '光照良好';
      if (dr > 0.5 || avg < 55) tag = '光线偏暗，建议增加正面照明';
      else if (br > 0.35) tag = '画面过曝，请避开强光直射';
      else if (std < 18) tag = '对比度不足，可能存在背光';

      this.result = {
        valid: tag === '光照良好',
        label: tag,
        average: avg,
        contrast: std,
        darkRatio: dr,
        brightRatio: br,
      };
    } catch {
      // 跨域视频源会让 getImageData 抛 SecurityError，valid=null 表示没测成
      this.result = { valid: null, label: '光照未知', average: 0, contrast: 0, darkRatio: 0, brightRatio: 0 };
    }
    return this.result;
  }

  _surface() {
    if (this.ctx) return this.ctx;
    let cv;
    if (typeof OffscreenCanvas === 'function') {
      cv = new OffscreenCanvas(this.W, this.H);
    } else {
      // 老浏览器没有 OffscreenCanvas，回退普通 canvas
      cv = document.createElement('canvas');
      cv.width = this.W;
      cv.height = this.H;
    }
    this.ctx = cv.getContext('2d', { willReadFrequently: true });
    return this.ctx;
  }
}

// 取景门控：太远/太近/偏离中心/侧转侧倾过大判无效
export function evaluateFaceQuality(lm, aspect, feat, calib) {
  const cfg = CONFIG.quality;
  if (!cfg.enabled) return { valid: true, reasons: [], label: '未启用门控' };
  if (!lm || !lm.length) return { valid: false, reasons: ['未检测到人脸'], label: '无人脸' };

  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (const p of lm) {
    if (p.x < x0) x0 = p.x;
    if (p.x > x1) x1 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.y > y1) y1 = p.y;
  }

  const fw = x1 - x0;
  const dist = Math.hypot(((x0 + x1) / 2 - 0.5) * aspect, (y0 + y1) / 2 - 0.5);
  const bad = [];
  if (fw < cfg.minFaceWidthRatio) bad.push('面部距离过远，请靠近摄像头');
  if (fw > cfg.maxFaceWidthRatio) bad.push('面部距离过近，请稍微后退');
  if (dist > cfg.maxCenterOffset) bad.push('请将面部移到画面中央');

  // 低头(pitch)故意不拦：打盹本来就会低头，当成坏数据过滤掉等于最该报警时哑火
  const dyaw = Math.abs((feat.yaw || 0) - (calib ? calib.yaw0 : 0));
  const droll = Math.abs((feat.roll || 0) - (calib ? calib.roll0 : 0));
  if (dyaw > cfg.maxYawDeg) bad.push('头部侧转过大，请正对摄像头');
  if (droll > cfg.maxRollDeg) bad.push('头部侧倾过大，请扶正头部');

  return {
    valid: bad.length === 0,
    reasons: bad,
    label: bad.length ? '质量不足' : '良好',
    faceWidthRatio: clamp(fw, 0, 1),
    centerOffset: dist,
    yawDev: dyaw,
    rollDev: droll,
  };
}
