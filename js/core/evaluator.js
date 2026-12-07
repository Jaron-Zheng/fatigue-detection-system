// 离线视频评测：按固定步长 seek 取帧，走实时同款算法链再对人工标注

import { CONFIG } from '../config.js';
import { FeatureExtractor } from './features.js';
import { Calibrator, CalibState } from './calibration.js';
import { IndicatorEngine } from './indicators.js';
import { FusionEngine } from './fusion.js';
import { evaluateFaceQuality } from './quality.js';
import { computeMetrics, computeLatency, sweepPositiveThreshold } from './evaluation.js';

export class VideoEvaluator {
  constructor(engine, source) {
    this.engine = engine;
    this.source = source;
    this.cancelled = false;
  }

  cancel() {
    this.cancelled = true;
  }

  async run(opts = undefined) {
    const o = opts || {};
    const cfg = CONFIG.evaluation;
    const stepMs = o.stepMs || cfg.stepMs;
    const calibSec = o.calibSec === undefined ? cfg.calibSec : o.calibSec;
    const anno = o.annotation || null;
    const posFrom = o.positiveFrom || 'mild';
    const cb = o.onProgress;
    const annoSnap = anno ? anno.toJSON() : [];

    const dur = this.source.duration;
    if (!(dur > 0)) return { error: '无法获取视频时长，请确认文件完整' };

    // 步长超过断档阈值的话每帧都会被判间断，PERCLOS 永远攒不起来
    if (stepMs > CONFIG.window.maxSampleGapMs) {
      return {
        error:
          `采样步长 ${stepMs}ms 超过了观测间断阈值 ${CONFIG.window.maxSampleGapMs}ms，` +
          `每一帧都会被判为间断而无法累积 PERCLOS。请把步长调小。`,
      };
    }

    this.cancelled = false;
    const fx = new FeatureExtractor();
    const cal = new Calibrator();
    const ind = new IndicatorEngine();
    const fus = new FusionEngine();
    const ar = this.source.aspect;

    // MediaPipe VIDEO 模式时间戳必须单调递增，先要一段基准
    const baseTs = this.engine.reserveTimestampBase(2000);
    const calWinMs = Math.ceil(Math.min(calibSec, dur) * 1000) + stepMs;
    const evalBase = baseTs + calWinMs + 1000;

    let calRes;
    let calMeta = { used: false };
    if (calibSec > 0) {
      const savedDur = CONFIG.calibration.durationSec;
      try {
        CONFIG.calibration.durationSec = calibSec;
        cal.start(0);
        const endSec = Math.min(calibSec, dur);
        const total = Math.max(1, Math.ceil((endSec * 1000) / stepMs));
        let cnt = 0;
        if (cb) cb(0, total, 0, 'calib');
        for (let t = 0; t < endSec; t += stepMs / 1000) {
          if (this.cancelled) return { cancelled: true };
          await this.source.seekTo(t);
          const ms = t * 1000;
          const det = this.engine.detect(this.source.video, Math.round(baseTs + ms), true);
          const feat = det ? fx.extract(det, ms, ar) : { ok: false, ts: ms };
          cnt++;
          if (cb && (cnt % 8 === 0 || cnt === total)) cb(cnt, total, t, 'calib');
          if (cal.feed(feat, ms)) break;
        }
        if (cal.state !== CalibState.DONE) cal._finish();
      } finally {
        CONFIG.calibration.durationSec = savedDur;
      }

      calRes = cal.result;
      calMeta = {
        used: true,
        ok: !!(calRes && calRes.ok),
        reason: calRes && calRes.reason,
        earBaseline: calRes && calRes.earBaseline,
        earCloseThresh: calRes && calRes.earCloseThresh,
        quality: calRes && calRes.qualityLabel,
        sampleCount: calRes && calRes.sampleCount,
        durationSec: calibSec,
      };
    }

    if (!calRes || !calRes.ok) {
      calRes = cal.useFallback();
      calMeta.fallback = true;
    }

    fx.reset();
    const list = [];
    const totalSteps = Math.max(1, Math.floor((dur * 1000) / stepMs));
    let done = 0;
    let lostCnt = 0;

    for (let ms = 0; ms < dur * 1000; ms += stepMs) {
      if (this.cancelled) return { cancelled: true };
      const tSec = ms / 1000;
      await this.source.seekTo(tSec);

      const det = this.engine.detect(this.source.video, Math.round(evalBase + ms), true);
      const feat = det ? fx.extract(det, ms, ar) : { ok: false, ts: ms };
      if (!feat.ok) lostCnt++;

      let q = null;
      if (feat.ok && feat.landmarks) {
        q = {
          face: evaluateFaceQuality(feat.landmarks, ar, feat, calRes),
          lighting: { valid: true, label: '光照未评估' },
        };
      }

      const ix = ind.update(feat, calRes, q);
      const fz = fus.evaluate(ix, calRes);
      ind.pushScore(ms, fz.score);

      list.push({
        tSec: Number(tSec.toFixed(3)),
        tMs: Math.round(ms),
        score: Number(fz.score.toFixed(2)),
        raw: Number(fz.raw.toFixed(2)),
        level: fz.level,
        unreliable: fz.unreliable,
        perclos: Number(ix.perclos.toFixed(4)),
        perclosReady: ix.perclosReady,
        maxClosureMs: Math.round(ix.maxClosureMs),
        currentClosureMs: Math.round(ix.currentClosureMs),
        blinkRate: Number(ix.blinkRate.toFixed(2)),
        avgBlinkMs: Number.isFinite(ix.avgBlinkMs) ? Math.round(ix.avgBlinkMs) : null,
        yawnRate: Number(ix.yawnRate.toFixed(3)),
        nodRate: Number(ix.nodRate.toFixed(3)),
        headDevRatio: Number(ix.headDevRatio.toFixed(3)),
        ear: feat.ok && Number.isFinite(feat.ear) ? Number(feat.ear.toFixed(4)) : null,
        mar: feat.ok && Number.isFinite(feat.mar) ? Number(feat.mar.toFixed(4)) : null,
        pitch: feat.ok && Number.isFinite(feat.pitch) ? Number(feat.pitch.toFixed(2)) : null,
        yaw: feat.ok && Number.isFinite(feat.yaw) ? Number(feat.yaw.toFixed(2)) : null,
        facePresent: feat.ok ? 1 : 0,
        dataValid: ix.dataValid === false ? 0 : 1,
      });

      done++;
      if (cb && (done % 8 === 0 || done === totalSteps)) cb(done, totalSteps, tSec, 'eval');
      // 隔几帧让一下主线程，不然进度条卡死
      if (done % 4 === 0) await new Promise((r) => setTimeout(r, 0));
    }

    let metrics = null;
    let latency = null;
    let sweep = null;
    let labelStats = null;

    if (anno && anno.intervals.length) {
      const pairs = [];
      const series = [];
      const tally = { normal: 0, fatigue: 0, ignore: 0, unlabeled: 0 };

      for (let i = 0; i < list.length; i++) {
        const s = list[i];
        const truth = anno.labelAt(s.tSec) || 'unlabeled';
        s.truth = truth;
        pairs.push({ truth, pred: s.level, weightMs: stepMs });
        series.push({ tSec: s.tSec, truth, pred: s.level });
        tally[truth] = (tally[truth] || 0) + 1;
      }

      metrics = computeMetrics(pairs, posFrom);
      latency = computeLatency(series, posFrom);
      sweep = sweepPositiveThreshold(pairs);

      const secs = {};
      for (const k of Object.keys(tally)) secs[k] = (tally[k] * stepMs) / 1000;
      labelStats = { counts: tally, secs, coverageSec: anno.coverage };
    }

    const events = ind.events.map((e) => ({
      type: e.type,
      tSec: Number((e.ts / 1000).toFixed(2)),
      level: e.level || 'info',
      message: e.message || '',
      durationMs: e.durationMs || null,
    }));

    return {
      ok: true,
      file: this.source.file ? { name: this.source.file.name, sizeBytes: this.source.file.size } : null,
      video: {
        durationSec: Number(dur.toFixed(2)),
        width: this.source.video.videoWidth,
        height: this.source.video.videoHeight,
      },
      config: { stepMs, calibSec, positiveFrom: posFrom },
      calibration: calMeta,
      annotation: annoSnap,
      samples: list,
      events,
      metrics,
      latency,
      sweep,
      labelStats,
      quality: {
        faceLostPoints: lostCnt,
        faceLostRatio: list.length ? lostCnt / list.length : 0,
        usable: list.length > 0 && lostCnt / list.length < 0.35,
      },
      summary: makeEvalSummary(list, stepMs),
    };
  }
}

function makeEvalSummary(samples, stepMs) {
  const acc = { awake: 0, mild: 0, moderate: 0, severe: 0 };
  let peak = 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (s.score > peak) peak = s.score;
    sum += s.score;
    acc[s.level] = (acc[s.level] || 0) + stepMs / 1000;
  }
  return {
    finalLevel: samples.length ? samples[samples.length - 1].level : 'awake',
    peakScore: peak,
    avgScore: samples.length ? sum / samples.length : 0,
    levelSecs: acc,
  };
}
