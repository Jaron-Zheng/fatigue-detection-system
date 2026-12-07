// 开测前录几秒正常睁眼算个体基线，不够数就退默认阈值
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
    this.validMs = 0;
    this.lastTs = null;
    this._earMedian = null;
  }

  get durationMs() {
    return CONFIG.calibration.durationSec * 1000;
  }

  start(now = performance.now()) {
    this.state = CalibState.COLLECTING;
    this.startTs = now;
    for (const buf of Object.values(this.samples)) {
      buf.length = 0;
    }
    this.result = null;
    this.lostFrames = 0;
    this.totalFrames = 0;
    this.validMs = 0;
    this.lastTs = null;
    this._earMedian = null;
  }

  reset() {
    this.state = CalibState.IDLE;
    this.startTs = 0;
    this.result = null;
    this.lostFrames = 0;
    this.totalFrames = 0;
    this.validMs = 0;
    this.lastTs = null;
    this._earMedian = null;
    Object.values(this.samples).forEach((b) => {
      b.length = 0;
    });
  }

  // 跳过采集，直接套默认固定阈值标成已完成
  useFallback() {
    this.state = CalibState.DONE;
    this.result = { ok: true, skipped: true, ...this._fallback() };
    return this.result;
  }

  progress() {
    if (this.state === CalibState.DONE) return 1;
    if (this.state !== CalibState.COLLECTING) return 0;
    return Math.min(1, this.validMs / this.durationMs);
  }

  /**
   * 喂入单帧特征推进基线标定
   * 攒够有效时长或等到超时上限后返回 true
   */
  feed(feat, now = performance.now()) {
    if (this.state !== CalibState.COLLECTING) return false;
    this.totalFrames++;

    // 单步最多算 500ms，切后台或卡帧别算进有效采集
    let dt = 0;
    if (this.lastTs !== null) dt = Math.min(Math.max(now - this.lastTs, 0), 500);
    this.lastTs = now;

    if (feat.ok) {
      this.validMs += dt;
      const buf = this.samples;
      // 过滤眨眼帧免得拉低 EAR 基线；头姿照常录
      const isBlink =
        (Number.isFinite(feat.blinkScore) && feat.blinkScore > 0.45) ||
        (buf.ear.length > 15 && this._earMedian !== null && feat.ear < this._earMedian * 0.75);
      if (!isBlink) {
        if (Number.isFinite(feat.ear)) {
          buf.ear.push(feat.ear);
          if (buf.ear.length > 15) this._earMedian = median(buf.ear);
        }
        if (Number.isFinite(feat.mar)) buf.mar.push(feat.mar);
        if (Number.isFinite(feat.scale)) buf.scale.push(feat.scale);
        if (Number.isFinite(feat.blinkScore)) buf.blink.push(feat.blinkScore);
      }
      if (Number.isFinite(feat.pitch)) buf.pitch.push(feat.pitch);
      if (Number.isFinite(feat.yaw)) buf.yaw.push(feat.yaw);
      if (Number.isFinite(feat.roll)) buf.roll.push(feat.roll);
    } else {
      this.lostFrames++;
    }

    // 一直找不到脸也不能无限卡在标定页，到上限直接收尾回退默认阈值
    const limitMs = this.durationMs + CONFIG.calibration.maxWaitSec * 1000;
    if (this.validMs >= this.durationMs || now - this.startTs >= limitMs) {
      this._finish();
      return true;
    }
    return false;
  }

  // 中位数抗噪：闭睁眼按比例，张嘴加固定增量
  _finish() {
    const calibCfg = CONFIG.calibration;
    const buf = this.samples;
    const earList = buf.ear;

    if (earList.length < calibCfg.minSamples) {
      this.state = CalibState.FAILED;
      this.result = {
        ok: false,
        reason: `有效样本不足（${earList.length}/${calibCfg.minSamples}）`,
        ...this._fallback(),
      };
      return;
    }

    const baseEar = median(earList);
    // 写成 !(>=) 把 NaN 一并挡住
    if (!(baseEar >= calibCfg.minEarBaseline)) {
      this.state = CalibState.FAILED;
      this.result = {
        ok: false,
        reason: `睁眼基线异常（${baseEar.toFixed(3)} < ${calibCfg.minEarBaseline}），标定期间请保持自然睁眼、正视镜头`,
        ...this._fallback(),
      };
      return;
    }

    const earStd = stdev(earList, mean(earList));
    const baseMar = buf.mar.length ? median(buf.mar) : 0.08;
    // 结合 EAR 变异系数和丢脸占比压到 0~1 质量分
    const coefVar = baseEar > 1e-6 ? earStd / baseEar : 1;
    const missRate = this.totalFrames ? this.lostFrames / this.totalFrames : 1;
    const quality = Math.max(0, Math.min(1, 1 - coefVar * 3 - missRate * 1.5));
    const qualityLabel = quality > 0.75 ? '优' : quality > 0.5 ? '良' : quality > 0.3 ? '中' : '差';

    this.state = CalibState.DONE;
    this.result = {
      ok: true,
      quality,
      qualityLabel,
      sampleCount: earList.length,
      faceLostRatio: missRate,
      earBaseline: baseEar,
      earStdev: earStd,
      earCloseThresh: baseEar * calibCfg.earCloseRatio,
      earOpenThresh: baseEar * calibCfg.earOpenRatio,
      marBaseline: baseMar,
      marOpenThresh: baseMar + calibCfg.marOpenDelta,
      pitch0: buf.pitch.length ? median(buf.pitch) : 0,
      yaw0: buf.yaw.length ? median(buf.yaw) : 0,
      roll0: buf.roll.length ? median(buf.roll) : 0,
      scaleBaseline: buf.scale.length ? median(buf.scale) : 0,
      blinkScoreBaseline: buf.blink.length ? median(buf.blink) : 0.05,
      calibratedAt: new Date().toISOString(),
    };
  }

  // 跳过或失败时回退的固定值
  _fallback() {
    const defaults = CONFIG.calibration.fallback;
    const ratio = CONFIG.calibration.earCloseRatio;
    return {
      quality: 0,
      qualityLabel: '未校准',
      // 反推一个等效睁眼基线，好让 _closureDegree 的归一化分母保持正常比例
      earBaseline: defaults.earClose / ratio,
      earCloseThresh: defaults.earClose,
      earOpenThresh: defaults.earOpen,
      marBaseline: 0.08,
      marOpenThresh: defaults.marOpen,
      pitch0: 0,
      yaw0: 0,
      roll0: 0,
      scaleBaseline: 0,
      blinkScoreBaseline: 0.05,
      calibratedAt: new Date().toISOString(),
    };
  }
}
