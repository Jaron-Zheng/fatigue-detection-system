import { CONFIG } from '../config.js';
import { TimeWindow, EventWindow, TimeWeightedWindow } from '../util/ring-buffer.js';
import { clamp } from '../util/math.js';

// 时序指标层：把逐帧 EAR/MAR/姿态统计成 PERCLOS、眨眼、哈欠、点头和走神
export class IndicatorEngine {
  constructor() {
    const w = CONFIG.window;
    this.perclosWin = new TimeWeightedWindow(w.perclosSec * 1000, w.maxSampleGapMs);
    this.closureWin = new TimeWindow(w.perclosSec * 1000, 40);
    this.earWin = new TimeWindow(w.waveSec * 1000, 40);
    this.marWin = new TimeWindow(w.waveSec * 1000, 40);
    this.scoreWin = new TimeWindow(w.waveSec * 1000, 40);

    this.blinkWin = new EventWindow(w.rateSec * 1000);
    this.yawnWin = new EventWindow(w.rateSec * 1000);
    this.nodWin = new EventWindow(w.rateSec * 1000);

    this.reset();
  }

  reset() {
    this.perclosWin.clear();
    this.closureWin.clear();
    this.earWin.clear();
    this.marWin.clear();
    this.scoreWin.clear();
    this.blinkWin.clear();
    this.yawnWin.clear();
    this.nodWin.clear();

    this.eyeState = 'open';
    this.eyeStateSince = 0;
    this.currentClosureMs = 0;
    this.maxClosureMsInWindow = 0;
    this.closureHistory = [];
    this.lastBlinkDurations = [];

    this.mouthOpen = false;
    this.mouthOpenSince = 0;
    this.lastYawnTs = -1e9;
    this.yawnActive = false;

    this.lastNodTs = -1e9;

    this.headDeviating = false;
    this.headDeviateSince = 0;
    this.deviationAccumMs = 0;
    this.observeAccumMs = 0;
    this._distractionReported = false;

    this.faceLostSince = null;
    this.faceLostAccumMs = 0;
    this._faceLostReported = false;

    this.quality = { valid: true, reasons: [], label: '良好' };
    this.lighting = { valid: true, label: '光照良好' };
    this.qualityBadSince = null;
    this.qualityBadAccumMs = 0;

    this.startTs = null;
    this.lastTs = null;
    this.frames = 0;
    this.facePresentFrames = 0;

    this.events = [];
    this._pending = [];
    this._criticalReported = 0;
  }

  syncWindows() {
    const w = CONFIG.window;
    this.perclosWin.setWindow(w.perclosSec * 1000);
    this.perclosWin.maxGapMs = w.maxSampleGapMs;
    this.closureWin.setWindow(w.perclosSec * 1000, 40);
    this.earWin.setWindow(w.waveSec * 1000, 40);
    this.marWin.setWindow(w.waveSec * 1000, 40);
    this.scoreWin.setWindow(w.waveSec * 1000, 40);
    this.blinkWin.setWindow(w.rateSec * 1000);
    this.yawnWin.setWindow(w.rateSec * 1000);
    this.nodWin.setWindow(w.rateSec * 1000);
  }

  pushScore(ts, score) {
    this.scoreWin.push(ts, score);
  }

  waveforms() {
    return {
      ear: this.earWin.toArray(),
      mar: this.marWin.toArray(),
      score: this.scoreWin.toArray(),
    };
  }

  drainNewEvents() {
    const list = this._pending || [];
    this._pending = [];
    return list;
  }

