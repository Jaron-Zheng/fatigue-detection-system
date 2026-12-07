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
  return Number.isFinite(v) ? Number(v.toFixed(digits)) : null;
}

function meanOf(arr) {
  let sum = 0;
  for (let i = 0; i < arr.length; i++) sum += arr[i];
  return sum / arr.length;
}

export class SessionRecorder {
  constructor() {
    this.reset();
  }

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

  sample(ind, fusion, feat) {
    const ts = ind.ts;
    if (ts - this._lastSampleTs < CONFIG.record.sampleIntervalMs) return;
    this._lastSampleTs = ts;

    this.samples.push({
      t: Math.round(ts - (this.startedPerf || 0)),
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
      ear: feat && Number.isFinite(feat.ear) ? roundNum(feat.ear, 4) : null,
      mar: feat && Number.isFinite(feat.mar) ? roundNum(feat.mar, 4) : null,
      pitch: feat && Number.isFinite(feat.pitch) ? roundNum(feat.pitch, 2) : null,
      yaw: feat && Number.isFinite(feat.yaw) ? roundNum(feat.yaw, 2) : null,
      roll: feat && Number.isFinite(feat.roll) ? roundNum(feat.roll, 2) : null,
      facePresent: ind.facePresent ? 1 : 0,
    });
    this._trimSamples();
  }

  addEvent(evt) {
    this.events.push({ ...evt, wallClock: evt.wallClock || Date.now() });
    if (this.events.length > CONFIG.record.maxEvents) this.events.shift();
  }

  addEvents(batch) {
    for (let i = 0; i < batch.length; i++) this.addEvent(batch[i]);
  }

  summary(lastInd, lastFusion, engineStats) {
    const durMs = lastInd ? lastInd.sessionMs : 0;
    const cnts = countEvents(this.events);
    const byLv = (lastFusion && lastFusion.levelDurations) || {};
    let measuredMs = 0;
    for (const v of Object.values(byLv)) measuredMs += v;
    const unrlMs = (lastFusion && lastFusion.unreliableMs) || 0;
    const den = measuredMs || 1;
    const cov = durMs > 0 ? measuredMs / durMs : 0;

    const validList = this.samples.filter((s) => s.dataValid !== 0 && s.facePresent !== 0);
    const scores = [];
    const percs = [];
    let maxP = -Infinity;
    for (let i = 0; i < validList.length; i++) {
      const s = validList[i];
      if (Number.isFinite(s.score)) scores.push(s.score);
      if (Number.isFinite(s.perclos)) {
        percs.push(s.perclos);
        if (s.perclos > maxP) maxP = s.perclos;
      }
    }

    // 某等级累计超过 1.5s 才算真达到，避免瞬时抖动顶高结论
    let worst = 'awake';
    for (const lv of ['awake', 'mild', 'moderate', 'severe']) {
      if ((byLv[lv] || 0) > 1500) worst = lv;
    }

    const insufficient = durMs > 3000 && cov < 0.5;
    const ratios = {};
    for (const [lv, ms] of Object.entries(byLv)) ratios[lv] = ms / den;

    return {
      startedAt: this.startedAt ? this.startedAt.toISOString() : null,
      endedAt: this.endedAt ? this.endedAt.toISOString() : new Date().toISOString(),
      durationMs: durMs,
      durationText: fmtDuration(durMs),
      measuredMs,
      measuredText: fmtDuration(measuredMs),
      unreliableMs: unrlMs,
      unreliableText: fmtDuration(unrlMs),
      coverage: cov,
      insufficient,
      worstLevel: worst,
      worstLevelLabel: insufficient ? '数据不足' : LEVEL_LABELS[worst],
      finalLevel: lastFusion ? lastFusion.level : 'awake',
      finalLevelLabel: lastFusion ? lastFusion.levelLabel : '清醒',
      avgScore: scores.length ? meanOf(scores) : 0,
      peakScore: lastFusion ? lastFusion.peakScore : 0,
      avgPerclos: percs.length ? meanOf(percs) : 0,
      maxPerclos: percs.length ? maxP : 0,
      levelDurations: byLv,
      levelRatios: ratios,
      counts: cnts,
      sampleCount: this.samples.length,
      validSampleCount: validList.length,
      calibration: this.calib,
      device: this.deviceInfo,
      engine: engineStats || null,
      trend: insufficient ? null : calcTrend(validList),
      advice: buildAdvice(worst, cnts, durMs, lastFusion, {
        insufficient,
        coverage: cov,
        unreliableMs: unrlMs,
        measuredMs,
        samples: validList,
        calib: this.calib,
        levelDurations: byLv,
      }),
    };
  }

