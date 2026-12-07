export const MAX_HISTORY = 10;
// 历史遗留，key 别改
export const HISTORY_KEY = 'fatigue.history.v1';

export function loadHistory(storage = globalThis.localStorage) {
  try {
    const raw = storage && storage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter((it) => it && typeof it === 'object' && typeof it.endedAt === 'string');
  } catch {
    return [];
  }
}

export function pushHistory(entry, storage = globalThis.localStorage) {
  try {
    const list = loadHistory(storage);
    list.unshift(entry);
    const ret = list.slice(0, MAX_HISTORY);
    storage.setItem(HISTORY_KEY, JSON.stringify(ret));
    return ret;
  } catch {
    return loadHistory(storage);
  }
}

export function clearHistory(storage = globalThis.localStorage) {
  try {
    storage.removeItem(HISTORY_KEY);
  } catch {
    // 隐私模式之类删不掉就算了
  }
}

export function summaryToEntry(summary) {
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
    simulated: !!(summary.engine && summary.engine.delegate === '模拟'),
  };
}

function roundN(v, scale) {
  return Math.round((v || 0) * scale) / scale;
}
