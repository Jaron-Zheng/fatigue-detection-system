// 全局默认参数、用户配置持久化与安全范围钳制
// 老版本沿用下来的存储键，别动
const CFG_KEY = 'fatigue.config.v1';

// 低于这个帧率 PERCLOS 误差会明显放大
export const MIN_CAPTURE_FPS = 8;

// fusion 和 analysis 两边共用，别再单独写死数值
export const PERCLOS_MU_LO = 0.06;
export const PERCLOS_MU_HI = 0.32;

export const CONFIG = {
  capture: {
    width: 640,
    height: 480,
    targetFps: 24,
    delegate: 'GPU',
    facingMode: 'user',
  },

  calibration: {
    durationSec: 5,
    maxWaitSec: 45,
    minSamples: 30,
    earCloseRatio: 0.72,
    earOpenRatio: 0.8, // 比闭眼系数高一点，留滞回防抖
    marOpenDelta: 0.25,
    fallback: { earClose: 0.21, earOpen: 0.25, marOpen: 0.55 },
    minEarBaseline: 0.12,
  },

  quality: {
    enabled: true,
    minFaceWidthRatio: 0.16,
    maxFaceWidthRatio: 0.92,
    maxCenterOffset: 0.34,
    maxYawDeg: 38,
    maxRollDeg: 28,
    semanticOpenVeto: 0.4, // 闭眼态下 blendshape 低于它强制判睁眼
    gateFatigueJudgement: true,
    warnAfterMs: 1500,
    lightingEnabled: true,
    lightingIntervalMs: 500,
  },

  window: {
    perclosSec: 20,
    rateSec: 60,
    waveSec: 30,
    perclosMinObservationSec: 5,
    perclosMinSamples: 50,
    maxSampleGapMs: 400,
  },

  event: {
    eyeCloseOn: 0.75,
    eyeCloseOff: 0.6,
    blinkMinMs: 60,
    blinkMaxMs: 500,
    microsleepMs: 500,
    criticalClosureMs: 1800,
    yawnMinMs: 1200,
    yawnRefractoryMs: 3000,
    faceLostReportMs: 400,
    nodPitchVelDegPerSec: 55,
    nodRefractoryMs: 900,
    headDeviationDeg: 25,
    distractionMinMs: 1500,
  },

  fusion: {
    rateReadyMs: 15000, // 有效观测满 15s 后才计入频次类指标
    weights: {
      // 7 项特征权重，总和为 1
      perclos: 0.34,
      closureDur: 0.23,
      blinkRate: 0.08,
      blinkDur: 0.04,
      yawn: 0.21,
      nod: 0.08,
      headDev: 0.02,
    },
    emaAlpha: 0.18,
    // 四级预警分数区间
    levels: [
      { key: 'awake', label: '清醒', min: 0, max: 24 },
      { key: 'mild', label: '轻度疲劳', min: 24, max: 52 },
      { key: 'moderate', label: '中度疲劳', min: 52, max: 74 },
      { key: 'severe', label: '重度疲劳', min: 74, max: 100 },
    ],
    hysteresis: 6, // 降级滞回宽度（分），防边界反复横跳
    levelDwellMs: 600,
    minHoldMs: { awake: 0, mild: 1000, moderate: 2500, severe: 6000 },
    trendAlpha: 0.08,
    trendMultiplier: 1.5,
    trendMaxBoost: 8,
    trendMinBoost: -2,
    faceLostGateMs: 3000,
  },

  alarm: {
    enabled: true,
    byLevel: {
      awake: { beep: null, speak: null, cooldownMs: 0 },
      mild: { beep: { freq: 660, times: 1, gain: 0.16 }, speak: '检测到轻度疲劳，建议开窗通风', cooldownMs: 25000 },
      moderate: {
        beep: { freq: 880, times: 2, gain: 0.24 },
        speak: '检测到中度疲劳，请尽快找服务区休息',
        cooldownMs: 15000,
      },
      severe: { beep: { freq: 1150, times: 4, gain: 0.34 }, speak: '检测到重度疲劳，请立即停车休息', cooldownMs: 8000 },
    },
    speechEnabled: true,
    flashEnabled: true,
  },

  render: {
    showMesh: true,
    showContours: true,
    showIris: true,
    showMetricsHud: true,
    mirror: true,
  },

  evaluation: {
    stepMs: 100,
    calibSec: 5,
    positiveFrom: 'mild',
  },

  record: {
    sampleIntervalMs: 500,
    maxSamples: 7200,
    maxEvents: 2000,
  },
};

