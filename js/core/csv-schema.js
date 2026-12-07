export const LEVEL_KEY_TO_ZH = {
  awake: '清醒',
  mild: '轻度疲劳',
  moderate: '中度疲劳',
  severe: '重度疲劳',
};

export const LEVEL_ZH_TO_KEY = flipMap(LEVEL_KEY_TO_ZH);

export const TRUTH_KEY_TO_ZH = {
  normal: '正常',
  fatigue: '疲劳',
  ignore: '忽略',
  unlabeled: '未标注',
};

/** 兼容中英文等级值，认不出来就按 awake 算 */
export function parseLevelCell(raw) {
  const txt = String(raw || '').trim();
  if (!txt) return 'awake';
  if (LEVEL_ZH_TO_KEY[txt]) return LEVEL_ZH_TO_KEY[txt];
  if (LEVEL_KEY_TO_ZH[txt]) return txt;
  return 'awake';
}

// 导出写中文列头，读入同时认英文以兼容旧文件
export const SAMPLE_COLUMNS = [
  { key: 't', en: 't_ms', zh: '时间(毫秒)' },
  { key: 'score', en: 'score', zh: '疲劳指数' },
  { key: 'raw', en: 'raw_score', zh: '平滑前原始指数' },
  { key: 'level', en: 'level', zh: '疲劳等级' },
  { key: 'perclos', en: 'perclos', zh: '闭眼时间占比PERCLOS' },
  { key: 'perclosReady', en: 'perclos_ready', zh: '闭眼占比是否已就绪(1=是)' },
  { key: 'closure', en: 'closure', zh: '当前闭合程度(0-1)' },
  { key: 'maxClosureMs', en: 'max_closure_ms', zh: '窗口内最长闭眼(毫秒)' },
  { key: 'currentClosureMs', en: 'current_closure_ms', zh: '当前连续闭眼(毫秒)' },
  { key: 'blinkRate', en: 'blink_rate_per_min', zh: '眨眼频率(次每分)' },
  { key: 'avgBlinkMs', en: 'avg_blink_ms', zh: '平均眨眼时长(毫秒)' },
  { key: 'yawnRate', en: 'yawn_rate_per_min', zh: '哈欠频率(次每分)' },
  { key: 'nodRate', en: 'nod_rate_per_min', zh: '点头频率(次每分)' },
  { key: 'headDevRatio', en: 'head_dev_ratio', zh: '头部偏离前方占比' },
  { key: 'ear', en: 'ear', zh: '眼睛开合度EAR' },
  { key: 'mar', en: 'mar', zh: '嘴巴张开度MAR' },
  { key: 'pitch', en: 'pitch_deg', zh: '抬头低头角(度)' },
  { key: 'yaw', en: 'yaw_deg', zh: '左右转头角(度)' },
  { key: 'roll', en: 'roll_deg', zh: '头部倾斜角(度)' },
  { key: 'facePresent', en: 'face_present', zh: '是否检测到人脸(1=是)' },
  { key: 'dataValid', en: 'data_valid', zh: '数据是否有效(1=是)' },
];

export const EVAL_SAMPLE_COLUMNS = [
  { key: 'tSec', en: 't_sec', zh: '视频时间(秒)' },
  { key: 'truth', en: 'truth_label', zh: '人工标注' },
  { key: 'pred', en: 'pred_level', zh: '系统判定等级' },
  { key: 'score', en: 'score', zh: '疲劳指数' },
  { key: 'raw', en: 'raw_score', zh: '平滑前原始指数' },
  { key: 'perclos', en: 'perclos', zh: '闭眼时间占比PERCLOS' },
  { key: 'perclosReady', en: 'perclos_ready', zh: '闭眼占比是否已就绪(1=是)' },
  { key: 'maxClosureMs', en: 'max_closure_ms', zh: '窗口内最长闭眼(毫秒)' },
  { key: 'currentClosureMs', en: 'current_closure_ms', zh: '当前连续闭眼(毫秒)' },
  { key: 'blinkRate', en: 'blink_rate_per_min', zh: '眨眼频率(次每分)' },
  { key: 'avgBlinkMs', en: 'avg_blink_ms', zh: '平均眨眼时长(毫秒)' },
  { key: 'yawnRate', en: 'yawn_rate_per_min', zh: '哈欠频率(次每分)' },
  { key: 'nodRate', en: 'nod_rate_per_min', zh: '点头频率(次每分)' },
  { key: 'headDevRatio', en: 'head_dev_ratio', zh: '头部偏离前方占比' },
  { key: 'ear', en: 'ear', zh: '眼睛开合度EAR' },
  { key: 'mar', en: 'mar', zh: '嘴巴张开度MAR' },
  { key: 'pitch', en: 'pitch_deg', zh: '抬头低头角(度)' },
  { key: 'yaw', en: 'yaw_deg', zh: '左右转头角(度)' },
  { key: 'facePresent', en: 'face_present', zh: '是否检测到人脸(1=是)' },
  { key: 'dataValid', en: 'data_valid', zh: '数据是否有效(1=是)' },
];

// 先找中文列头，找不到再回退查旧版英文名
export function findColumn(header, col) {
  const pos = header.indexOf(col.zh);
  if (pos >= 0) return pos;
  return header.indexOf(col.en);
}

/** @returns {Record<string, string>} */
function flipMap(obj) {
  /** @type {Record<string, string>} */
  const inv = {};
  for (const k of Object.keys(obj)) {
    inv[obj[k]] = k;
  }
  return inv;
}
