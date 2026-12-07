import { CONFIG } from '../config.js';
import { TimeWindow, EventWindow, TimeWeightedWindow } from '../util/ring-buffer.js';
import { clamp } from '../util/math.js';

// 按帧进来的 EAR/MAR/头部姿态在这里汇成 PERCLOS、眨眼、哈欠、点头和走神
export class IndicatorEngine {
  constructor() {
    const win = CONFIG.window;
    const perclosMs = win.perclosSec * 1000;
    const waveMs = win.waveSec * 1000;
    const rateMs = win.rateSec * 1000;
    this.perclosWin = new TimeWeightedWindow(perclosMs, win.maxSampleGapMs);
    this.closureWin = new TimeWindow(perclosMs, 40);
    this.earWin = new TimeWindow(waveMs, 40);
    this.marWin = new TimeWindow(waveMs, 40);
    this.scoreWin = new TimeWindow(waveMs, 40);

    this.blinkWin = new EventWindow(rateMs);
    this.yawnWin = new EventWindow(rateMs);
    this.nodWin = new EventWindow(rateMs);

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
    // 初值设成极小负数，保证会话刚开场就能触发，不被不应期挡掉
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

  // 设置页改完窗口时长后，把各环形缓冲一起同步
  syncWindows() {
    const win = CONFIG.window;
    const perclosMs = win.perclosSec * 1000;
    const waveMs = win.waveSec * 1000;
    const rateMs = win.rateSec * 1000;
    this.perclosWin.setWindow(perclosMs);
    this.perclosWin.maxGapMs = win.maxSampleGapMs;
    this.closureWin.setWindow(perclosMs, 40);
    this.earWin.setWindow(waveMs, 40);
    this.marWin.setWindow(waveMs, 40);
    this.scoreWin.setWindow(waveMs, 40);
    this.blinkWin.setWindow(rateMs);
    this.yawnWin.setWindow(rateMs);
    this.nodWin.setWindow(rateMs);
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

  // 拿走并清掉本帧新产生的事件，免得时间轴重复画
  drainNewEvents() {
    const out = this._pending ? this._pending : [];
    this._pending = [];
    return out;
  }

  /**
   * 推进一帧特征，驱动闭眼/眨眼/哈欠/点头状态机
   * 返回给融合层和仪表盘用的当前指标快照
   */
  update(feat, calib, quality = null) {
    const now = feat.ts;
    if (this.startTs === null) this.startTs = now;
    let dt = 0;
    if (this.lastTs !== null) {
      // 单帧步长封顶 500ms，避免切后台或卡顿回来把整段空白记成观测时长
      dt = Math.max(0, Math.min(500, now - this.lastTs));
    }
    this.lastTs = now;
    this.frames++;

    const eventCfg = CONFIG.event;

    if (!feat.ok) {
      this.faceLostAccumMs += dt;
      if (this.faceLostSince === null) this.faceLostSince = now;
      if (!this._faceLostReported && now - this.faceLostSince >= eventCfg.faceLostReportMs) {
        this._faceLostReported = true;
        this._push('face_lost', now, { level: 'info', message: '未检测到人脸' });
      }
      // 丢脸时中断正在进行的闭眼段并打断时间加权，防止离座期间被算成长闭眼
      if (this.eyeState === 'closed') this._closeEyeEpisode(now, true);
      this.perclosWin.interrupt();
      return this._snapshot(now, feat, calib, false, false);
    }

    if (this.faceLostSince !== null) {
      if (this._faceLostReported) {
        this._push('face_found', now, {
          level: 'info',
          message: '人脸重新捕获',
          durationMs: now - this.faceLostSince,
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

    const gateOn = CONFIG.quality.enabled && CONFIG.quality.gateFatigueJudgement;
    const qualityOk = !gateOn || this.quality.valid;
    if (!qualityOk) {
      this.qualityBadAccumMs += dt;
      if (this.qualityBadSince === null) {
        this.qualityBadSince = now;
        const hasReason = this.quality.reasons && this.quality.reasons.length;
        const reason = hasReason ? this.quality.reasons[0] : '数据质量不足';
        this._push('quality_low', now, { level: 'warn', message: reason });
      }
      if (this.eyeState === 'closed') this._closeEyeEpisode(now, true);
      this.perclosWin.interrupt();
      return this._snapshot(now, feat, calib, true, false);
    }
    if (this.qualityBadSince !== null) {
      this._push('quality_ok', now, { level: 'info', message: '数据质量恢复' });
      this.qualityBadSince = null;
    }

    // 只有检测到脸且画质过关时才推进有效观测时间
    this.observeAccumMs += dt;

    // 俯仰角一大几何 EAR 容易被压扁，得靠语义通道否决，免得一直误报长闭眼
    const closureDeg = this._closureDegree(feat, calib);
    const semVeto = Number.isFinite(feat.blinkScore) && this._semClosure(feat, calib) < CONFIG.quality.semanticOpenVeto;
    const isClosed = closureDeg >= eventCfg.eyeCloseOn && !semVeto;

    const earVal = Number.isFinite(feat.ear) ? feat.ear : 0;
    const marVal = Number.isFinite(feat.mar) ? feat.mar : 0;
    this.closureWin.push(now, closureDeg);
    this.perclosWin.push(now, isClosed);
    this.earWin.push(now, earVal);
    this.marWin.push(now, marVal);

    // 滞回判闭眼：上沿 eyeCloseOn 触发，回落到 eyeCloseOff 才算睁开，防边界抖动
    if (this.eyeState === 'open') {
      if (isClosed) {
        this.eyeState = 'closed';
        this.eyeStateSince = now;
      }
    } else if (this.eyeState === 'closed' && (closureDeg <= eventCfg.eyeCloseOff || semVeto)) {
      this._closeEyeEpisode(now, false);
    }
    this.currentClosureMs = this.eyeState === 'closed' ? now - this.eyeStateSince : 0;

    if (this.eyeState === 'closed' && this.currentClosureMs >= eventCfg.criticalClosureMs) {
      // 持续闭眼期间每 3 秒最多补一条事件，省得把时间轴刷爆
      const needReport = !this._criticalReported || now - this._criticalReported > 3000;
      if (needReport) {
        this._criticalReported = now;
        this._push('critical_closure', now, {
          level: 'danger',
          durationMs: this.currentClosureMs,
          message: `持续闭眼 ${(this.currentClosureMs / 1000).toFixed(1)}s`,
        });
      }
    }

    this._updateYawn(feat, calib, now);
    this._updateNod(feat, now);
    this._updateHeadDeviation(feat, calib, now, dt);

    return this._snapshot(now, feat, calib, true);
  }

  // 俯仰角速度突然拉高算点头，加不应期防止一次动作记多次
  _updateNod(feat, ts) {
    if (!Number.isFinite(feat.pitchVel)) return;
    const eventCfg = CONFIG.event;
    const speed = Math.abs(feat.pitchVel);
    if (speed < eventCfg.nodPitchVelDegPerSec || ts - this.lastNodTs < eventCfg.nodRefractoryMs) return;
    this.lastNodTs = ts;
    this.nodWin.push(ts, speed);
    this._push('nod', ts, {
      level: 'warn',
      pitchVel: feat.pitchVel,
      message: `点头动作 ${speed.toFixed(0)}°/s`,
    });
  }

  // 哈欠要 MAR 和下巴张开度一起过线并维持够久，过滤掉说话
  _updateYawn(feat, calib, ts) {
    const eventCfg = CONFIG.event;
    const marOk = Number.isFinite(feat.mar) && feat.mar >= calib.marOpenThresh;
    // 没拿到 blendshape 时 jawOpen 是 NaN，退回单靠 MAR 判定
    const jawOk = !Number.isFinite(feat.jawOpen) || feat.jawOpen > 0.45;
    const isOpen = marOk && jawOk;

    if (isOpen && !this.mouthOpen) {
      this.mouthOpen = true;
      this.mouthOpenSince = ts;
      this.yawnActive = false;
    } else if (!isOpen && this.mouthOpen) {
      const span = ts - this.mouthOpenSince;
      this.mouthOpen = false;
      if (this.yawnActive) {
        this._push('yawn_end', ts, { level: 'info', durationMs: span });
      }
      this.yawnActive = false;
    } else if (isOpen && this.mouthOpen && !this.yawnActive) {
      const span = ts - this.mouthOpenSince;
      if (span >= eventCfg.yawnMinMs && ts - this.lastYawnTs >= eventCfg.yawnRefractoryMs) {
        this.yawnActive = true;
        this.lastYawnTs = ts;
        this.yawnWin.push(ts, span);
        this._push('yawn', ts, {
          level: 'warn',
          durationMs: span,
          mar: feat.mar,
          message: '检测到哈欠',
        });
      }
    }
    this.mouthOpenMs = isOpen ? ts - this.mouthOpenSince : 0;
  }

  // 俯仰/偏航离标定零点太远算偏离，累计占比，连续超限记一次走神
  _updateHeadDeviation(feat, calib, ts, dt) {
    const eventCfg = CONFIG.event;
    const curPitch = Number.isFinite(feat.pitch) ? feat.pitch : calib.pitch0;
    const curYaw = Number.isFinite(feat.yaw) ? feat.yaw : calib.yaw0;
    const deltaPitch = Math.abs(curPitch - calib.pitch0);
    const deltaYaw = Math.abs(curYaw - calib.yaw0);
    const offAxis = deltaPitch > eventCfg.headDeviationDeg || deltaYaw > eventCfg.headDeviationDeg;

    if (offAxis) this.deviationAccumMs += dt;

    if (offAxis && !this.headDeviating) {
      this.headDeviating = true;
      this.headDeviateSince = ts;
      this._distractionReported = false;
    } else if (!offAxis && this.headDeviating) {
      this.headDeviating = false;
    } else if (offAxis && this.headDeviating && !this._distractionReported) {
      const held = ts - this.headDeviateSince;
      if (held >= eventCfg.distractionMinMs) {
        this._distractionReported = true;
        this._push('distraction', ts, {
          level: 'warn',
          pitch: deltaPitch,
          yaw: deltaYaw,
          message: `头部偏离正前方 ${(held / 1000).toFixed(1)}s`,
        });
      }
    }
    this.headDeviateMs = this.headDeviating ? ts - this.headDeviateSince : 0;
  }

  // 早先 max(geo, sem) 仰头误报太高，现在 0.6/0.4 混完再叠 semanticOpenVeto
  _closureDegree(feat, calib) {
    const base = calib.earBaseline;
    const closeThresh = calib.earCloseThresh;
    let geo = NaN;
    if (Number.isFinite(feat.ear) && base > closeThresh) {
      geo = Math.min(1, clamp((base - feat.ear) / (base - closeThresh), 0, 1.25));
    }
    const sem = this._semClosure(feat, calib);
    const geoOk = Number.isFinite(geo);
    const semOk = Number.isFinite(sem);
    if (!geoOk && !semOk) return 0;
    if (!geoOk) return sem;
    if (!semOk) return geo;
    return clamp(0.6 * geo + 0.4 * sem, 0, 1);
  }

  _semClosure(feat, calib) {
    if (!Number.isFinite(feat.blinkScore)) return NaN;
    const blinkBase = calib.blinkScoreBaseline || 0.05;
    // MediaPipe 闭眼系数很难拉满到 1.0，上限压到 0.92 再归一
    return clamp((feat.blinkScore - blinkBase) / (0.92 - blinkBase), 0, 1);
  }

  // 收口一段闭眼：aborted=true 表示丢脸或低质打断，只复位不计入眨眼/微睡眠
  _closeEyeEpisode(ts, aborted) {
    const span = ts - this.eyeStateSince;
    this.eyeState = 'open';
    this.currentClosureMs = 0;
    this._criticalReported = 0;
    if (aborted) return;

    const eventCfg = CONFIG.event;
    this.closureHistory.push({ ts, dur: span });
    const minTs = ts - CONFIG.window.perclosSec * 1000;
    while (this.closureHistory.length && this.closureHistory[0].ts < minTs) {
      this.closureHistory.shift();
    }

    if (span >= eventCfg.blinkMinMs && span <= eventCfg.blinkMaxMs) {
      this.blinkWin.push(ts, span);
      this.lastBlinkDurations.push(span);
      if (this.lastBlinkDurations.length > 60) this.lastBlinkDurations.shift();
      this._push('blink', ts, { level: 'info', durationMs: span });
    } else if (span > eventCfg.microsleepMs) {
      // 长闭眼别放进 blinkWin，会拖歪平均眨眼时长和频次
      this._push('microsleep', ts, {
        level: span >= eventCfg.criticalClosureMs ? 'danger' : 'warn',
        durationMs: span,
        message: `长时闭眼 ${(span / 1000).toFixed(2)}s`,
      });
    }
  }

  _snapshot(ts, feat, calib, facePresent, dataValid = true) {
    const obsMs = this.observeAccumMs;
    const win = CONFIG.window;

    // 刚启动那几秒点太少，PERCLOS 凑够观测时长和最少样本数再算有效
    const perclosObsMs = this.perclosWin.observedMs(ts);
    const perclosSamples = this.perclosWin.sampleCount;
    const perclosReady = perclosObsMs >= win.perclosMinObservationSec * 1000 && perclosSamples >= win.perclosMinSamples;
    const perclosVal = this.perclosWin.ratio(ts);

    // 跨过滑窗左边界的历史闭眼段只截留在窗内的那一截
    const edgeTs = ts - win.perclosSec * 1000;
    let peakMs = 0;
    for (const seg of this.closureHistory) {
      const overlap = Math.max(0, seg.ts - Math.max(seg.ts - seg.dur, edgeTs));
      if (overlap > peakMs) peakMs = overlap;
    }
    if (this.currentClosureMs > peakMs) peakMs = this.currentClosureMs;

    const totalTrackedMs = this.faceLostAccumMs + obsMs;
    const latestClosure = this.closureWin.latest();

    return {
      ts,
      facePresent,
      dataValid,
      quality: this.quality,
      lighting: this.lighting,
      qualityBadMs: this.qualityBadSince === null ? 0 : ts - this.qualityBadSince,
      observedMs: obsMs,
      sessionMs: this.startTs === null ? 0 : ts - this.startTs,
      faceLostMs: this.faceLostSince === null ? 0 : Math.max(0, ts - this.faceLostSince),

      closure: latestClosure ? latestClosure.v : 0,
      eyeState: this.eyeState,
      currentClosureMs: this.currentClosureMs,

      perclos: perclosVal,
      perclosReady,
      perclosObservedMs: perclosObsMs,
      perclosSamples,
      maxClosureMs: peakMs,
      // 频次分母用有效观测时长 obsMs，别把丢脸和低质时段摊进来拉低频率
      blinkRate: this.blinkWin.ratePerMinute(ts, obsMs),
      avgBlinkMs: this.blinkWin.meanPayload(ts),
      yawnRate: this.yawnWin.ratePerMinute(ts, obsMs),
      nodRate: this.nodWin.ratePerMinute(ts, obsMs),
      headDevRatio: obsMs > 0 ? clamp(this.deviationAccumMs / obsMs, 0, 1) : 0,
      faceLostRatio: totalTrackedMs > 0 ? clamp(this.faceLostAccumMs / totalTrackedMs, 0, 1) : 0,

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
    const acc = {
      blink: 0,
      microsleep: 0,
      yawn: 0,
      nod: 0,
      distraction: 0,
      criticalClosure: 0,
      faceLost: 0,
      qualityLow: 0,
    };
    for (let i = 0; i < this.events.length; i++) {
      const key = eventBucket[this.events[i].type];
      if (key) acc[key]++;
    }
    return acc;
  }

  _emit(type, ts, detail = {}) {
    const item = { type, ts, wallClock: Date.now(), ...detail };
    this.events.push(item);
    if (this.events.length > CONFIG.record.maxEvents) this.events.shift();
    return item;
  }

  _push(type, ts, detail) {
    const item = this._emit(type, ts, detail);
    if (!this._pending) this._pending = [];
    this._pending.push(item);
    return item;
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