/** @typedef {typeof CONFIG} AppConfig */

export const DEFAULT_CONFIG = JSON.parse(JSON.stringify(CONFIG));

// 防止原型污染
function isUnsafeKey(k) {
  return k === '__proto__' || k === 'constructor' || k === 'prototype';
}

function isPlainObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

/**
 * 从本地存储载入用户覆盖项并合并进 CONFIG，越界数值会自动钳制
 * @param {{ getItem(key: string): string | null }} [storage]
 */
export function loadUserConfig(storage = globalThis.localStorage) {
  try {
    const raw = storage ? storage.getItem(CFG_KEY) : null;
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (isPlainObject(parsed)) mergeInto(CONFIG, parsed);
  } catch {
    // 坏 JSON 直接跳过，用默认值兜底
  }
}

// 只存用户调得动的那几组配置，采集和评测参数不落盘
export function saveUserConfig() {
  try {
    const snapshot = {
      calibration: CONFIG.calibration,
      window: CONFIG.window,
      event: CONFIG.event,
      fusion: CONFIG.fusion,
      alarm: CONFIG.alarm,
      render: CONFIG.render,
    };
    localStorage.setItem(CFG_KEY, JSON.stringify(snapshot));
  } catch {
    // 无痕模式下写不进去就忽略
  }
}

/** 恢复默认参数并清掉本地缓存 */
export function resetConfig() {
  mergeInto(CONFIG, DEFAULT_CONFIG);
  try {
    localStorage.removeItem(CFG_KEY);
  } catch {
    /* ignore */
  }
}

// 按目标对象已有键做白名单深合并，丢弃未知字段和 NaN/Infinity
function mergeInto(target, source, prefix = '') {
  if (!isPlainObject(target) || !isPlainObject(source)) return;
  const keys = Object.keys(source);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (!Object.prototype.hasOwnProperty.call(target, key) || isUnsafeKey(key)) continue;
    const oldVal = target[key];
    const newVal = source[key];
    const fullPath = prefix ? `${prefix}.${key}` : key;
    if (isPlainObject(oldVal)) {
      if (isPlainObject(newVal)) mergeInto(oldVal, newVal, fullPath);
    } else if (Array.isArray(oldVal)) {
      // 数组整体覆盖，粗查一下字段防止把 levels 弄残
      const valid =
        Array.isArray(newVal) &&
        newVal.every((item) => isPlainObject(item) && item.key != null && typeof item.label === 'string');
      if (valid) target[key] = newVal;
    } else if (typeof oldVal === typeof newVal) {
      if (typeof newVal === 'number') {
        if (Number.isFinite(newVal)) target[key] = clampNum(fullPath, newVal);
      } else {
        target[key] = newVal;
      }
    }
  }
}