  update(feat, calib, quality = null) {
    const ts = feat.ts;
    if (this.startTs === null) this.startTs = ts;
    const dt = this.lastTs !== null ? Math.max(0, Math.min(500, ts - this.lastTs)) : 0;
    this.lastTs = ts;
    this.frames++;

    const ev = CONFIG.event;

    if (!feat.ok) {
      this.faceLostAccumMs += dt;
      if (this.faceLostSince === null) this.faceLostSince = ts;
      if (!this._faceLostReported && ts - this.faceLostSince >= ev.faceLostReportMs) {
        this._faceLostReported = true;
        this._push('face_lost', ts, { level: 'info', message: '未检测到人脸' });
      }
      if (this.eyeState === 'closed') this._closeEyeEpisode(ts, true);
      this.perclosWin.interrupt();
      return this._snapshot(ts, feat, calib, false, false);
    }

    if (this.faceLostSince !== null) {
      if (this._faceLostReported) {
        this._push('face_found', ts, {
          level: 'info',
          message: '人脸重新捕获',
          durationMs: ts - this.faceLostSince,
        });
        this._faceLostReported = false;
      }
      this.faceLostSince = null;
    }
    this.facePresentFrames++;

    if (quality) {
      this.quality = quality.face || this.quality;
      this.lighting = quality.lighting || this.lighting;
    }

    const qOk = !CONFIG.quality.enabled || !CONFIG.quality.gateFatigueJudgement || this.quality.valid;
    if (!qOk) {
      this.qualityBadAccumMs += dt;
      if (this.qualityBadSince === null) {
        this.qualityBadSince = ts;
        const msg = this.quality.reasons && this.quality.reasons.length ? this.quality.reasons[0] : '数据质量不足';
        this._push('quality_low', ts, { level: 'warn', message: msg });
      }
      if (this.eyeState === 'closed') this._closeEyeEpisode(ts, true);
      this.perclosWin.interrupt();
      return this._snapshot(ts, feat, calib, true, false);
    }
    if (this.qualityBadSince !== null) {
      this._push('quality_ok', ts, { level: 'info', message: '数据质量恢复' });
      this.qualityBadSince = null;
    }

    // 只有脸在且画质合格才走有效观测时钟
    this.observeAccumMs += dt;

    // 抬头/低头会让几何 EAR 被投影压扁，必须靠语义通道否决，不然会一路误报长闭眼
    const c = this._closureDegree(feat, calib);
    const veto = Number.isFinite(feat.blinkScore) && this._semClosure(feat, calib) < CONFIG.quality.semanticOpenVeto;
    const closed = c >= ev.eyeCloseOn && !veto;

    this.closureWin.push(ts, c);
    this.perclosWin.push(ts, closed);
    this.earWin.push(ts, Number.isFinite(feat.ear) ? feat.ear : 0);
    this.marWin.push(ts, Number.isFinite(feat.mar) ? feat.mar : 0);

    // 双阈值滞回判闭眼（eyeCloseOn 进、eyeCloseOff 出），防止边界来回抖动
    if (this.eyeState === 'open' && closed) {
      this.eyeState = 'closed';
      this.eyeStateSince = ts;
    } else if (this.eyeState === 'closed' && (c <= ev.eyeCloseOff || veto)) {
      this._closeEyeEpisode(ts, false);
    }
    this.currentClosureMs = this.eyeState === 'closed' ? ts - this.eyeStateSince : 0;

    if (this.eyeState === 'closed' && this.currentClosureMs >= ev.criticalClosureMs) {
      if (!this._criticalReported || ts - this._criticalReported > 3000) {
        this._criticalReported = ts;
        this._push('critical_closure', ts, {
          level: 'danger',
          durationMs: this.currentClosureMs,
          message: `持续闭眼 ${(this.currentClosureMs / 1000).toFixed(1)}s`,
        });
      }
    }

    this._updateYawn(feat, calib, ts);
    this._updateNod(feat, ts);
    this._updateHeadDeviation(feat, calib, ts, dt);

    return this._snapshot(ts, feat, calib, true);
  }

  // 点头：俯仰角速度尖峰超阈值，带不应期避免一次点头重复计数
  _updateNod(feat, ts) {
    if (!Number.isFinite(feat.pitchVel)) return;
    const ev = CONFIG.event;
    const spd = Math.abs(feat.pitchVel);
    if (spd >= ev.nodPitchVelDegPerSec && ts - this.lastNodTs >= ev.nodRefractoryMs) {
      this.lastNodTs = ts;
      this.nodWin.push(ts, spd);
      this._push('nod', ts, {
        level: 'warn',
        pitchVel: feat.pitchVel,
        message: `点头动作 ${spd.toFixed(0)}°/s`,
      });
    }
  }

