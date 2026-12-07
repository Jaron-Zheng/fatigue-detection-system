// 七项特征模糊隶属度归一化、加权融合、趋势加速与滞回分级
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

// 各项特征的隶属度映射边界（PERCLOS 边界从 config.js 单源引入）
export const MEMBERSHIP_BOUNDS = {
  closureDur: { lo: 300, hi: 1500 },
  blinkRate: { okLo: 12, okHi: 22, min: 4, max: 45 },
  blinkDur: { lo: 200, hi: 450 },
  yawn: { lo: 0.4, hi: 2.2 },
  nod: { lo: 0.8, hi: 5.0 },
  headDev: { lo: 0.1, hi: 0.45 },
};

// 连续闭眼直抬分与 EMA 垫底值：emaFloor 故意低于 score，睁眼后平滑回落
export const CLOSURE_OVERRIDE = {
  criticalScore: 92,
  criticalEmaFloor: 68,
  longRatio: 0.6,
  longScore: 68,
  longEmaFloor: 50,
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

  // 从高到低撞阈值，映射成对应等级键
  static scoreToLevel(score) {
    const levels = CONFIG.fusion.levels;
    for (let idx = levels.length - 1; idx >= 0; idx--) {
      if (score >= levels[idx].min) return levels[idx].key;
    }
    return levels[0].key;
  }

  static levelIndex(key) {
    return CONFIG.fusion.levels.findIndex((lv) => lv.key === key);
  }

  static levelLabel(key) {
    const row = CONFIG.fusion.levels.find((lv) => lv.key === key);
    if (row) return row.label;
    return key;
  }

  // 7 项指标转 0~1 隶属度，频次项要等有效观测够 rateReadyMs 才放开
  static memberships(ind) {
    const rateReady = ind.observedMs > (CONFIG.fusion.rateReadyMs ?? 15000);
    const bounds = MEMBERSHIP_BOUNDS;
    return {
      perclos: ind.perclosReady === false ? 0 : membership(ind.perclos, PERCLOS_MU_LO, PERCLOS_MU_HI),
      closureDur: membership(ind.maxClosureMs, bounds.closureDur.lo, bounds.closureDur.hi),
      blinkRate: rateReady
        ? membershipTwoSided(
            ind.blinkRate,
            bounds.blinkRate.okLo,
            bounds.blinkRate.okHi,
            bounds.blinkRate.min,
            bounds.blinkRate.max
          )
        : 0, // 正常 12~22 次/分，偏高偏低都扣分
      blinkDur: Number.isFinite(ind.avgBlinkMs)
        ? membership(ind.avgBlinkMs, bounds.blinkDur.lo, bounds.blinkDur.hi)
        : 0,
      yawn: rateReady ? membership(ind.yawnRate, bounds.yawn.lo, bounds.yawn.hi) : 0,
      nod: rateReady ? membership(ind.nodRate, bounds.nod.lo, bounds.nod.hi) : 0,
      headDev: membership(ind.headDevRatio, bounds.headDev.lo, bounds.headDev.hi),
    };
  }

  /**
   * 单帧融合主入口：算 0~100 疲劳指数与各特征贡献
   * 内部带长闭眼兜底、趋势修正和等级防抖
   */
  evaluate(ind) {
    const fusionCfg = CONFIG.fusion;
    this.ema.alpha = fusionCfg.emaAlpha;

    const membershipMap = FusionEngine.memberships(ind);
    const weightMap = fusionCfg.weights;

    // 加权求总分: sum(w*mu)/sum(w)*100
    let weightSum = 0;
    let weightedSum = 0;
    const contributions = {};
    const weightKeys = Object.keys(weightMap);
    for (const k of weightKeys) {
      const weight = Number(weightMap[k]) || 0;
      const mu = Number.isFinite(membershipMap[k]) ? membershipMap[k] : 0;
      weightSum += weight;
      weightedSum += weight * mu;
      contributions[k] = { weight, membership: mu, points: 0 };
    }

    const raw = weightSum > 0 ? (weightedSum / weightSum) * 100 : 0;
    if (weightSum > 0) {
      for (let i = 0; i < weightKeys.length; i++) {
        const k = weightKeys[i];
        contributions[k].points = ((contributions[k].weight * contributions[k].membership) / weightSum) * 100;
      }
    }

    // EMA 平滑叠加趋势项，快速犯困时跟手一点
    let score = this.ema.push(raw);
    const trend = advanceTrend(this.trendEma, raw, this.prevRaw);
    this.trendEma = trend.trendEma;
    this.prevRaw = raw;
    score += trend.boost;

    // 闭眼超线直接抬到重度，顺带垫高 ema 防止睁眼瞬间分数骤降
    const closeRes = applyClosureOverride(score, this.ema.value, ind.currentClosureMs, CONFIG.event.criticalClosureMs);
    score = closeRes.score;
    this.ema.value = closeRes.emaValue;
    const override = closeRes.override;

    const reliability = assessUnreliable(ind);
    score = clamp(score, 0, 100);

    const rawLevel = FusionEngine.scoreToLevel(score);
    const curLevel = this._applyHysteresis(rawLevel, score, ind.ts, override !== null);

    if (this.lastTs !== null) {
      const dt = clamp(ind.ts - this.lastTs, 0, 500);
      // 不可靠时段单列统计，别混进各等级有效时长
      if (reliability.unreliable) {
        this.unreliableMs += dt;
      } else {
        this.levelDurations[curLevel] = (this.levelDurations[curLevel] || 0) + dt;
      }
    }
    this.lastTs = ind.ts;

    if (!reliability.unreliable) {
      if (score > this.peakScore) this.peakScore = score;
      this.scoreSum += score;
      this.scoreCount++;
    }

    // 只挑贡献超过 0.5 分的前三项写进原因文案，过滤掉极小噪声
    const topFactors = [];
    for (let i = 0; i < weightKeys.length; i++) {
      const k = weightKeys[i];
      if (contributions[k].points <= 0.5) continue;
      topFactors.push({
        key: k,
        label: INDICATOR_META[k] ? INDICATOR_META[k].label : k,
        points: contributions[k].points,
      });
    }
    topFactors.sort((a, b) => b.points - a.points);
    if (topFactors.length > 3) topFactors.length = 3;

    const res = {
      raw,
      score,
      level: curLevel,
      levelLabel: FusionEngine.levelLabel(curLevel),
      levelIndex: FusionEngine.levelIndex(curLevel),
      memberships: membershipMap,
      contributions,
      override,
      unreliable: reliability.unreliable,
      unreliableReason: reliability.reason,
      perclosReady: ind.perclosReady !== false,
      avgScore: this.scoreCount ? this.scoreSum / this.scoreCount : 0,
      peakScore: this.peakScore,
      levelDurations: { ...this.levelDurations },
      unreliableMs: this.unreliableMs,
      scoreCount: this.scoreCount,
      topFactors,
    };
    this.lastDetail = res;
    return res;
  }

  // 降档每次最多退一级且需过 minHoldMs 与滞回；override 升档免驻留
  _applyHysteresis(target, score, ts, immediate) {
    const fusionCfg = CONFIG.fusion;
    const nowIdx = FusionEngine.levelIndex(this.level);
    let targetIdx = FusionEngine.levelIndex(target);

    if (targetIdx < 0) targetIdx = 0;
    // 降档步幅锁死 1 级，防止重度刚缓解就一步跳回清醒
    if (targetIdx < nowIdx - 1) targetIdx = nowIdx - 1;
    const nextLevel = (fusionCfg.levels[targetIdx] || fusionCfg.levels[0]).key;

    if (nextLevel === this.level) {
      this.pendingLevel = null;
      return this.level;
    }

    if (targetIdx < nowIdx) {
      const minHold = (fusionCfg.minHoldMs && fusionCfg.minHoldMs[this.level]) || 0;
      if (ts - this.levelSince < minHold || score > fusionCfg.levels[nowIdx].min - fusionCfg.hysteresis) {
        this.pendingLevel = null;
        return this.level;
      }
    }

    if (immediate && targetIdx > nowIdx) {
      this.level = nextLevel;
      this.levelSince = ts;
      this.pendingLevel = null;
      return this.level;
    }

    if (this.pendingLevel !== nextLevel) {
      this.pendingLevel = nextLevel;
      this.pendingSince = ts;
      return this.level;
    }
    // 在候选等级上稳住满 levelDwellMs 才正式切档
    if (ts - this.pendingSince >= fusionCfg.levelDwellMs) {
      this.level = nextLevel;
      this.levelSince = ts;
      this.pendingLevel = null;
    }
    return this.level;
  }

  /** 把融合明细拼成一句面向用户的中文依据 */
  static explain(detail, ind) {
    if (detail.unreliable) {
      return `${detail.unreliableReason || '数据不可用'}，当前无法评估疲劳状态。`;
    }
    if (detail.override === 'critical_closure') {
      return `检测到持续闭眼 ${(ind.currentClosureMs / 1000).toFixed(1)} 秒，已触发最高级安全告警。`;
    }
    if (!detail.perclosReady) {
      const obsSec = (ind.perclosObservedMs || 0) / 1000;
      const reqSec = CONFIG.window.perclosMinObservationSec;
      return `闭眼占比统计预热中（${obsSec.toFixed(0)} / ${reqSec} 秒），预热完成前这一项不计分，其余指标已在监测。`;
    }
    if (!detail.topFactors.length) return '各项指标均在正常范围内，驾驶状态良好。';

    const items = detail.topFactors.map((factor) => {
      switch (factor.key) {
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
          return INDICATOR_META[factor.key] ? INDICATOR_META[factor.key].label : factor.key;
      }
    });
    return `主要依据：${items.join('、')}。`;
  }
}

