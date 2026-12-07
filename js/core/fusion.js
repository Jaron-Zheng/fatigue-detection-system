import { CONFIG, PERCLOS_MU_LO, PERCLOS_MU_HI } from '../config.js';
import { membership, membershipTwoSided, clamp, Ema } from '../util/math.js';

export const INDICATOR_META = {
  perclos: { label: '闭眼时间占比', unit: '%', desc: 'PERCLOS：窗口内眼睛闭合的时间比例' },
  closureDur: { label: '最长闭眼', unit: '秒', desc: '窗口内单次最长闭眼时长' },
  blinkRate: { label: '眨眼频率', unit: '次/分', desc: '偏离正常区间的程度' },
  blinkDur: { label: '眨眼时长', unit: '毫秒', desc: '平均单次眨眼持续时间' },
  yawn: { label: '哈欠频率', unit: '次/分', desc: '单位时间哈欠次数' },
  nod: { label: '点头频率', unit: '次/分', desc: '俯仰角速度尖峰次数' },
  headDev: { label: '注意力分散', unit: '%', desc: '头部偏离前方的时间占比' },
};

export class FusionEngine {
  constructor() {
    this.reset();
  }

  reset() {
    this.ema = new Ema(CONFIG.fusion.emaAlpha, 0);
    this.trendEma = 0;
    this.prevRaw = 0;
    this.level = 'awake';
    this.levelSince = 0;
    this.pendingLevel = null;
    this.pendingSince = 0;
    this.lastDetail = null;
    this.peakScore = 0;
    this.scoreSum = 0;
    this.scoreCount = 0;
    this.levelDurations = { awake: 0, mild: 0, moderate: 0, severe: 0 };
    this.unreliableMs = 0;
    this.lastTs = null;
  }

  static scoreToLevel(score) {
    const list = CONFIG.fusion.levels;
    for (let i = list.length - 1; i >= 0; i--) {
      if (score >= list[i].min) return list[i].key;
    }
    return list[0].key;
  }

  static levelIndex(key) {
    return CONFIG.fusion.levels.findIndex((lv) => lv.key === key);
  }

  static levelLabel(key) {
    const hit = CONFIG.fusion.levels.find((lv) => lv.key === key);
    return hit ? hit.label : key;
  }

  // 7 项指标归一化到 0~1 模糊隶属度；频次类等有效观测满 rateReadyMs 再计入
  static memberships(ind, calib) {
    const ratesOk = ind.observedMs > (CONFIG.fusion.rateReadyMs ?? 15000);
    return {
      perclos: ind.perclosReady === false ? 0 : membership(ind.perclos, PERCLOS_MU_LO, PERCLOS_MU_HI),
      closureDur: membership(ind.maxClosureMs, 300, 1500),
      blinkRate: ratesOk ? membershipTwoSided(ind.blinkRate, 12, 22, 4, 45) : 0, // 正常 12~22 次/分，过快过慢都算异常
      blinkDur: Number.isFinite(ind.avgBlinkMs) ? membership(ind.avgBlinkMs, 200, 450) : 0,
      yawn: ratesOk ? membership(ind.yawnRate, 0.4, 2.2) : 0,
      nod: ratesOk ? membership(ind.nodRate, 0.8, 5.0) : 0,
      headDev: membership(ind.headDevRatio, 0.1, 0.45),
    };
  }

  evaluate(ind, calib) {
    const cfg = CONFIG.fusion;
    this.ema.alpha = cfg.emaAlpha;

    const mu = FusionEngine.memberships(ind, calib);
    const wts = cfg.weights;

    // 加权融合：F = sum(w * mu) / sum(w) * 100
    let wSum = 0;
    let acc = 0;
    const contrib = {};
    const keys = Object.keys(wts);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const w = Number(wts[k]) || 0;
      const m = Number.isFinite(mu[k]) ? mu[k] : 0;
      wSum += w;
      acc += w * m;
      contrib[k] = { weight: w, membership: m, points: 0 };
    }

