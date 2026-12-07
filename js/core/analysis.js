// 会话离线回放、消融和参数扫描

import { CONFIG, PERCLOS_MU_LO, PERCLOS_MU_HI } from '../config.js';
import { FusionEngine, INDICATOR_META, advanceTrend, applyClosureOverride, assessUnreliable } from './fusion.js';
import { clamp } from '../util/math.js';
import { SAMPLE_COLUMNS, findColumn, parseLevelCell } from './csv-schema.js';

// 按 RFC 4180 拆单行 CSV，支持双引号包裹和 "" 转义
function splitCsvLine(line) {
  const cells = [];
  let cur = '';
  let quoted = false;
  for (let idx = 0; idx < line.length; idx++) {
    const ch = line[idx];
    if (quoted) {
      if (ch !== '"') {
        cur += ch;
      } else if (line[idx + 1] === '"') {
        cur += '"';
        idx++;
      } else {
        quoted = false;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      cells.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur);
  return cells;
}

export const SENSITIVITY_PARAMS = {
  perclosLower: {
    label: 'PERCLOS 隶属下限',
    unit: '',
    type: 'plateau',
    desc: '低于该值的 PERCLOS 不产生疲劳贡献。越低越灵敏，过低会把正常眨眼本身的时间开销当作疲劳。',
    current: () => PERCLOS_MU_LO,
    candidates: [0.02, 0.04, 0.06, 0.08, 0.1, 0.13, 0.16, 0.2],
    apply: (v, patch) => (patch.perclosLower = v),
  },
  criticalClosureMs: {
    label: '危险闭眼时长',
    unit: 'ms',
    type: 'plateau',
    desc: '持续闭眼达到该时长立即判为重度并触发最高级报警。越短越安全，但会把长眨眼误判为微睡眠。',
    current: () => CONFIG.event.criticalClosureMs,
    candidates: [1000, 1200, 1500, 1800, 2200, 2600, 3000],
    apply: (v, patch) => (patch.criticalClosureMs = v),
  },
  emaAlpha: {
    label: 'EMA 平滑系数',
    unit: '',
    type: 'plateau',
    desc: '越小越平滑但响应越迟钝，越大越灵敏但分数抖动越明显。',
    current: () => CONFIG.fusion.emaAlpha,
    candidates: [0.04, 0.08, 0.12, 0.18, 0.25, 0.35, 0.5],
    apply: (v, patch) => (patch.emaAlpha = v),
  },
  mildThreshold: {
    label: '轻度疲劳分界',
    unit: '分',
    type: 'monotonic',
    desc: '疲劳指数达到该值判为轻度。这是灵敏度与误报率的权衡：阈值越低预警越早，虚警也越多。',
    current: () => CONFIG.fusion.levels[1].min,
    candidates: [20, 24, 28, 30, 34, 38, 44],
    apply: (v, patch) => (patch.mildThreshold = v),
  },
  severeThreshold: {
    label: '重度疲劳分界',
    unit: '分',
    type: 'monotonic',
    desc: '疲劳指数达到该值判为重度并触发最高级报警。决定最严厉警报的触发门槛。',
    current: () => CONFIG.fusion.levels[3].min,
    candidates: [62, 68, 74, 80, 86, 92],
    apply: (v, patch) => (patch.severeThreshold = v),
  },
};

// 拿录下的样本套新参数重跑融合
export function replaySession(samples, patch = {}) {
  if (!samples || samples.length < 2) {
    return { valid: false, reason: '样本不足，至少需要 2 个采样点' };
  }

  const weightMap = patch.weights || CONFIG.fusion.weights;
  const alpha = patch.emaAlpha ?? CONFIG.fusion.emaAlpha;
  const perclosLo = patch.perclosLower ?? PERCLOS_MU_LO;
  const criticalMs = patch.criticalClosureMs ?? CONFIG.event.criticalClosureMs;
  const tiers = [
    { key: 'awake', min: 0 },
    { key: 'mild', min: patch.mildThreshold ?? CONFIG.fusion.levels[1].min },
    { key: 'moderate', min: patch.moderateThreshold ?? CONFIG.fusion.levels[2].min },
    { key: 'severe', min: patch.severeThreshold ?? CONFIG.fusion.levels[3].min },
  ];

  function pickLevel(score) {
    for (let idx = tiers.length - 1; idx >= 0; idx--) {
      if (score >= tiers[idx].min) return tiers[idx].key;
    }
    return 'awake';
  }

  const rankMap = { awake: 0, mild: 1, moderate: 2, severe: 3 };
  const durations = { awake: 0, mild: 0, moderate: 0, severe: 0 };
  const curve = [];
  const keys = Object.keys(weightMap);
  const firstT = samples[0].t;

  let emaVal = 0;
  let trendEma = 0;
  let prevRaw = 0;
  let peak = 0;
  let sum = 0;
  let validCount = 0;
  let alarms = 0;
  let overrideMs = 0;
  let unreliableMs = 0;
  let prevLevel = 'awake';
  let worstLevel = 'awake';
  let lastT = firstT;

  // CSV 只存 0/1，连续丢脸和低质时长拿相邻 ts 累加还原
  let noFaceRun = 0;
  let lowQualityRun = 0;
  let noFaceSum = 0;

  for (const cur of samples) {
    const dt = clamp(cur.t - lastT, 0, 5000);
    if (cur.facePresent === 0) {
      noFaceRun += dt;
      noFaceSum += dt;
      lowQualityRun = 0;
    } else if (cur.dataValid === 0) {
      lowQualityRun += dt;
      noFaceRun = 0;
    } else {
      noFaceRun = 0;
      lowQualityRun = 0;
    }

    const snap = {
      ts: cur.t,
      perclos: cur.perclos ?? 0,
      perclosReady: cur.perclosReady !== false,
      maxClosureMs: cur.maxClosureMs ?? 0,
      currentClosureMs: cur.currentClosureMs ?? 0,
      blinkRate: cur.blinkRate ?? 0,
      avgBlinkMs: cur.avgBlinkMs,
      yawnRate: cur.yawnRate ?? 0,
      nodRate: cur.nodRate ?? 0,
      headDevRatio: cur.headDevRatio ?? 0,
      observedMs: cur.t,
      facePresent: cur.facePresent !== 0,
      dataValid: cur.dataValid !== 0,
      faceLostMs: noFaceRun,
      qualityBadMs: lowQualityRun,
      faceLostRatio: cur.t > firstT ? noFaceSum / (cur.t - firstT) : 0,
    };

    const membershipMap = FusionEngine.memberships(snap);
    membershipMap.perclos =
      snap.perclosReady && PERCLOS_MU_HI > perclosLo
        ? clamp((snap.perclos - perclosLo) / (PERCLOS_MU_HI - perclosLo), 0, 1)
        : 0;

    // 消融时分母不动只扣分子，权重总基数对齐
    let weightSum = 0;
    let weightedSum = 0;
    for (const k of keys) {
      const weight = Number(weightMap[k]) || 0;
      weightSum += weight;
      if (patch.ablateKey === k) continue;
      weightedSum += weight * (Number.isFinite(membershipMap[k]) ? membershipMap[k] : 0);
    }
    const raw = weightSum > 0 ? (weightedSum / weightSum) * 100 : 0;

    emaVal += alpha * (raw - emaVal);
    let score = emaVal;

    const trend = advanceTrend(trendEma, raw, prevRaw);
    trendEma = trend.trendEma;
    prevRaw = raw;
    score += trend.boost;

    const closeRes = applyClosureOverride(score, emaVal, cur.currentClosureMs ?? 0, criticalMs);
    score = clamp(closeRes.score, 0, 100);
    emaVal = closeRes.emaValue;

    const level = pickLevel(score);
    lastT = cur.t;
    curve.push({ t: cur.t, v: Number(score.toFixed(2)) });

    // 跟在线一样，离座/低质段不进等级时长
    if (assessUnreliable(snap).unreliable) {
      unreliableMs += dt;
      continue;
    }

    if (closeRes.override !== null) overrideMs += dt;
    durations[level] += dt;
    if (rankMap[level] > rankMap[worstLevel]) worstLevel = level;
    if (level !== 'awake' && rankMap[level] > rankMap[prevLevel]) alarms++;
    prevLevel = level;

    if (score > peak) peak = score;
    sum += score;
    validCount++;
  }

  const total = durations.awake + durations.mild + durations.moderate + durations.severe || 1;
  const ratios = {};
  Object.keys(durations).forEach((lv) => {
    ratios[lv] = durations[lv] / total;
  });

  return {
    valid: true,
    sampleCount: validCount,
    avgScore: validCount ? sum / validCount : 0,
    peakScore: peak,
    worstLevel,
    alarms,
    durations,
    ratios,
    overrideRatio: overrideMs / total,
    unreliableMs,
    curve,
  };
}

// 扫单个参数看结果稳不稳
export function runSensitivity(samples, paramKey) {
  const spec = SENSITIVITY_PARAMS[paramKey];
  if (!spec) return { error: '未知参数：' + paramKey };
  if (!samples || samples.length < 2) return { error: '样本不足，请先完成一次检测（至少数秒）' };

  // 把当前生效值并进候选网格再去重，确保表格里一定能标出（当前）行
  const baseVal = spec.current();
  const grid = [...new Set([...spec.candidates, baseVal])].sort((a, b) => a - b);
  const rows = [];

  for (const val of grid) {
    const cfgPatch = {};
    spec.apply(val, cfgPatch);
    const replay = replaySession(samples, cfgPatch);
    rows.push({
      value: val,
      isCurrent: Math.abs(val - baseVal) < 1e-9,
      avgScore: replay.valid ? replay.avgScore : NaN,
      peakScore: replay.valid ? replay.peakScore : NaN,
      worstLevel: replay.valid ? replay.worstLevel : '--',
      alarms: replay.valid ? replay.alarms : 0,
      ratios: replay.valid ? replay.ratios : { awake: 0, mild: 0, moderate: 0, severe: 0 },
      fatigueRatio: replay.valid ? 1 - replay.ratios.awake : 0,
      overrideRatio: replay.valid ? replay.overrideRatio : 0,
    });
  }

  const mode = spec.type || 'plateau';
  return {
    param: paramKey,
    label: spec.label,
    unit: spec.unit,
    desc: spec.desc,
    type: mode,
    current: baseVal,
    rows,
    plateau: mode === 'plateau' ? pickPlateau(rows) : null,
    slope: calcSlope(rows),
  };
}

// 轮流置零单个特征权重，对比均分和峰值变化
export function runAblation(samples) {
  if (!samples || samples.length < 2) return { error: '样本不足，请先完成一次检测' };
  const baseline = replaySession(samples, {});
  const keys = Object.keys(CONFIG.fusion.weights);
  const rows = [];

  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const ablated = replaySession(samples, { ablateKey: k });
    const fatigueRatio = 1 - ablated.ratios.awake;
    rows.push({
      key: k,
      label: INDICATOR_META[k] ? INDICATOR_META[k].label : k,
      weight: CONFIG.fusion.weights[k],
      avgScore: ablated.avgScore,
      peakScore: ablated.peakScore,
      worstLevel: ablated.worstLevel,
      alarms: ablated.alarms,
      deltaAvg: ablated.avgScore - baseline.avgScore,
      deltaPeak: ablated.peakScore - baseline.peakScore,
      fatigueRatio,
      deltaFatigueRatio: fatigueRatio - (1 - baseline.ratios.awake),
    });
  }
  // 按均分降幅从负到零排，排最前的就是对本次会话影响最大的特征
  rows.sort((a, b) => a.deltaAvg - b.deltaAvg);
  return { base: baseline, rows };
}

/**
 * 解析会话导出的 CSV 文本
 * 同时兼容中英文列头，开头有 UTF-8 BOM 会自动剥掉
 */
export function parseSessionCsv(text) {
  if (!text) return { error: 'CSV 内容为空' };
  const rawLines = text
    .replace(/^\ufeff/, '')
    .split(/\r?\n/)
    .filter((l) => l.trim().length);
  if (rawLines.length < 2) return { error: 'CSV 至少需要表头与一行数据' };

  const headers = splitCsvLine(rawLines[0]).map((h) => h.trim());
  function findCol(key) {
    const def = SAMPLE_COLUMNS.find((c) => c.key === key);
    return def ? findColumn(headers, def) : -1;
  }

  const timeIdx = findCol('t');
  if (timeIdx < 0) {
    return { error: '找不到时间列（时间(毫秒) / t_ms），这个文件可能不是本系统导出的会话数据' };
  }

  // 防公式注入导出的单元格可能带前导 '
  const readNum = (cols, i) => {
    if (i < 0 || i >= cols.length) return null;
    const raw = String(cols[i]).replace(/^'/, '').trim();
    if (raw === '') return null;
    const num = Number(raw);
    return Number.isFinite(num) ? num : null;
  };

  const idxMap = {
    t: timeIdx,
    score: findCol('score'),
    raw: findCol('raw'),
    perclos: findCol('perclos'),
    perclosReady: findCol('perclosReady'),
    closure: findCol('closure'),
    maxClosureMs: findCol('maxClosureMs'),
    currentClosureMs: findCol('currentClosureMs'),
    blinkRate: findCol('blinkRate'),
    avgBlinkMs: findCol('avgBlinkMs'),
    yawnRate: findCol('yawnRate'),
    nodRate: findCol('nodRate'),
    headDevRatio: findCol('headDevRatio'),
    ear: findCol('ear'),
    mar: findCol('mar'),
    pitch: findCol('pitch'),
    yaw: findCol('yaw'),
    roll: findCol('roll'),
    facePresent: findCol('facePresent'),
    dataValid: findCol('dataValid'),
  };
  const levelIdx = findCol('level');

  // CSV 导出的单元格可能只保留部分列，缺列时用安全默认值补齐
  const rows = [];
  let dropped = 0;
  for (let i = 1; i < rawLines.length; i++) {
    const cells = splitCsvLine(rawLines[i]);
    const t = readNum(cells, idxMap.t);
    if (t === null) {
      dropped++;
      continue;
    }
    rows.push({
      t,
      score: readNum(cells, idxMap.score) ?? 0,
      raw: readNum(cells, idxMap.raw) ?? 0,
      level: levelIdx >= 0 ? parseLevelCell(cells[levelIdx]) : 'awake',
      perclos: readNum(cells, idxMap.perclos) ?? 0,
      perclosReady: idxMap.perclosReady >= 0 ? readNum(cells, idxMap.perclosReady) !== 0 : true,
      closure: readNum(cells, idxMap.closure) ?? 0,
      maxClosureMs: readNum(cells, idxMap.maxClosureMs) ?? 0,
      currentClosureMs: readNum(cells, idxMap.currentClosureMs) ?? 0,
      blinkRate: readNum(cells, idxMap.blinkRate) ?? 0,
      avgBlinkMs: readNum(cells, idxMap.avgBlinkMs),
      yawnRate: readNum(cells, idxMap.yawnRate) ?? 0,
      nodRate: readNum(cells, idxMap.nodRate) ?? 0,
      headDevRatio: readNum(cells, idxMap.headDevRatio) ?? 0,
      ear: readNum(cells, idxMap.ear),
      mar: readNum(cells, idxMap.mar),
      pitch: readNum(cells, idxMap.pitch),
      yaw: readNum(cells, idxMap.yaw),
      roll: readNum(cells, idxMap.roll),
      facePresent: readNum(cells, idxMap.facePresent) ?? 1,
      dataValid: readNum(cells, idxMap.dataValid) ?? 1,
    });
  }

  if (!rows.length) return { error: '未解析到有效数据行' };
  return { samples: rows, skipped: dropped, columns: headers.length };
}

// 按首尾两端估算整体变化斜率（百分点 / 单位参数）
function calcSlope(rows) {
  if (rows.length < 2) return 0;
  const head = rows[0];
  const tail = rows[rows.length - 1];
  const span = tail.value - head.value;
  if (Math.abs(span) < 1e-9) return 0;
  return ((tail.fatigueRatio - head.fatigueRatio) * 100) / span;
}

// 相邻点疲劳占比差 <=4% 算同一段平台，挑最长的
function pickPlateau(rows) {
  const runs = [];
  let start = 0;
  for (let i = 1; i < rows.length; i++) {
    if (Math.abs(rows[i].fatigueRatio - rows[i - 1].fatigueRatio) > 0.04) {
      if (i - start >= 2) runs.push([start, i - 1]);
      start = i;
    }
  }
  if (rows.length - start >= 2) runs.push([start, rows.length - 1]);
  if (!runs.length) return null;

  let top = runs[0];
  for (const seg of runs) {
    if (seg[1] - seg[0] > top[1] - top[0]) top = seg;
  }
  return { from: rows[top[0]].value, to: rows[top[1]].value, count: top[1] - top[0] + 1 };
}
