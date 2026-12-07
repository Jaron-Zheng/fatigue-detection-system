// 开测前采几秒自然睁眼帧算个人基线，采不到就退回默认固定阈值
import { CONFIG } from '../config.js';
import { median, stdev, mean } from '../util/math.js';

export const CalibState = {
  IDLE: 'idle',
  COLLECTING: 'collecting',
  DONE: 'done',
  FAILED: 'failed',
};

export class Calibrator {
  constructor() {
    this.state = CalibState.IDLE;
    this.startTs = 0;
    this.samples = { ear: [], mar: [], pitch: [], yaw: [], roll: [], scale: [], blink: [] };
    this.result = null;
    this.lostFrames = 0;
    this.totalFrames = 0;
  }

  get durationMs() {
    return CONFIG.calibration.durationSec * 1000;
  }

  start(now = performance.now()) {
    this.state = CalibState.COLLECTING;
    this.startTs = now;
    Object.values(this.samples).forEach((arr) => {
      arr.length = 0;
    });
    this.result = null;
    this.lostFrames = 0;
    this.totalFrames = 0;
    this.validMs = 0;
    this.lastTs = null;
  }

  reset() {
    this.state = CalibState.IDLE;
    this.result = null;
    for (const k of Object.keys(this.samples)) {
      this.samples[k].length = 0;
    }
  }

  useFallback() {
    this.state = CalibState.DONE;
    this.result = { ok: true, skipped: true, ...this._fallback() };
    return this.result;
  }

  progress() {
    if (this.state === CalibState.COLLECTING) {
      return Math.min(1, this.validMs / this.durationMs);
    }
    return this.state === CalibState.DONE ? 1 : 0;
  }

  feed(feat, now = performance.now()) {
    if (this.state !== CalibState.COLLECTING) return false;
    this.totalFrames++;

    // 单帧步长封顶 500ms，页面卡顿或切走再切回不能白蹭进有效时长
    const dt = this.lastTs !== null ? Math.min(Math.max(now - this.lastTs, 0), 500) : 0;
    this.lastTs = now;

    if (feat.ok) {
      this.validMs += dt;
      const s = this.samples;
      // 眨眼帧踢掉，不然睁眼基线会被拉低；头部姿态不受眨眼影响照收
      const blinking =
        (Number.isFinite(feat.blinkScore) && feat.blinkScore > 0.45) ||
        (s.ear.length > 15 && feat.ear < median(s.ear) * 0.75);
      if (!blinking) {
        if (Number.isFinite(feat.ear)) s.ear.push(feat.ear);
        if (Number.isFinite(feat.mar)) s.mar.push(feat.mar);
        if (Number.isFinite(feat.scale)) s.scale.push(feat.scale);
        if (Number.isFinite(feat.blinkScore)) s.blink.push(feat.blinkScore);
      }
      if (Number.isFinite(feat.pitch)) s.pitch.push(feat.pitch);
      if (Number.isFinite(feat.yaw)) s.yaw.push(feat.yaw);
      if (Number.isFinite(feat.roll)) s.roll.push(feat.roll);
    } else {
      this.lostFrames++;
    }

    const deadline = this.durationMs + CONFIG.calibration.maxWaitSec * 1000;
    if (this.validMs >= this.durationMs || now - this.startTs >= deadline) {
      this._finish();
      return true;
    }
    return false;
  }

  // 用中位数当个人基准（抗离群帧），闭眼/睁眼按比例算，张嘴按增量算
  _finish() {
    const cfg = CONFIG.calibration;
    const s = this.samples;
    const ears = s.ear;

    if (ears.length < cfg.minSamples) {
      this.state = CalibState.FAILED;
      this.result = {
        ok: false,
        reason: `有效样本不足（${ears.length}/${cfg.minSamples}）`,
        ...this._fallback(),
      };
      return;
    }

    const earMid = median(ears);
    // 用 !(>=) 顺便把 NaN 拦掉
    if (!(earMid >= cfg.minEarBaseline)) {
      this.state = CalibState.FAILED;
      this.result = {
        ok: false,
        reason: `睁眼基线异常（${earMid.toFixed(3)} < ${cfg.minEarBaseline}），标定期间请保持自然睁眼、正视镜头`,
        ...this._fallback(),
      };
      return;
    }

    const sd = stdev(ears, mean(ears));
    const marMid = s.mar.length ? median(s.mar) : 0.08;
    // 综合 EAR 变异系数与丢脸比例给出 0~1 的标定质量分
    const cv = earMid > 1e-6 ? sd / earMid : 1;
    const lostRatio = this.totalFrames ? this.lostFrames / this.totalFrames : 1;
    const q = Math.max(0, Math.min(1, 1 - cv * 3 - lostRatio * 1.5));

    this.state = CalibState.DONE;
    this.result = {
      ok: true,
      quality: q,
      qualityLabel: q > 0.75 ? '优' : q > 0.5 ? '良' : q > 0.3 ? '中' : '差',
      sampleCount: ears.length,
      faceLostRatio: lostRatio,
      earBaseline: earMid,
      earStdev: sd,
      earCloseThresh: earMid * cfg.earCloseRatio,
      earOpenThresh: earMid * cfg.earOpenRatio,
      marBaseline: marMid,
      marOpenThresh: marMid + cfg.marOpenDelta,
      pitch0: s.pitch.length ? median(s.pitch) : 0,
      yaw0: s.yaw.length ? median(s.yaw) : 0,
      roll0: s.roll.length ? median(s.roll) : 0,
      scaleBaseline: s.scale.length ? median(s.scale) : 0,
      blinkScoreBaseline: s.blink.length ? median(s.blink) : 0.05,
      calibratedAt: new Date().toISOString(),
    };
  }

  // 标定跳过或失败时的兜底固定阈值
  _fallback() {
    const fb = CONFIG.calibration.fallback;
    return {
      quality: 0,
      qualityLabel: '未校准',
      earBaseline: fb.earClose / CONFIG.calibration.earCloseRatio,
      earCloseThresh: fb.earClose,
      earOpenThresh: fb.earOpen,
      marBaseline: 0.08,
      marOpenThresh: fb.marOpen,
      pitch0: 0,
      yaw0: 0,
      roll0: 0,
      scaleBaseline: 0,
      blinkScoreBaseline: 0.05,
      calibratedAt: new Date().toISOString(),
    };
  }
}