    const raw = wSum > 0 ? (acc / wSum) * 100 : 0;
    if (wSum > 0) {
      for (const k of keys) {
        contrib[k].points = ((contrib[k].weight * contrib[k].membership) / wSum) * 100;
      }
    }

    // EMA 低通平滑 + 趋势加速项，让快速犯困时分数跟得更紧
    let score = this.ema.push(raw);
    const tr = advanceTrend(this.trendEma, raw, this.prevRaw);
    this.trendEma = tr.trendEma;
    this.prevRaw = raw;
    score += tr.boost;

    // 闭眼时间顶到危险线直接拉重度，同时抬一下 ema 免得刚睁眼分数就断崖掉下去
    let ov = null;
    const critMs = CONFIG.event.criticalClosureMs;
    if (ind.currentClosureMs >= critMs) {
      score = Math.max(score, 92);
      ov = 'critical_closure';
      if (this.ema.value === null || this.ema.value < 68) this.ema.value = 68;
    } else if (ind.currentClosureMs >= critMs * 0.6) {
      score = Math.max(score, 68);
      ov = 'long_closure';
      if (this.ema.value === null || this.ema.value < 50) this.ema.value = 50;
    }

    const chk = assessUnreliable(ind);
    score = clamp(score, 0, 100);

    const wanted = FusionEngine.scoreToLevel(score);
    const lv = this._applyHysteresis(wanted, score, ind.ts, ov !== null);

    if (this.lastTs !== null) {
      const dt = clamp(ind.ts - this.lastTs, 0, 500);
      if (chk.unreliable) {
        this.unreliableMs += dt;
      } else {
        this.levelDurations[lv] = (this.levelDurations[lv] || 0) + dt;
      }
    }
    this.lastTs = ind.ts;

    if (!chk.unreliable) {
      if (score > this.peakScore) this.peakScore = score;
      this.scoreSum += score;
      this.scoreCount++;
    }

    const topFactors = [];
    for (const k of keys) {
      if (contrib[k].points > 0.5) {
        topFactors.push({
          key: k,
          label: INDICATOR_META[k] ? INDICATOR_META[k].label : k,
          points: contrib[k].points,
        });
      }
    }
    topFactors.sort((a, b) => b.points - a.points);
    if (topFactors.length > 3) topFactors.length = 3;

