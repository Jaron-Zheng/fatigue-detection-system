// 视频离线评测：固定步长 seek 抽帧，跑同一套实时链路再对比标注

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

  /**
   * 按固定步长跑完标定与全片推理
   * 传了人工标注时顺带算出混淆矩阵和响应延迟
   */
  async run(opts = undefined) {
    const opt = opts || {};
    const evalCfg = CONFIG.evaluation;
    const stepMs = opt.stepMs || evalCfg.stepMs;
    const calibSec = opt.calibSec === undefined ? evalCfg.calibSec : opt.calibSec;
    const annotation = opt.annotation || null;
    const positiveFrom = opt.positiveFrom || 'mild';
    const onProgress = opt.onProgress;
    const annoData = annotation ? annotation.toJSON() : [];

    const durationSec = this.source.duration;
    if (!(durationSec > 0)) return { error: '无法获取视频时长，请确认文件完整' };

    // 步长大于断档上限会让每帧都算间断，PERCLOS 攒不出来
    if (stepMs > CONFIG.window.maxSampleGapMs) {
      return {
        error:
          `采样步长 ${stepMs}ms 超过了观测间断阈值 ${CONFIG.window.maxSampleGapMs}ms，` +
          `每一帧都会被判为间断而无法累积 PERCLOS。请把步长调小。`,
      };
    }

    this.cancelled = false;
    const extractor = new FeatureExtractor();
    const calibrator = new Calibrator();
    const indicatorEngine = new IndicatorEngine();
    const fusionEngine = new FusionEngine();
    const aspect = this.source.aspect;

    // VIDEO 模式要求 ts 严格递增，先预留起点；标定段和评测段之间再空出 1s 缓冲
    const tsBase = this.engine.reserveTimestampBase(2000);
    const calSpan = Math.ceil(Math.min(calibSec, durationSec) * 1000) + stepMs;
    const runBase = tsBase + calSpan + 1000;

    let calib;
    let calibMeta = { used: false };
    if (calibSec > 0) {
      // Calibrator 直接读全局 durationSec，临时覆写后务必在 finally 里还原
      const prevDur = CONFIG.calibration.durationSec;
      try {
        CONFIG.calibration.durationSec = calibSec;
        calibrator.start(0);
        const calEnd = Math.min(calibSec, durationSec);
        const calTotal = Math.max(1, Math.ceil((calEnd * 1000) / stepMs));
        let calIdx = 0;
        if (onProgress) onProgress(0, calTotal, 0, 'calib');
        for (let t = 0; t < calEnd; t += stepMs / 1000) {
          if (this.cancelled) return { cancelled: true };
          await this.source.seekTo(t);
          const ms = t * 1000;
          const det = this.engine.detect(this.source.video, Math.round(tsBase + ms), true);
          const feat = det ? extractor.extract(det, ms, aspect) : { ok: false, ts: ms };
          calIdx++;
          if (onProgress && (calIdx % 8 === 0 || calIdx === calTotal)) onProgress(calIdx, calTotal, t, 'calib');
          if (calibrator.feed(feat, ms)) break;
        }
        // 视频总长比 calibSec 还短时 feed 不会自动收尾，这里主动触发一次 _finish
        if (calibrator.state !== CalibState.DONE) calibrator._finish();
      } finally {
        CONFIG.calibration.durationSec = prevDur;
      }

      calib = calibrator.result;
      calibMeta = {
        used: true,
        ok: !!(calib && calib.ok),
        reason: calib && calib.reason,
        earBaseline: calib && calib.earBaseline,
        earCloseThresh: calib && calib.earCloseThresh,
        quality: calib && calib.qualityLabel,
        sampleCount: calib && calib.sampleCount,
        durationSec: calibSec,
      };
    }

    if (!calib || !calib.ok) {
      calib = calibrator.useFallback();
      calibMeta.fallback = true;
    }

    // 评测阶段重新从 t=0 扫全片，先清掉标定留下的中值滤波缓存
    extractor.reset();
    const rows = [];
    const allSteps = Math.max(1, Math.floor((durationSec * 1000) / stepMs));
    let stepIdx = 0;
    let lostCount = 0;

    for (let ms = 0; ms < durationSec * 1000; ms += stepMs) {
      if (this.cancelled) return { cancelled: true };
      const tSec = ms / 1000;
      await this.source.seekTo(tSec);

      const det = this.engine.detect(this.source.video, Math.round(runBase + ms), true);
      const feat = det ? extractor.extract(det, ms, aspect) : { ok: false, ts: ms };
      if (!feat.ok) lostCount++;

      let quality = null;
      if (feat.ok && feat.landmarks) {
        // 离线抽帧跳过 canvas 亮度回读，省去每帧一次 GPU 像素拷贝
        quality = {
          face: evaluateFaceQuality(feat.landmarks, aspect, feat, calib),
          lighting: { valid: true, label: '光照未评估' },
        };
      }

      const indicators = indicatorEngine.update(feat, calib, quality);
      const fusion = fusionEngine.evaluate(indicators);
      indicatorEngine.pushScore(ms, fusion.score);

      rows.push({
        tSec: Number(tSec.toFixed(3)),
        tMs: Math.round(ms),
        score: Number(fusion.score.toFixed(2)),
        raw: Number(fusion.raw.toFixed(2)),
        level: fusion.level,
        unreliable: fusion.unreliable,
        perclos: Number(indicators.perclos.toFixed(4)),
        perclosReady: indicators.perclosReady,
        maxClosureMs: Math.round(indicators.maxClosureMs),
        currentClosureMs: Math.round(indicators.currentClosureMs),
        blinkRate: Number(indicators.blinkRate.toFixed(2)),
        avgBlinkMs: Number.isFinite(indicators.avgBlinkMs) ? Math.round(indicators.avgBlinkMs) : null,
        yawnRate: Number(indicators.yawnRate.toFixed(3)),
        nodRate: Number(indicators.nodRate.toFixed(3)),
        headDevRatio: Number(indicators.headDevRatio.toFixed(3)),
        ear: feat.ok && Number.isFinite(feat.ear) ? Number(feat.ear.toFixed(4)) : null,
        mar: feat.ok && Number.isFinite(feat.mar) ? Number(feat.mar.toFixed(4)) : null,
        pitch: feat.ok && Number.isFinite(feat.pitch) ? Number(feat.pitch.toFixed(2)) : null,
        yaw: feat.ok && Number.isFinite(feat.yaw) ? Number(feat.yaw.toFixed(2)) : null,
        facePresent: feat.ok ? 1 : 0,
        dataValid: indicators.dataValid === false ? 0 : 1,
      });

      stepIdx++;
      if (onProgress && (stepIdx % 8 === 0 || stepIdx === allSteps)) onProgress(stepIdx, allSteps, tSec, 'eval');
      // 每隔几帧让出事件循环，免得 UI 进度条不动
      if (stepIdx % 4 === 0) await new Promise((r) => setTimeout(r, 0));
    }

    let metrics = null;
    let latency = null;
    let sweep = null;
    let labelStats = null;

    if (annotation && annotation.intervals.length) {
      const pairs = [];
      const series = [];
      const counts = { normal: 0, fatigue: 0, ignore: 0, unlabeled: 0 };

      for (const row of rows) {
        const truth = annotation.labelAt(row.tSec) || 'unlabeled';
        row.truth = truth;
        pairs.push({ truth, pred: row.level, weightMs: stepMs });
        series.push({ tSec: row.tSec, truth, pred: row.level });
        counts[truth] = (counts[truth] || 0) + 1;
      }

      metrics = computeMetrics(pairs, positiveFrom);
      latency = computeLatency(series, positiveFrom);
      sweep = sweepPositiveThreshold(pairs);

      const secMap = {};
      for (const k of Object.keys(counts)) {
        secMap[k] = (counts[k] * stepMs) / 1000;
      }
      labelStats = { counts, secs: secMap, coverageSec: annotation.coverage };
    }

    const events = [];
    for (const ev of indicatorEngine.events) {
      events.push({
        type: ev.type,
        tSec: Number((ev.ts / 1000).toFixed(2)),
        level: ev.level || 'info',
        message: ev.message || '',
        durationMs: ev.durationMs || null,
      });
    }

    const lostRatio = rows.length ? lostCount / rows.length : 0;
    return {
      ok: true,
      file: this.source.file ? { name: this.source.file.name, sizeBytes: this.source.file.size } : null,
      video: {
        durationSec: Number(durationSec.toFixed(2)),
        width: this.source.video.videoWidth,
        height: this.source.video.videoHeight,
      },
      config: { stepMs, calibSec, positiveFrom },
      calibration: calibMeta,
      annotation: annoData,
      samples: rows,
      events,
      metrics,
      latency,
      sweep,
      labelStats,
      // 丢脸超过 35% 认为画面不可靠，UI 会弹红框提醒不适合算准确率
      quality: {
        faceLostPoints: lostCount,
        faceLostRatio: lostRatio,
        usable: rows.length > 0 && lostRatio < 0.35,
      },
      summary: makeEvalSummary(rows, stepMs),
    };
  }
}

function makeEvalSummary(samples, stepMs) {
  const secsByLevel = { awake: 0, mild: 0, moderate: 0, severe: 0 };
  let peak = 0;
  let sum = 0;
  const stepSec = stepMs / 1000;
  for (const item of samples) {
    if (item.score > peak) peak = item.score;
    sum += item.score;
    secsByLevel[item.level] = (secsByLevel[item.level] || 0) + stepSec;
  }
  return {
    finalLevel: samples.length ? samples[samples.length - 1].level : 'awake',
    peakScore: peak,
    avgScore: samples.length ? sum / samples.length : 0,
    levelSecs: secsByLevel,
  };
}