// 在线和离线共用长闭眼兜底规则，避免阈值漂移
export function applyClosureOverride(score, emaValue, closureMs, criticalMs) {
  const rule = CLOSURE_OVERRIDE;
  let nextScore = score;
  let nextEma = emaValue;
  let override = null;
  if (closureMs >= criticalMs) {
    nextScore = Math.max(nextScore, rule.criticalScore);
    override = 'critical_closure';
    if (nextEma === null || nextEma < rule.criticalEmaFloor) nextEma = rule.criticalEmaFloor;
  } else if (closureMs >= criticalMs * rule.longRatio) {
    nextScore = Math.max(nextScore, rule.longScore);
    override = 'long_closure';
    if (nextEma === null || nextEma < rule.longEmaFloor) nextEma = rule.longEmaFloor;
  }
  return { score: nextScore, emaValue: nextEma, override };
}

// 在线和离线共用这一份趋势更新，别拆两套
export function advanceTrend(lastTrend, raw, lastRaw) {
  const alpha = CONFIG.fusion.trendAlpha ?? 0.08;
  const nextTrend = lastTrend + alpha * (raw - lastRaw - lastTrend);
  const gain = CONFIG.fusion.trendMultiplier ?? 1.5;
  const maxBoost = CONFIG.fusion.trendMaxBoost ?? 8;
  const minBoost = CONFIG.fusion.trendMinBoost ?? -2;
  return { trendEma: nextTrend, boost: clamp(nextTrend * gain, minBoost, maxBoost) };
}

/**
 * 丢脸超时/过半或低质持续过久时判为不可评估
 * @param {any} ind
 */
export function assessUnreliable(ind) {
  const gateMs = CONFIG.fusion.faceLostGateMs ?? 3000;
  const noFace = ind.facePresent === false && ((ind.faceLostMs ?? 0) > gateMs || (ind.faceLostRatio ?? 0) > 0.5);
  const poorQuality =
    ind.dataValid === false && ind.facePresent !== false && (ind.qualityBadMs ?? 0) > CONFIG.quality.warnAfterMs;
  let reason = null;
  if (noFace) {
    reason = '未检测到有效人脸';
  } else if (poorQuality) {
    reason = (ind.quality && ind.quality.reasons && ind.quality.reasons[0]) || '数据质量不足';
  }
  return { unreliable: noFace || poorQuality, reason };
}