  toJSON(lastInd, lastFusion, engineStats) {
    const t0 = this.startedPerf || 0;
    return {
      meta: {
        product: '基于面部多特征融合的 Web 端驾驶员疲劳检测系统',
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
      events: this.events.map((e) => ({
        type: e.type,
        label: eventLabel(e.type),
        tMs: Math.round(e.ts - t0),
        level: e.level || 'info',
        message: e.message || '',
        durationMs: e.durationMs || null,
      })),
    };
  }

  toCSV() {
    const rows = [SAMPLE_COLUMNS.map((c) => csvCell(c.zh)).join(',')];
    for (let i = 0; i < this.samples.length; i++) {
      const s = this.samples[i];
      const map = {
        t: s.t,
        score: s.score,
        raw: s.raw,
        level: LEVEL_KEY_TO_ZH[s.level] || s.level,
        perclos: s.perclos,
        perclosReady: s.perclosReady ? 1 : 0,
        closure: s.closure,
        maxClosureMs: s.maxClosureMs,
        currentClosureMs: s.currentClosureMs ?? 0,
        blinkRate: s.blinkRate,
        avgBlinkMs: s.avgBlinkMs ?? '',
        yawnRate: s.yawnRate,
        nodRate: s.nodRate,
        headDevRatio: s.headDevRatio,
        ear: s.ear ?? '',
        mar: s.mar ?? '',
        pitch: s.pitch ?? '',
        yaw: s.yaw ?? '',
        roll: s.roll ?? '',
        facePresent: s.facePresent,
        dataValid: s.dataValid ?? 1,
      };
      rows.push(SAMPLE_COLUMNS.map((c) => csvCell(map[c.key])).join(','));
    }
    // 加 BOM，不然 Excel 打开 UTF-8 中文全是乱码
    return '\ufeff' + rows.join('\r\n');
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

  // 多攒 64 条再一次性 splice，省得每次都搬数组
  _trimSamples() {
    const over = this.samples.length - CONFIG.record.maxSamples;
    if (over > 64) this.samples.splice(0, over);
  }
}

// 防公式注入，纯数字放过免得负数被改成文本
export function csvCell(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'boolean') return value ? '1' : '0';
  let str = String(value);
  if (/^-?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(str)) return str;
  if (/^[=+\-@\t\r]/.test(str)) str = "'" + str;
  if (/[",\r\n]/.test(str)) str = '"' + str.replace(/"/g, '""') + '"';
  return str;
}

export function downloadFile(filename, content, mime = 'application/octet-stream') {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const el = document.createElement('a');
  el.href = url;
  el.download = filename;
  el.rel = 'noopener';
  el.target = '_blank';
  el.style.display = 'none';
  document.body.appendChild(el);
  el.click();
  setTimeout(() => {
    if (el.parentNode) el.parentNode.removeChild(el);
  }, 0);
  // 立刻 revoke 有些浏览器会下载失败
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

let seqNo = 0;

export function timestampName(prefix, ext) {
  const d = new Date();
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  const ms = pad(d.getMilliseconds(), 3);
  seqNo = (seqNo % 1000) + 1;
  return `${prefix}_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}${ms}_r${pad(seqNo, 3)}.${ext}`;
}

function countEvents(events) {
  const map = {};
  for (let i = 0; i < events.length; i++) {
    const t = events[i].type;
    map[t] = (map[t] || 0) + 1;
  }
  return {
    blink: map.blink || 0,
    microsleep: map.microsleep || 0,
    criticalClosure: map.critical_closure || 0,
    yawn: map.yawn || 0,
    nod: map.nod || 0,
    distraction: map.distraction || 0,
    faceLost: map.face_lost || 0,
    qualityLow: map.quality_low || 0,
    alarm: map.alarm || 0,
  };
}

function calcTrend(samples) {
  if (!samples || samples.length < 8) return null;
  const midT = samples[Math.floor(samples.length / 2)].t;
  const partA = [];
  const partB = [];
  for (const s of samples) {
    if (s.t < midT) partA.push(s);
    else partB.push(s);
  }
  if (partA.length < 4 || partB.length < 4) return null;

  const avgField = (arr, k) => meanOf(arr.map((x) => x[k]).filter(Number.isFinite));
  const sA = avgField(partA, 'score');
  const sB = avgField(partB, 'score');
  const pA = avgField(partA, 'perclos');
  const pB = avgField(partB, 'perclos');

  let dir = 'stable';
  if (sB - sA >= 5 && pB - pA >= 0.05) dir = 'worsening';
  else if (sB - sA <= -5 && pB - pA <= -0.05) dir = 'recovering';

  return {
    direction: dir,
    firstHalfScore: roundNum(sA, 1),
    secondHalfScore: roundNum(sB, 1),
    firstHalfPerclos: roundNum(pA, 3),
    secondHalfPerclos: roundNum(pB, 3),
    splitAtMs: midT,
  };
}

function buildAdvice(worstLevel, counts, durationMs, lastFusion, quality = {}) {
  const mins = durationMs / 60000;
  const tips = [];
  if (!lastFusion || durationMs < 5000) {
    return ['本次检测时长过短，数据不足以形成有效结论。建议连续检测 2 分钟以上。'];
  }

  if (quality.insufficient) {
    const covStr = ((quality.coverage || 0) * 100).toFixed(0);
    tips.push(
      `本次检测只有 ${covStr}% 的时间真正看到了人脸（有效 ${fmtDuration(quality.measuredMs || 0)} / ` +
        `共 ${fmtDuration(durationMs)}），不足以给出疲劳结论。`,
    );
    tips.push(
      '常见原因：人不在画面里、被手或物体遮挡、坐得太偏或太远、光线太暗。' +
        '请让面部完整正对摄像头，保证光照充足后重新检测。',
    );
    if (counts.faceLost > 0) tips.push(`期间人脸丢失 ${counts.faceLost} 次。`);
    return tips;
  }

  if (quality.unreliableMs > 3000) {
    tips.push(
      `提示：其中约 ${fmtDuration(quality.unreliableMs)} 没有测到有效人脸，` +
        `这段时间未参与统计，下面的结论基于剩余的有效数据。`,
    );
  }

  if (worstLevel === 'severe' || counts.criticalClosure > 0) {
    tips.push('检测到重度疲劳或危险闭眼，属于高风险状态。若在实际驾驶中出现，应立即靠边停车休息 20 分钟以上。');
  } else if (worstLevel === 'moderate') {
    tips.push('处于中度疲劳。建议在 15 分钟内进入服务区休息，避免继续长时间驾驶。');
  } else if (worstLevel === 'mild') {
    tips.push('出现轻度疲劳征兆。建议开窗通风、调整坐姿，并留意后续状态变化。');
  } else {
    tips.push('本次检测全程状态良好，未发现明显疲劳特征。');
  }

  const durMap = quality.levelDurations || {};
  const lvMs = durMap[worstLevel] || 0;
  const effMs = quality.measuredMs || 0;
  if (worstLevel !== 'awake' && lvMs > 0 && effMs > 0) {
    const pctStr = ((lvMs / effMs) * 100).toFixed(1);
    tips.push(`其中「${LEVEL_LABELS[worstLevel]}」状态累计 ${fmtDuration(lvMs)}，占有效检测时间的 ${pctStr}%。`);
  }

  const tr = calcTrend(quality.samples);
  if (tr) {
    const fmtP = (v) => (v != null ? (v * 100).toFixed(1) + '%' : '--');
    if (tr.direction === 'worsening') {
      tips.push(
        `疲劳呈加重趋势：后半程平均疲劳指数 ${tr.secondHalfScore}（前半程 ${tr.firstHalfScore}），` +
          `PERCLOS 均值从 ${fmtP(tr.firstHalfPerclos)} 升至 ${fmtP(tr.secondHalfPerclos)}。` +
          '当前状态若持续，建议尽快安排休息，不要等下一级报警。',
      );
    } else if (tr.direction === 'recovering') {
      tips.push(
        `状态在好转：平均疲劳指数从 ${tr.firstHalfScore} 回落到 ${tr.secondHalfScore}，` +
          `PERCLOS 均值从 ${fmtP(tr.firstHalfPerclos)} 降至 ${fmtP(tr.secondHalfPerclos)}。` +
          '但仍以本次达到过的最高等级为结论口径，不要因末段好转放松。',
      );
    } else {
      tips.push(
        `全程状态稳定：前后半程平均疲劳指数 ${tr.firstHalfScore} → ${tr.secondHalfScore}，` +
          `PERCLOS 均值 ${fmtP(tr.firstHalfPerclos)} → ${fmtP(tr.secondHalfPerclos)}，无显著漂移。`,
      );
    }
  }

  const cal = quality.calib;
  if (cal && (cal.quality === 0 || cal.skipped)) {
    tips.push(
      '注意：本次判定使用通用阈值（未完成个性化标定）。' +
        '睁眼/闭眼基准未按你本人的面部特征校准，判定的置信度低于正常会话；' +
        '建议下次检测开始时保持正视镜头 5 秒以完成标定。',
    );
  }

  if (counts.yawn >= 3 && mins > 1) {
    tips.push(`累计哈欠 ${counts.yawn} 次（约 ${(counts.yawn / mins).toFixed(1)} 次/分），是嗜睡的早期信号。`);
  }
  if (counts.microsleep > 0) {
    tips.push(`出现 ${counts.microsleep} 次超过 0.5 秒的长时间闭眼，需高度重视。`);
  }
  if (counts.nod >= 3 && counts.nod / mins >= 1.5) {
    tips.push(
      `记录到 ${counts.nod} 次点头动作（约 ${(counts.nod / mins).toFixed(1)} 次/分），可能已进入间歇性打盹。`,
    );
  }
  if (counts.distraction >= 2 && counts.distraction / mins >= 1) {
    tips.push(
      `有 ${counts.distraction} 次头部长时间偏离正前方（约 ${(counts.distraction / mins).toFixed(1)} 次/分），注意保持对前方道路的观察。`,
    );
  }
  if (counts.faceLost >= 3) {
    tips.push('人脸多次丢失，可能是坐姿偏移或光照不足，会影响检测可靠性。建议调整摄像头位置与照明。');
  }
  return tips;
}