    const out = {
      raw,
      score,
      level: lv,
      levelLabel: FusionEngine.levelLabel(lv),
      levelIndex: FusionEngine.levelIndex(lv),
      memberships: mu,
      contributions: contrib,
      override: ov,
      unreliable: chk.unreliable,
      unreliableReason: chk.reason,
      perclosReady: ind.perclosReady !== false,
      avgScore: this.scoreCount ? this.scoreSum / this.scoreCount : 0,
      peakScore: this.peakScore,
      levelDurations: { ...this.levelDurations },
      unreliableMs: this.unreliableMs,
      scoreCount: this.scoreCount,
      topFactors,
    };
    this.lastDetail = out;
    return out;
  }

  // 降级一次最多退一档，要同时过 minHoldMs 和滞回；有 override 升级直接跳过驻留
  _applyHysteresis(target, score, ts, immediate) {
    const cfg = CONFIG.fusion;
    const curIdx = FusionEngine.levelIndex(this.level);
    let toIdx = FusionEngine.levelIndex(target);

    if (toIdx < 0) toIdx = 0;
    if (toIdx < curIdx - 1) toIdx = curIdx - 1;
    const nxt = (cfg.levels[toIdx] || cfg.levels[0]).key;

    if (nxt === this.level) {
      this.pendingLevel = null;
      return this.level;
    }

    if (toIdx < curIdx) {
      const hold = (cfg.minHoldMs && cfg.minHoldMs[this.level]) || 0;
      if (ts - this.levelSince < hold) {
        this.pendingLevel = null;
        return this.level;
      }
      if (score > cfg.levels[curIdx].min - cfg.hysteresis) {
        this.pendingLevel = null;
        return this.level;
      }
    }

    if (immediate && toIdx > curIdx) {
      this.level = nxt;
      this.levelSince = ts;
      this.pendingLevel = null;
      return this.level;
    }

    if (this.pendingLevel !== nxt) {
      this.pendingLevel = nxt;
      this.pendingSince = ts;
      return this.level;
    }
    if (ts - this.pendingSince >= cfg.levelDwellMs) {
      this.level = nxt;
      this.levelSince = ts;
      this.pendingLevel = null;
    }
    return this.level;
  }

  static explain(detail, ind) {
    if (detail.unreliable) {
      return `${detail.unreliableReason || '数据不可用'}，当前无法评估疲劳状态。`;
    }
    if (detail.override === 'critical_closure') {
      return `检测到持续闭眼 ${(ind.currentClosureMs / 1000).toFixed(1)} 秒，已触发最高级安全告警。`;
    }
    if (!detail.perclosReady) {
      const seen = (ind.perclosObservedMs || 0) / 1000;
      const need = CONFIG.window.perclosMinObservationSec;
      return `闭眼占比统计预热中（${seen.toFixed(0)} / ${need} 秒），预热完成前这一项不计分，其余指标已在监测。`;
    }
    if (!detail.topFactors.length) return '各项指标均在正常范围内，驾驶状态良好。';

    const parts = detail.topFactors.map((f) => {
      switch (f.key) {
        case 'perclos':
          return `眼睛闭合时间占比 ${(ind.perclos * 100).toFixed(1)}%`;
        case 'closureDur':
          return `最长闭眼 ${(ind.maxClosureMs / 1000).toFixed(2)} 秒`;
        case 'blinkRate':
          return `眨眼频率 ${ind.blinkRate.toFixed(1)} 次/分`;
        case 'blinkDur':
          return `平均眨眼时长 ${Number.isFinite(ind.avgBlinkMs) ? ind.avgBlinkMs.toFixed(0) : '--'} 毫秒`;
        case 'yawn':
          return `哈欠 ${ind.yawnRate.toFixed(1)} 次/分`;
        case 'nod':
          return `点头 ${ind.nodRate.toFixed(1)} 次/分`;
        case 'headDev':
          return `头部偏离前方 ${(ind.headDevRatio * 100).toFixed(0)}%`;
        default:
          return INDICATOR_META[f.key] ? INDICATOR_META[f.key].label : f.key;
      }
    });
    return `主要依据：${parts.join('、')}。`;
  }
}

// 在线融合和离线重算共用，别在外面另写一套
export function advanceTrend(lastTrend, raw, lastRaw) {
  const a = CONFIG.fusion.trendAlpha ?? 0.08;
  const next = lastTrend + a * (raw - lastRaw - lastTrend);
  const mul = CONFIG.fusion.trendMultiplier ?? 1.5;
  const hi = CONFIG.fusion.trendMaxBoost ?? 8;
  const lo = CONFIG.fusion.trendMinBoost ?? -2;
  return { trendEma: next, boost: clamp(next * mul, lo, hi) };
}

// 连续丢脸超限、累计丢脸过半，或画质持续不合格时判当前帧不可靠
/** @param {any} ind */
export function assessUnreliable(ind) {
  const gateMs = CONFIG.fusion.faceLostGateMs ?? 3000;
  const lost =
    ind.facePresent === false && ((ind.faceLostMs ?? 0) > gateMs || (ind.faceLostRatio ?? 0) > 0.5);
  const badQ =
    ind.dataValid === false &&
    ind.facePresent !== false &&
    (ind.qualityBadMs ?? 0) > CONFIG.quality.warnAfterMs;
  let reason = null;
  if (lost) {
    reason = '未检测到有效人脸';
  } else if (badQ) {
    reason = (ind.quality && ind.quality.reasons && ind.quality.reasons[0]) || '数据质量不足';
  }
  return { unreliable: lost || badQ, reason };
}
