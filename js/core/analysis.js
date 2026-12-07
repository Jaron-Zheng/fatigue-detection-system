// 离线重算和参数敏感性扫表

import { CONFIG, PERCLOS_MU_LO, PERCLOS_MU_HI } from '../config.js';
import { FusionEngine, INDICATOR_META, advanceTrend, assessUnreliable } from './fusion.js';
import { clamp } from '../util/math.js';
import { SAMPLE_COLUMNS, findColumn, parseLevelCell } from './csv-schema.js';

function splitCsvLine(line) {
  const out = [];
  let buf = '';
  let inQuote = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuote) {
      if (ch !== '"') {
        buf += ch;
      } else if (line[i + 1] === '"') {
        buf += '"';
        i++;
      } else {
        inQuote = false;
      }
    } else if (ch === '"') {
      inQuote = true;
    } else if (ch === ',') {
      out.push(buf);
      buf = '';
    } else {
      buf += ch;
    }
  }
  out.push(buf);
  return out;
}

export const SENSITIVITY_PARAMS = {
  perclosLower: {
    label: 'PERCLOS 隶属下限',
    unit: '',
    type: 'plateau',
    desc: '低于该值的 PERCLOS 不产生疲劳贡献。越低越灵敏，过低会把正常眨眼本身的时间开销当作疲劳。',
    current: () => PERCLOS_MU_LO,
    candidates: [0.02, 0.04, 0.06, 0.08, 0.10, 0.13, 0.16, 0.20],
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

// 离线重算：拿录好的采样序列换参数重跑一遍融合打分
export function replaySession(samples, patch = {}) {
  if (!samples || samples.length < 2) {
    return { valid: false, reason: '样本不足，至少需要 2 个采样点' };
  }

  const wts = patch.weights || CONFIG.fusion.weights;
  const alpha = patch.emaAlpha ?? CONFIG.fusion.emaAlpha;
  const muLo = patch.perclosLower ?? PERCLOS_MU_LO;
  const critMs = patch.criticalClosureMs ?? CONFIG.event.criticalClosureMs;
  const bands = [
    { key: 'awake', min: 0 },
    { key: 'mild', min: patch.mildThreshold ?? CONFIG.fusion.levels[1].min },
    { key: 'moderate', min: patch.moderateThreshold ?? CONFIG.fusion.levels[2].min },
    { key: 'severe', min: patch.severeThreshold ?? CONFIG.fusion.levels[3].min },
  ];

  function pickLevel(s) {
    for (let i = bands.length - 1; i >= 0; i--) {
      if (s >= bands[i].min) return bands[i].key;
    }
    return 'awake';
  }

  const RANK = { awake: 0, mild: 1, moderate: 2, severe: 3 };
  const durs = { awake: 0, mild: 0, moderate: 0, severe: 0 };
  const curve = [];
  const wKeys = Object.keys(wts);
  const t0 = samples[0].t;

  let smooth = 0;
  let trendEma = 0;
  let prevRaw = 0;
  let peak = 0;
  let sum = 0;
  let cnt = 0;
  let alarmCnt = 0;
  let forcedMs = 0;
  let badMs = 0;
  let prevLv = 'awake';
  let worst = 'awake';
  let prevT = t0;

  // CSV 里只有 0/1 标记，连续丢脸/画质差时长靠相邻时间戳拼回来
  let lostRun = 0;
  let badRun = 0;
  let lostAll = 0;

  for (let i = 0; i < samples.length; i++) {
    const cur = samples[i];
    const dt = clamp(cur.t - prevT, 0, 5000);
    if (cur.facePresent === 0) {
      lostRun += dt;
      lostAll += dt;
      badRun = 0;
    } else if (cur.dataValid === 0) {
      badRun += dt;
      lostRun = 0;
    } else {
      lostRun = 0;
      badRun = 0;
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
      faceLostMs: lostRun,
      qualityBadMs: badRun,
      faceLostRatio: cur.t > t0 ? lostAll / (cur.t - t0) : 0,
    };

    const mus = FusionEngine.memberships(snap, null);
    if (snap.perclosReady) {
      mus.perclos = PERCLOS_MU_HI > muLo ? clamp((snap.perclos - muLo) / (PERCLOS_MU_HI - muLo), 0, 1) : 0;
    } else {
      mus.perclos = 0;
    }

    // 消融只扣分子不扣分母，保证权重基数一致
    let wSum = 0;
    let acc = 0;
    for (let j = 0; j < wKeys.length; j++) {
      const k = wKeys[j];
      const w = Number(wts[k]) || 0;
      wSum += w;
      if (patch.ablateKey === k) continue;
      acc += w * (Number.isFinite(mus[k]) ? mus[k] : 0);
    }
    const raw = wSum > 0 ? (acc / wSum) * 100 : 0;

    smooth += alpha * (raw - smooth);
    let score = smooth;

    const tr = advanceTrend(trendEma, raw, prevRaw);
    trendEma = tr.trendEma;
    prevRaw = raw;
    score += tr.boost;

    const closeMs = cur.currentClosureMs ?? 0;
    if (closeMs >= critMs) {
      score = Math.max(score, 92);
      if (smooth < 68) smooth = 68;
    } else if (closeMs >= critMs * 0.6) {
      score = Math.max(score, 68);
      if (smooth < 50) smooth = 50;
    }
    score = clamp(score, 0, 100);

    const lv = pickLevel(score);
    prevT = cur.t;
    curve.push({ t: cur.t, v: Number(score.toFixed(2)) });

    // 离座和低质段不计入等级时长，口径跟在线一致
    if (assessUnreliable(snap).unreliable) {
      badMs += dt;
      continue;
    }

    if (closeMs >= critMs * 0.6) forcedMs += dt;
    durs[lv] += dt;
    if (RANK[lv] > RANK[worst]) worst = lv;
    if (lv !== 'awake' && RANK[lv] > RANK[prevLv]) alarmCnt++;
    prevLv = lv;

    if (score > peak) peak = score;
    sum += score;
    cnt++;
  }

  const total = durs.awake + durs.mild + durs.moderate + durs.severe || 1;
  const ratios = {};
  for (const lv of Object.keys(durs)) ratios[lv] = durs[lv] / total;

  return {
    valid: true,
    sampleCount: cnt,
    avgScore: cnt ? sum / cnt : 0,
    peakScore: peak,
    worstLevel: worst,
    alarms: alarmCnt,
    durations: durs,
    ratios,
    overrideRatio: forcedMs / total,
    unreliableMs: badMs,
    curve,
  };
}

// 单参数敏感性扫描，找结论稳定的平台区
export function runSensitivity(samples, paramKey) {
  const def = SENSITIVITY_PARAMS[paramKey];
  if (!def) return { error: '未知参数：' + paramKey };
  if (!samples || samples.length < 2) return { error: '样本不足，请先完成一次检测（至少数秒）' };

  const curVal = def.current();
  const vals = [...new Set([...def.candidates, curVal])].sort((a, b) => a - b);
  const rows = [];

  vals.forEach((v) => {
    const tmp = {};
    def.apply(v, tmp);
    const res = replaySession(samples, tmp);
    rows.push({
      value: v,
      isCurrent: Math.abs(v - curVal) < 1e-9,
      avgScore: res.valid ? res.avgScore : NaN,
      peakScore: res.valid ? res.peakScore : NaN,
      worstLevel: res.valid ? res.worstLevel : '--',
      alarms: res.valid ? res.alarms : 0,
      ratios: res.valid ? res.ratios : { awake: 0, mild: 0, moderate: 0, severe: 0 },
      fatigueRatio: res.valid ? 1 - res.ratios.awake : 0,
      overrideRatio: res.valid ? res.overrideRatio : 0,
    });
  });

  const kind = def.type || 'plateau';
  return {
    param: paramKey,
    label: def.label,
    unit: def.unit,
    desc: def.desc,
    type: kind,
    current: curVal,
    rows,
    plateau: kind === 'plateau' ? pickPlateau(rows) : null,
    slope: calcSlope(rows),
  };
}

// 消融实验：逐项去掉单个特征权重，看对均分和峰值的影响
export function runAblation(samples) {
  if (!samples || samples.length < 2) return { error: '样本不足，请先完成一次检测' };
  const base = replaySession(samples, {});
  const rows = [];

  for (const k of Object.keys(CONFIG.fusion.weights)) {
    const res = replaySession(samples, { ablateKey: k });
    const fRatio = 1 - res.ratios.awake;
    rows.push({
      key: k,
      label: INDICATOR_META[k] ? INDICATOR_META[k].label : k,
      weight: CONFIG.fusion.weights[k],
      avgScore: res.avgScore,
      peakScore: res.peakScore,
      worstLevel: res.worstLevel,
      alarms: res.alarms,
      deltaAvg: res.avgScore - base.avgScore,
      deltaPeak: res.peakScore - base.peakScore,
      fatigueRatio: fRatio,
      deltaFatigueRatio: fRatio - (1 - base.ratios.awake),
    });
  }
  rows.sort((a, b) => a.deltaAvg - b.deltaAvg);
  return { base, rows };
}

export function parseSessionCsv(text) {
  if (!text) return { error: 'CSV 内容为空' };
  const lines = text
    .replace(/^\ufeff/, '')
    .split(/\r?\n/)
    .filter((l) => l.trim().length);
  if (lines.length < 2) return { error: 'CSV 至少需要表头与一行数据' };

  const header = splitCsvLine(lines[0]).map((h) => h.trim());
  function findCol(key) {
    const def = SAMPLE_COLUMNS.find((c) => c.key === key);
    return def ? findColumn(header, def) : -1;
  }

  const tCol = findCol('t');
  if (tCol < 0) {
    return { error: '找不到时间列（时间(毫秒) / t_ms），这个文件可能不是本系统导出的会话数据' };
  }

  // 导出防公式注入可能带了前导单引号
  const getNum = (cols, i) => {
    if (i < 0 || i >= cols.length) return null;
    const raw = String(cols[i]).replace(/^'/, '').trim();
    if (raw === '') return null;
    const v = Number(raw);
    return Number.isFinite(v) ? v : null;
  };

  const col = {
    t: tCol,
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
  const lvCol = findCol('level');

  const out = [];
  let skip = 0;
  for (let i = 1; i < lines.length; i++) {
    const parts = splitCsvLine(lines[i]);
    const t = getNum(parts, col.t);
    if (t === null) {
      skip++;
      continue;
    }
    out.push({
      t,
      score: getNum(parts, col.score) ?? 0,
      raw: getNum(parts, col.raw) ?? 0,
      level: lvCol >= 0 ? parseLevelCell(parts[lvCol]) : 'awake',
      perclos: getNum(parts, col.perclos) ?? 0,
      perclosReady: col.perclosReady >= 0 ? getNum(parts, col.perclosReady) !== 0 : true,
      closure: getNum(parts, col.closure) ?? 0,
      maxClosureMs: getNum(parts, col.maxClosureMs) ?? 0,
      currentClosureMs: getNum(parts, col.currentClosureMs) ?? 0,
      blinkRate: getNum(parts, col.blinkRate) ?? 0,
      avgBlinkMs: getNum(parts, col.avgBlinkMs),
      yawnRate: getNum(parts, col.yawnRate) ?? 0,
      nodRate: getNum(parts, col.nodRate) ?? 0,
      headDevRatio: getNum(parts, col.headDevRatio) ?? 0,
      ear: getNum(parts, col.ear),
      mar: getNum(parts, col.mar),
      pitch: getNum(parts, col.pitch),
      yaw: getNum(parts, col.yaw),
      roll: getNum(parts, col.roll),
      facePresent: getNum(parts, col.facePresent) ?? 1,
      dataValid: getNum(parts, col.dataValid) ?? 1,
    });
  }

  if (!out.length) return { error: '未解析到有效数据行' };
  return { samples: out, skipped: skip, columns: header.length };
}

function calcSlope(rows) {
  if (rows.length < 2) return 0;
  const a = rows[0];
  const b = rows[rows.length - 1];
  const dx = b.value - a.value;
  if (Math.abs(dx) < 1e-9) return 0;
  return ((b.fatigueRatio - a.fatigueRatio) * 100) / dx;
}

// 相邻两点疲劳占比变动不超过 4% 视为稳定平台，取最长一段
function pickPlateau(rows) {
  const segs = [];
  let lo = 0;
  for (let i = 1; i < rows.length; i++) {
    if (Math.abs(rows[i].fatigueRatio - rows[i - 1].fatigueRatio) > 0.04) {
      if (i - lo >= 2) segs.push([lo, i - 1]);
      lo = i;
    }
  }
  if (rows.length - lo >= 2) segs.push([lo, rows.length - 1]);
  if (!segs.length) return null;

  let best = segs[0];
  for (let i = 1; i < segs.length; i++) {
    if (segs[i][1] - segs[i][0] > best[1] - best[0]) best = segs[i];
  }
  return { from: rows[best[0]].value, to: rows[best[1]].value, count: best[1] - best[0] + 1 };
}
