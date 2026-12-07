// 会话采样记录、统计汇总、结论建议与 JSON/CSV 导出
import { CONFIG } from '../config.js';
import { fmtDuration } from '../util/math.js';
import { SAMPLE_COLUMNS, LEVEL_KEY_TO_ZH } from './csv-schema.js';

const EVENT_LABEL = {
  blink: '眨眼',
  microsleep: '长时间闭眼',
  critical_closure: '危险闭眼',
  yawn: '打哈欠',
  yawn_end: '哈欠结束',
  nod: '点头',
  distraction: '注意力分散',
  face_lost: '没看到人脸',
  face_found: '重新看到人脸',
  quality_low: '画面看不清',
  quality_ok: '画面恢复正常',
  alarm: '疲劳提醒',
  recovery: '状态恢复',
  calibrated: '校准完成',
  session_start: '开始检测',
  session_end: '结束检测',
};

const LEVEL_LABELS = { awake: '清醒', mild: '轻度疲劳', moderate: '中度疲劳', severe: '重度疲劳' };

export const eventLabel = (type) => EVENT_LABEL[type] || type;

function roundNum(v, digits) {
  if (!Number.isFinite(v)) return null;
  return Number(v.toFixed(digits));
}

function meanOf(arr) {
  let acc = 0;
  for (const x of arr) acc += x;
  return acc / arr.length;
}

export class SessionRecorder {
  constructor() {
    this.reset();
  }

  // 校准结果深拷贝一份再存，免得后面改参数污染历史快照
  begin(calib, deviceInfo) {
    this.reset();
    this.startedAt = new Date();
    this.startedPerf = performance.now();
    this.calib = calib ? JSON.parse(JSON.stringify(calib)) : null;
    this.deviceInfo = deviceInfo || null;
    this.addEvent({ type: 'session_start', ts: this.startedPerf, level: 'info', message: '本次检测开始' });
  }

  end() {
    if (this.endedAt) return;
    this.endedAt = new Date();
    this.addEvent({ type: 'session_end', ts: performance.now(), level: 'info', message: '本次检测结束' });
  }

  // 按 sampleIntervalMs 节流记数值采样，不落任何图像
  sample(ind, fusion, feat) {
    const now = ind.ts;
    if (now - this._lastSampleTs < CONFIG.record.sampleIntervalMs) return;
    this._lastSampleTs = now;

    const hasFeat = Boolean(feat);
    const row = {
      t: Math.round(now - (this.startedPerf || 0)),
      score: roundNum(fusion.score, 2),
      raw: roundNum(fusion.raw, 2),
      level: fusion.level,
      perclos: roundNum(ind.perclos, 4),
      perclosReady: ind.perclosReady !== false,
      dataValid: ind.dataValid === false ? 0 : 1,
      closure: roundNum(ind.closure, 3),
      maxClosureMs: Math.round(ind.maxClosureMs),
      currentClosureMs: Math.round(ind.currentClosureMs || 0),
      blinkRate: roundNum(ind.blinkRate, 2),
      avgBlinkMs: Number.isFinite(ind.avgBlinkMs) ? Math.round(ind.avgBlinkMs) : null,
      yawnRate: roundNum(ind.yawnRate, 3),
      nodRate: roundNum(ind.nodRate, 3),
      headDevRatio: roundNum(ind.headDevRatio, 3),
      ear: hasFeat && Number.isFinite(feat.ear) ? roundNum(feat.ear, 4) : null,
      mar: hasFeat && Number.isFinite(feat.mar) ? roundNum(feat.mar, 4) : null,
      pitch: hasFeat && Number.isFinite(feat.pitch) ? roundNum(feat.pitch, 2) : null,
      yaw: hasFeat && Number.isFinite(feat.yaw) ? roundNum(feat.yaw, 2) : null,
      roll: hasFeat && Number.isFinite(feat.roll) ? roundNum(feat.roll, 2) : null,
      facePresent: ind.facePresent ? 1 : 0,
    };
    this.samples.push(row);
    this._trimSamples();
  }