  // 哈欠：MAR 和下巴张开系数同时达标，且持续够久（滤掉正常说话）
  _updateYawn(feat, calib, ts) {
    const ev = CONFIG.event;
    const marHit = Number.isFinite(feat.mar) && feat.mar >= calib.marOpenThresh;
    const jawHit = Number.isFinite(feat.jawOpen) ? feat.jawOpen > 0.45 : true;
    const open = marHit && jawHit;

    if (open && !this.mouthOpen) {
      this.mouthOpen = true;
      this.mouthOpenSince = ts;
      this.yawnActive = false;
    } else if (!open && this.mouthOpen) {
      const dur = ts - this.mouthOpenSince;
      this.mouthOpen = false;
      if (this.yawnActive) {
        this._push('yawn_end', ts, { level: 'info', durationMs: dur });
      }
      this.yawnActive = false;
    } else if (open && this.mouthOpen && !this.yawnActive) {
      const dur = ts - this.mouthOpenSince;
      if (dur >= ev.yawnMinMs && ts - this.lastYawnTs >= ev.yawnRefractoryMs) {
        this.yawnActive = true;
        this.lastYawnTs = ts;
        this.yawnWin.push(ts, dur);
        this._push('yawn', ts, {
          level: 'warn',
          durationMs: dur,
          mar: feat.mar,
          message: '检测到哈欠',
        });
      }
    }
    this.mouthOpenMs = open ? ts - this.mouthOpenSince : 0;
  }

  // 走神：俯仰或偏航偏离标定零点超阈值，累计占比并在持续超限时记事件
  _updateHeadDeviation(feat, calib, ts, dt) {
    const ev = CONFIG.event;
    const dp = Math.abs((Number.isFinite(feat.pitch) ? feat.pitch : calib.pitch0) - calib.pitch0);
    const dy = Math.abs((Number.isFinite(feat.yaw) ? feat.yaw : calib.yaw0) - calib.yaw0);
    const away = dp > ev.headDeviationDeg || dy > ev.headDeviationDeg;

    if (away) this.deviationAccumMs += dt;

    if (away && !this.headDeviating) {
      this.headDeviating = true;
      this.headDeviateSince = ts;
      this._distractionReported = false;
    } else if (!away && this.headDeviating) {
      this.headDeviating = false;
    } else if (away && this.headDeviating && !this._distractionReported) {
      if (ts - this.headDeviateSince >= ev.distractionMinMs) {
        this._distractionReported = true;
        this._push('distraction', ts, {
          level: 'warn',
          pitch: dp,
          yaw: dy,
          message: `头部偏离正前方 ${((ts - this.headDeviateSince) / 1000).toFixed(1)}s`,
        });
      }
    }
    this.headDeviateMs = this.headDeviating ? ts - this.headDeviateSince : 0;
  }

  // 之前用 max(geo, sem) 仰头误报太狠，改成 0.6/0.4 加权后再叠 semanticOpenVeto
  _closureDegree(feat, calib) {
    const hi = calib.earBaseline;
    const lo = calib.earCloseThresh;
    let g = NaN;
    if (Number.isFinite(feat.ear) && hi > lo) {
      g = Math.min(1, clamp((hi - feat.ear) / (hi - lo), 0, 1.25));
    }
    const s = this._semClosure(feat, calib);
    if (!Number.isFinite(g) && !Number.isFinite(s)) return 0;
    if (!Number.isFinite(g)) return s;
    if (!Number.isFinite(s)) return g;
    return clamp(0.6 * g + 0.4 * s, 0, 1);
  }

  _semClosure(feat, calib) {
    if (!Number.isFinite(feat.blinkScore)) return NaN;
    const base = calib.blinkScoreBaseline || 0.05;
    return clamp((feat.blinkScore - base) / (0.92 - base), 0, 1);
  }

  _closeEyeEpisode(ts, aborted) {
    const dur = ts - this.eyeStateSince;
    this.eyeState = 'open';
    this.currentClosureMs = 0;
    this._criticalReported = 0;
    if (aborted) return;

    const ev = CONFIG.event;
    this.closureHistory.push({ ts, dur });
    const cutoff = ts - CONFIG.window.perclosSec * 1000;
    while (this.closureHistory.length && this.closureHistory[0].ts < cutoff) {
      this.closureHistory.shift();
    }

    if (dur >= ev.blinkMinMs && dur <= ev.blinkMaxMs) {
      this.blinkWin.push(ts, dur);
      this.lastBlinkDurations.push(dur);
      if (this.lastBlinkDurations.length > 60) this.lastBlinkDurations.shift();
      this._push('blink', ts, { level: 'info', durationMs: dur });
    } else if (dur > ev.microsleepMs) {
      // 超长闭眼不塞进 blinkWin，不然平均眨眼时长和频次会被拉歪
      this._push('microsleep', ts, {
        level: dur >= ev.criticalClosureMs ? 'danger' : 'warn',
        durationMs: dur,
        message: `长时闭眼 ${(dur / 1000).toFixed(2)}s`,
      });
    }
  }