// 路径里支持 '*' 通配单段
const LIMITS = {
  'capture.targetFps': { min: MIN_CAPTURE_FPS, max: 120 },
  'calibration.durationSec': { min: 2, max: 60 },
  'calibration.maxWaitSec': { min: 10, max: 300 },
  'calibration.minSamples': { min: 10, max: 1000 },
  'calibration.earCloseRatio': { min: 0.5, max: 0.95 },
  'calibration.earOpenRatio': { min: 0.55, max: 1 },
  'calibration.marOpenDelta': { min: 0.05, max: 1 },
  'calibration.minEarBaseline': { min: 0.05, max: 0.3 },
  'quality.minFaceWidthRatio': { min: 0.05, max: 0.6 },
  'quality.maxFaceWidthRatio': { min: 0.5, max: 1 },
  'quality.maxCenterOffset': { min: 0.1, max: 1 },
  'quality.maxYawDeg': { min: 10, max: 90 },
  'quality.maxRollDeg': { min: 5, max: 90 },
  'quality.semanticOpenVeto': { min: 0, max: 1 },
  'quality.warnAfterMs': { min: 100, max: 10000 },
  'quality.lightingIntervalMs': { min: 100, max: 5000 },
  'window.perclosSec': { min: 10, max: 300 },
  'window.rateSec': { min: 10, max: 300 },
  'window.waveSec': { min: 5, max: 120 },
  'window.perclosMinObservationSec': { min: 2, max: 60 },
  'window.perclosMinSamples': { min: 10, max: 2000 },
  'window.maxSampleGapMs': { min: 50, max: 2000 },
  'event.eyeCloseOn': { min: 0.5, max: 0.95 },
  'event.eyeCloseOff': { min: 0.3, max: 0.8 },
  'event.blinkMinMs': { min: 20, max: 500 },
  'event.blinkMaxMs': { min: 100, max: 2000 },
  'event.microsleepMs': { min: 100, max: 5000 },
  'event.criticalClosureMs': { min: 500, max: 10000 },
  'event.yawnMinMs': { min: 200, max: 5000 },
  'event.yawnRefractoryMs': { min: 500, max: 30000 },
  'event.faceLostReportMs': { min: 100, max: 5000 },
  'event.nodPitchVelDegPerSec': { min: 10, max: 200 },
  'event.nodRefractoryMs': { min: 200, max: 10000 },
  'event.headDeviationDeg': { min: 5, max: 90 },
  'event.distractionMinMs': { min: 200, max: 10000 },
  'fusion.rateReadyMs': { min: 2000, max: 60000 },
  'fusion.faceLostGateMs': { min: 500, max: 30000 },
  'fusion.weights.*': { min: 0, max: 1 },
  'fusion.emaAlpha': { min: 0.001, max: 1 },
  'fusion.hysteresis': { min: 0, max: 30 },
  'fusion.levelDwellMs': { min: 0, max: 10000 },
  'fusion.minHoldMs.*': { min: 0, max: 60000 },
  'alarm.byLevel.*.cooldownMs': { min: 0, max: 120000 },
  'alarm.byLevel.*.beep.freq': { min: 200, max: 4000 },
  'alarm.byLevel.*.beep.times': { min: 1, max: 10 },
  'alarm.byLevel.*.beep.gain': { min: 0, max: 1 },
  'record.sampleIntervalMs': { min: 100, max: 5000 },
  'record.maxSamples': { min: 100, max: 50000 },
  'record.maxEvents': { min: 100, max: 20000 },
  'evaluation.stepMs': { min: 20, max: 1000 },
  'evaluation.calibSec': { min: 0, max: 60 },
};

function clampNum(path, val) {
  const limit = matchLimit(path);
  if (!limit) return val;
  if (val < limit.min) return limit.min;
  return val > limit.max ? limit.max : val;
}

function matchLimit(path) {
  const parts = path.split('.');
  const entries = Object.entries(LIMITS);
  for (let i = 0; i < entries.length; i++) {
    const [pattern, limit] = entries[i];
    const segments = pattern.split('.');
    if (segments.length !== parts.length) continue;
    let matched = true;
    for (let j = 0; j < segments.length; j++) {
      if (segments[j] !== '*' && segments[j] !== parts[j]) {
        matched = false;
        break;
      }
    }
    if (matched) return limit;
  }
  return undefined;
}