  addEvent(evt) {
    // 冷却期内连续出现的同级抑制报警折叠到前一条上，避免事件表膨胀
    if (evt && evt.type === 'alarm' && evt.suppressed && this.events.length > 0) {
      const prev = this.events[this.events.length - 1];
      if (prev.type === 'alarm' && prev.alarmLevel === evt.alarmLevel) {
        prev.suppressedCount = (prev.suppressedCount || 0) + 1;
        prev.lastTs = evt.ts;
        return;
      }
    }
    this.events.push({ ...evt, wallClock: evt.wallClock || Date.now() });
    if (this.events.length > CONFIG.record.maxEvents) this.events.shift();
  }

  addEvents(batch) {
    for (const item of batch) this.addEvent(item);
  }

  /**
   * 汇总整场会话的有效时长、覆盖率与最高等级
   * 同时算前后半程趋势并生成建议文案
   */
  summary(lastInd, lastFusion, engineStats) {
    const totalMs = lastInd ? lastInd.sessionMs : 0;
    const eventCounts = countEvents(this.events);
    const levelDurs = (lastFusion && lastFusion.levelDurations) || {};
    let measuredMs = 0;
    for (const ms of Object.values(levelDurs)) measuredMs += ms;
    const unreliableMs = (lastFusion && lastFusion.unreliableMs) || 0;
    const denom = measuredMs || 1;
    const coverage = totalMs > 0 ? measuredMs / totalMs : 0;

    const validSamples = this.samples.filter((row) => row.dataValid !== 0 && row.facePresent !== 0);
    const scores = [];
    const perclosList = [];
    let maxPerclos = -Infinity;
    for (const row of validSamples) {
      if (Number.isFinite(row.score)) scores.push(row.score);
      if (Number.isFinite(row.perclos)) {
        perclosList.push(row.perclos);
        if (row.perclos > maxPerclos) maxPerclos = row.perclos;
      }
    }

    // 单个等级累计满 1.5s 才算数，免得一闪而过的抖动拉高最高等级
    const order = ['awake', 'mild', 'moderate', 'severe'];
    let worst = 'awake';
    for (let i = 0; i < order.length; i++) {
      const lv = order[i];
      if ((levelDurs[lv] || 0) > 1500) worst = lv;
    }

    // 时长超过 3s 但有效人脸覆盖不到一半，报告里直接标“数据不足”
    const insufficient = totalMs > 3000 && coverage < 0.5;
    const levelRatios = {};
    for (const [lv, ms] of Object.entries(levelDurs)) levelRatios[lv] = ms / denom;

    return {
      startedAt: this.startedAt ? this.startedAt.toISOString() : null,
      endedAt: this.endedAt ? this.endedAt.toISOString() : new Date().toISOString(),
      durationMs: totalMs,
      durationText: fmtDuration(totalMs),
      measuredMs,
      measuredText: fmtDuration(measuredMs),
      unreliableMs,
      unreliableText: fmtDuration(unreliableMs),
      coverage,
      insufficient,
      worstLevel: worst,
      worstLevelLabel: insufficient ? '数据不足' : LEVEL_LABELS[worst],
      finalLevel: lastFusion ? lastFusion.level : 'awake',
      finalLevelLabel: lastFusion ? lastFusion.levelLabel : '清醒',
      avgScore: scores.length ? meanOf(scores) : 0,
      peakScore: lastFusion ? lastFusion.peakScore : 0,
      avgPerclos: perclosList.length ? meanOf(perclosList) : 0,
      maxPerclos: perclosList.length ? maxPerclos : 0,
      levelDurations: levelDurs,
      levelRatios,
      counts: eventCounts,
      sampleCount: this.samples.length,
      validSampleCount: validSamples.length,
      calibration: this.calib,
      device: this.deviceInfo,
      engine: engineStats || null,
      trend: insufficient ? null : calcTrend(validSamples),
      advice: buildAdvice(worst, eventCounts, totalMs, lastFusion, {
        insufficient,
        coverage,
        unreliableMs,
        measuredMs,
        samples: validSamples,
        calib: this.calib,
        levelDurations: levelDurs,
      }),
    };
  }

