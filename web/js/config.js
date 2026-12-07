// 历史遗留，key 别改
const CFG_KEY = 'fatigue.config.v1';

// PERCLOS 按帧采样，帧率再低就失真了
export const MIN_CAPTURE_FPS = 8;

// 线上 fusion 和离线 analysis 共用这一组界限，别在别处再写死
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
    earOpenRatio: 0.80, // 比闭眼系数高一点，留滞回防抖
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
    semanticOpenVeto: 0.40, // 闭眼态下 blendshape 低于它强制判睁眼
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
      moderate: { beep: { freq: 880, times: 2, gain: 0.24 }, speak: '检测到中度疲劳，请尽快找服务区休息', cooldownMs: 15000 },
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

function isPlainObject(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/** @param {{ getItem(key: string): string | null }} [storage] */
export function loadUserConfig(storage = globalThis.localStorage) {
  try {
    const raw = storage && storage.getItem(CFG_KEY);
    if (!raw) return;
    const data = JSON.parse(raw);
    if (isPlainObject(data)) mergeInto(CONFIG, data);
  } catch {
    // 本地存脏了直接忽略
  }
}

export function saveUserConfig() {
  try {
    const payload = {
      calibration: CONFIG.calibration,
      window: CONFIG.window,
      event: CONFIG.event,
      fusion: CONFIG.fusion,
      alarm: CONFIG.alarm,
      render: CONFIG.render,
    };
    localStorage.setItem(CFG_KEY, JSON.stringify(payload));
  } catch {
    // 隐私模式写不进去算了
  }
}

export function resetConfig() {
  mergeInto(CONFIG, DEFAULT_CONFIG);
  try {
    localStorage.removeItem(CFG_KEY);
  } catch {
    /* ignore */
  }
}

function mergeInto(dst, src, prefix = '') {
  if (!isPlainObject(dst) || !isPlainObject(src)) return;
  for (const k of Object.keys(src)) {
    if (!Object.prototype.hasOwnProperty.call(dst, k) || isUnsafeKey(k)) continue;
    const cur = dst[k];
    const next = src[k];
    const path = prefix ? `${prefix}.${k}` : k;
    if (isPlainObject(cur)) {
      if (isPlainObject(next)) mergeInto(cur, next, path);
    } else if (Array.isArray(cur)) {
      // 数组整块替换，简单验下结构免得把 levels 搞坏
      if (Array.isArray(next) && next.every((it) => isPlainObject(it) && it.key != null && typeof it.label === 'string')) {
        dst[k] = next;
      }
    } else if (typeof cur === typeof next && (typeof next !== 'number' || Number.isFinite(next))) {
      dst[k] = typeof next === 'number' ? clampNum(path, next) : next;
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

function clampNum(path, v) {
  const lim = matchLimit(path);
  if (!lim) return v;
  if (v < lim.min) return lim.min;
  return v > lim.max ? lim.max : v;
}

function matchLimit(path) {
  const arr = path.split('.');
  for (const [pat, lim] of Object.entries(LIMITS)) {
    const segs = pat.split('.');
    if (segs.length !== arr.length) continue;
    let ok = true;
    for (let i = 0; i < segs.length; i++) {
      if (segs[i] !== '*' && segs[i] !== arr[i]) {
        ok = false;
        break;
      }
    }
    if (ok) return lim;
  }
  return undefined;
}