  _snapshot(ts, feat, calib, facePresent, dataValid = true) {
    const obs = this.observeAccumMs;
    const w = CONFIG.window;

    // 刚开测前几秒样本太少，PERCLOS 满观察时长和最少点数后才参与打分
    const pObs = this.perclosWin.observedMs(ts);
    const pCnt = this.perclosWin.sampleCount;
    const perclosReady = pObs >= w.perclosMinObservationSec * 1000 && pCnt >= w.perclosMinSamples;
    const perclos = this.perclosWin.ratio(ts);

    const winStart = ts - w.perclosSec * 1000;
    let mx = 0;
    for (let i = 0; i < this.closureHistory.length; i++) {
      const ep = this.closureHistory[i];
      const len = Math.max(0, ep.ts - Math.max(ep.ts - ep.dur, winStart));
      if (len > mx) mx = len;
    }
    if (this.currentClosureMs > mx) mx = this.currentClosureMs;

    const lostDenom = this.faceLostAccumMs + obs;
    const latestClosure = this.closureWin.latest();

    return {
      ts,
      facePresent,
      dataValid,
      quality: this.quality,
      lighting: this.lighting,
      qualityBadMs: this.qualityBadSince === null ? 0 : ts - this.qualityBadSince,
      observedMs: obs,
      sessionMs: this.startTs === null ? 0 : ts - this.startTs,
      faceLostMs: this.faceLostSince === null ? 0 : Math.max(0, ts - this.faceLostSince),

      closure: latestClosure ? latestClosure.v : 0,
      eyeState: this.eyeState,
      currentClosureMs: this.currentClosureMs,

      perclos,
      perclosReady,
      perclosObservedMs: pObs,
      perclosSamples: pCnt,
      maxClosureMs: mx,
      blinkRate: this.blinkWin.ratePerMinute(ts, obs),
      avgBlinkMs: this.blinkWin.meanPayload(ts),
      yawnRate: this.yawnWin.ratePerMinute(ts, obs),
      nodRate: this.nodWin.ratePerMinute(ts, obs),
      headDevRatio: obs > 0 ? clamp(this.deviationAccumMs / obs, 0, 1) : 0,
      faceLostRatio: lostDenom > 0 ? clamp(this.faceLostAccumMs / lostDenom, 0, 1) : 0,

      mouthOpenMs: this.mouthOpenMs || 0,
      headDeviateMs: this.headDeviateMs || 0,

      counts: {
        blink: this.blinkWin.count(ts),
        yawn: this.yawnWin.count(ts),
        nod: this.nodWin.count(ts),
      },
      totals: this._totals(),
    };
  }

  _totals() {
    const res = {
      blink: 0,
      microsleep: 0,
      yawn: 0,
      nod: 0,
      distraction: 0,
      criticalClosure: 0,
      faceLost: 0,
      qualityLow: 0,
    };
    for (const e of this.events) {
      const k = eventBucket[e.type];
      if (k) res[k]++;
    }
    return res;
  }

  _emit(type, ts, detail = {}) {
    const rec = { type, ts, wallClock: Date.now(), ...detail };
    this.events.push(rec);
    if (this.events.length > CONFIG.record.maxEvents) this.events.shift();
    return rec;
  }

  _push(type, ts, detail) {
    const rec = this._emit(type, ts, detail);
    if (!this._pending) this._pending = [];
    this._pending.push(rec);
    return rec;
  }
}

const eventBucket = {
  blink: 'blink',
  microsleep: 'microsleep',
  yawn: 'yawn',
  nod: 'nod',
  distraction: 'distraction',
  critical_closure: 'criticalClosure',
  face_lost: 'faceLost',
  quality_low: 'qualityLow',
};