  /** 导出完整会话 JSON（元信息、参数快照、汇总、逐点采样与事件） */
  toJSON(lastInd, lastFusion, engineStats) {
    const baseTs = this.startedPerf || 0;
    return {
      meta: {
        product: '面部多特征融合驾驶员疲劳检测系统',
        version: '1.0.0',
        exportedAt: new Date().toISOString(),
        userAgent: navigator.userAgent,
        note: '所有视频帧均在浏览器本地处理，本文件不含任何图像数据。',
      },
      config: {
        window: CONFIG.window,
        event: CONFIG.event,
        fusion: CONFIG.fusion,
        calibration: CONFIG.calibration,
      },
      summary: this.summary(lastInd, lastFusion, engineStats),
      samples: this.samples,
      events: this.events.map((ev) => ({
        type: ev.type,
        label: eventLabel(ev.type),
        tMs: Math.round(ev.ts - baseTs),
        level: ev.level || 'info',
        message: ev.message || '',
        durationMs: ev.durationMs || null,
      })),
    };
  }

  // 带 UTF-8 BOM 拼中文表头 CSV，Excel 直接双击不乱码
  toCSV() {
    const head = SAMPLE_COLUMNS.map((col) => csvCell(col.zh)).join(',');
    const lines = [head];
    for (const row of this.samples) {
      const cells = {
        t: row.t,
        score: row.score,
        raw: row.raw,
        level: LEVEL_KEY_TO_ZH[row.level] || row.level,
        perclos: row.perclos,
        perclosReady: row.perclosReady ? 1 : 0,
        closure: row.closure,
        maxClosureMs: row.maxClosureMs,
        currentClosureMs: row.currentClosureMs ?? 0,
        blinkRate: row.blinkRate,
        avgBlinkMs: row.avgBlinkMs ?? '',
        yawnRate: row.yawnRate,
        nodRate: row.nodRate,
        headDevRatio: row.headDevRatio,
        ear: row.ear ?? '',
        mar: row.mar ?? '',
        pitch: row.pitch ?? '',
        yaw: row.yaw ?? '',
        roll: row.roll ?? '',
        facePresent: row.facePresent,
        dataValid: row.dataValid ?? 1,
      };
      lines.push(SAMPLE_COLUMNS.map((col) => csvCell(cells[col.key])).join(','));
    }
    // 补 UTF-8 BOM，防止 Excel 直接打开中文乱码
    return '\ufeff' + lines.join('\r\n');
  }

  reset() {
    this.samples = [];
    this.events = [];
    this.startedAt = null;
    this.startedPerf = null;
    this.endedAt = null;
    this.calib = null;
    this.deviceInfo = null;
    this._lastSampleTs = -1e9;
  }

  // 超出 64 条再批量 splice，避免每帧搬数组
  _trimSamples() {
    const extra = this.samples.length - CONFIG.record.maxSamples;
    if (extra > 64) this.samples.splice(0, extra);
  }
}

