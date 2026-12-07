// 最近 10 次会话摘要的 localStorage 读写，仅存文字指标不含逐帧数据
export const MAX_HISTORY = 10;
// 老版本就在用的 key，别动
export const HISTORY_KEY = 'fatigue.history.v1';

export function loadHistory(storage = globalThis.localStorage) {
  try {
    const str = storage && storage.getItem(HISTORY_KEY);
    if (!str) return [];
    const parsed = JSON.parse(str);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((row) => row && typeof row === 'object' && typeof row.endedAt === 'string');
  } catch {
    return [];
  }
}

// 新记录塞到队头，超了 MAX_HISTORY 就截掉尾巴
export function pushHistory(entry, storage = globalThis.localStorage) {
  try {
    const cur = loadHistory(storage);
    const next = [entry, ...cur].slice(0, MAX_HISTORY);
    storage.setItem(HISTORY_KEY, JSON.stringify(next));
    return next;
  } catch {
    return loadHistory(storage);
  }
}

export function clearHistory(storage = globalThis.localStorage) {
  try {
    storage.removeItem(HISTORY_KEY);
  } catch {
    // 无痕模式删不掉直接跳过
  }
}

/** 从完整会话 summary 抽轻量历史条目，分数留一位小数 */
export function summaryToEntry(summary) {
  const isSim = !!(summary.engine && summary.engine.delegate === '模拟');
  return {
    endedAt: summary.endedAt || new Date().toISOString(),
    durationMs: summary.durationMs || 0,
    worstLevel: summary.worstLevel || 'awake',
    worstLevelLabel: summary.worstLevelLabel || '清醒',
    finalLevelLabel: summary.finalLevelLabel || '清醒',
    avgScore: roundN(summary.avgScore, 10),
    peakScore: roundN(summary.peakScore, 10),
    coverage: roundN(summary.coverage, 100),
    insufficient: !!summary.insufficient,
    measuredMs: summary.measuredMs || 0,
    unreliableMs: summary.unreliableMs || 0,
    levelDurations: summary.levelDurations || {},
    counts: summary.counts || {},
    simulated: isSim,
  };
}

function roundN(v, scale) {
  const val = v || 0;
  return Math.round(val * scale) / scale;
}