// 防 Excel 公式注入；纯数字直接放行，免得负数前面被塞单引号
export function csvCell(value) {
  if (value == null) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'boolean') return value ? '1' : '0';
  let txt = String(value);
  if (/^-?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(txt)) return txt;
  if (/^[=+\-@\t\r]/.test(txt)) txt = "'" + txt;
  if (/[",\r\n]/.test(txt)) txt = '"' + txt.replace(/"/g, '""') + '"';
  return txt;
}

// 临时 Blob URL 触发浏览器本地下载
export function downloadFile(filename, content, mime = 'application/octet-stream') {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
  const objUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objUrl;
  link.download = filename;
  link.rel = 'noopener';
  link.target = '_blank';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  setTimeout(() => {
    if (link.parentNode) link.parentNode.removeChild(link);
  }, 0);
  // 马上 revoke 的话部分浏览器会下不下来
  setTimeout(() => URL.revokeObjectURL(objUrl), 1500);
}

let seqNo = 0;

/** 带时间戳和自增序号的文件名，连点导出不会覆盖 */
export function timestampName(prefix, ext) {
  const now = new Date();
  const zpad = (n, w = 2) => String(n).padStart(w, '0');
  const ymd = `${now.getFullYear()}${zpad(now.getMonth() + 1)}${zpad(now.getDate())}`;
  const hms = `${zpad(now.getHours())}${zpad(now.getMinutes())}${zpad(now.getSeconds())}${zpad(now.getMilliseconds(), 3)}`;
  seqNo = (seqNo % 1000) + 1;
  return `${prefix}_${ymd}_${hms}_r${zpad(seqNo, 3)}.${ext}`;
}

// 把折叠在主报警上的 suppressedCount 也算进抑制总数，避免漏计
function countEvents(events) {
  const hit = {};
  let alarmSuppressed = 0;
  for (const ev of events) {
    if (ev.type === 'alarm' && ev.suppressed) {
      alarmSuppressed += (ev.suppressedCount || 0) + 1;
      continue;
    }
    if (ev.type === 'alarm' && ev.suppressedCount) {
      alarmSuppressed += ev.suppressedCount;
    }
    hit[ev.type] = (hit[ev.type] || 0) + 1;
  }
  return {
    blink: hit.blink || 0,
    microsleep: hit.microsleep || 0,
    criticalClosure: hit.critical_closure || 0,
    yawn: hit.yawn || 0,
    nod: hit.nod || 0,
    distraction: hit.distraction || 0,
    faceLost: hit.face_lost || 0,
    qualityLow: hit.quality_low || 0,
    alarm: hit.alarm || 0,
    alarmSuppressed,
  };
}

// 按中位时刻切成前后两半，分数和 PERCLOS 同步抬升/回落才判趋势变化
function calcTrend(samples) {
  if (!samples || samples.length < 8) return null;
  const splitT = samples[Math.floor(samples.length / 2)].t;
  const first = [];
  const second = [];
  for (let i = 0; i < samples.length; i++) {
    const cur = samples[i];
    if (cur.t < splitT) first.push(cur);
    else second.push(cur);
  }
  if (first.length < 4 || second.length < 4) return null;

  const colMean = (arr, k) => meanOf(arr.map((x) => x[k]).filter(Number.isFinite));
  const scoreFirst = colMean(first, 'score');
  const scoreSecond = colMean(second, 'score');
  const perclosFirst = colMean(first, 'perclos');
  const perclosSecond = colMean(second, 'perclos');

  const deltaScore = scoreSecond - scoreFirst;
  const deltaPerclos = perclosSecond - perclosFirst;
  let direction = 'stable';
  if (deltaScore >= 5 && deltaPerclos >= 0.05) direction = 'worsening';
  else if (deltaScore <= -5 && deltaPerclos <= -0.05) direction = 'recovering';

  return {
    direction,
    firstHalfScore: roundNum(scoreFirst, 1),
    secondHalfScore: roundNum(scoreSecond, 1),
    firstHalfPerclos: roundNum(perclosFirst, 3),
    secondHalfPerclos: roundNum(perclosSecond, 3),
    splitAtMs: splitT,
  };
}

function buildAdvice(worstLevel, counts, durationMs, lastFusion, quality = {}) {
  const totalMin = durationMs / 60000;
  const out = [];
  if (!lastFusion || durationMs < 5000) {
    return ['本次检测时长过短，数据不足以形成有效结论。建议连续检测 2 分钟以上。'];
  }

  if (quality.insufficient) {
    const covPct = ((quality.coverage || 0) * 100).toFixed(0);
    out.push(
      `本次检测只有 ${covPct}% 的时间真正看到了人脸（有效 ${fmtDuration(quality.measuredMs || 0)} / ` +
        `共 ${fmtDuration(durationMs)}），不足以给出疲劳结论。`
    );
    out.push(
      '常见原因：人不在画面里、被手或物体遮挡、坐得太偏或太远、光线太暗。' +
        '请让面部完整正对摄像头，保证光照充足后重新检测。'
    );
    if (counts.faceLost > 0) out.push(`期间人脸丢失 ${counts.faceLost} 次。`);
    return out;
  }

  if (quality.unreliableMs > 3000) {
    out.push(
      `提示：其中约 ${fmtDuration(quality.unreliableMs)} 没有测到有效人脸，` +
        '这段时间未参与统计，下面的结论基于剩余的有效数据。'
    );
  }

  if (worstLevel === 'severe' || counts.criticalClosure > 0) {
    out.push('检测到重度疲劳或危险闭眼，属于高风险状态。若在实际驾驶中出现，应立即靠边停车休息 20 分钟以上。');
  } else if (worstLevel === 'moderate') {
    out.push('处于中度疲劳。建议在 15 分钟内进入服务区休息，避免继续长时间驾驶。');
  } else if (worstLevel === 'mild') {
    out.push('出现轻度疲劳征兆。建议开窗通风、调整坐姿，并留意后续状态变化。');
  } else {
    out.push('本次检测全程状态良好，未发现明显疲劳特征。');
  }

  const levelDurs = quality.levelDurations || {};
  const hitMs = levelDurs[worstLevel] || 0;
  const validMs = quality.measuredMs || 0;
  if (worstLevel !== 'awake' && hitMs > 0 && validMs > 0) {
    const share = ((hitMs / validMs) * 100).toFixed(1);
    out.push(`其中“${LEVEL_LABELS[worstLevel]}”状态累计 ${fmtDuration(hitMs)}，占有效检测时间的 ${share}%。`);
  }

  const trend = calcTrend(quality.samples);
  if (trend) {
    const toPct = (v) => (v != null ? (v * 100).toFixed(1) + '%' : '--');
    if (trend.direction === 'worsening') {
      out.push(
        `疲劳呈加重趋势：后半程平均疲劳指数 ${trend.secondHalfScore}（前半程 ${trend.firstHalfScore}），` +
          `PERCLOS 均值从 ${toPct(trend.firstHalfPerclos)} 升至 ${toPct(trend.secondHalfPerclos)}。` +
          '当前状态若持续，建议尽快安排休息，不要等下一级报警。'
      );
    } else if (trend.direction === 'recovering') {
      out.push(
        `状态在好转：平均疲劳指数从 ${trend.firstHalfScore} 回落到 ${trend.secondHalfScore}，` +
          `PERCLOS 均值从 ${toPct(trend.firstHalfPerclos)} 降至 ${toPct(trend.secondHalfPerclos)}。` +
          '但仍以本次达到过的最高等级为结论口径，不要因末段好转放松。'
      );
    } else {
      out.push(
        `全程状态稳定：前后半程平均疲劳指数 ${trend.firstHalfScore} → ${trend.secondHalfScore}，` +
          `PERCLOS 均值 ${toPct(trend.firstHalfPerclos)} → ${toPct(trend.secondHalfPerclos)}，无显著漂移。`
      );
    }
  }

  const calib = quality.calib;
  if (calib && (calib.quality === 0 || calib.skipped)) {
    out.push(
      '注意：本次判定使用通用阈值（未完成个性化标定）。' +
        '睁眼/闭眼基准未按你本人的面部特征校准，判定的置信度低于正常会话；' +
        '建议下次检测开始时保持正视镜头 5 秒以完成标定。'
    );
  }

  if (counts.yawn >= 3 && totalMin > 1) {
    out.push(`累计哈欠 ${counts.yawn} 次（约 ${(counts.yawn / totalMin).toFixed(1)} 次/分），是嗜睡的早期信号。`);
  }
  if (counts.microsleep > 0) {
    out.push(`出现 ${counts.microsleep} 次超过 0.5 秒的长时间闭眼，需高度重视。`);
  }
  if (counts.nod >= 3 && counts.nod / totalMin >= 1.5) {
    out.push(
      `记录到 ${counts.nod} 次点头动作（约 ${(counts.nod / totalMin).toFixed(1)} 次/分），可能已进入间歇性打盹。`
    );
  }
  if (counts.distraction >= 2 && counts.distraction / totalMin >= 1) {
    out.push(
      `有 ${counts.distraction} 次头部长时间偏离正前方（约 ${(counts.distraction / totalMin).toFixed(1)} 次/分），注意保持对前方道路的观察。`
    );
  }
  if (counts.faceLost >= 3) {
    out.push('人脸多次丢失，可能是坐姿偏移或光照不足，会影响检测可靠性。建议调整摄像头位置与照明。');
  }
  return out;
}
