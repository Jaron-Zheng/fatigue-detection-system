import { setText, setStyle, setAttr, el, clear } from '../util/dom.js';
import { fmt, fmtDuration, clamp } from '../util/math.js';
import { INDICATOR_META } from '../core/fusion.js';
import { CONFIG } from '../config.js';

const lvColor = {
  awake: 'var(--lv-awake)',
  mild: 'var(--lv-mild)',
  moderate: 'var(--lv-moderate)',
  severe: 'var(--lv-severe)',
};

export class Dashboard {
  constructor() {
    this.q = {};
    this.lastHud = 0;
    this.lastMetric = 0;
    this.contribRows = null;

    const ids = [
      'navDot', 'navStatusText',
      'hudEar', 'hudMar', 'hudClosure', 'hudPitch', 'hudYaw', 'hudRoll', 'hud',
      'stageDot', 'stageLevel', 'stageFps', 'stageFaceText', 'stagePill',
      'stageQuality', 'stageQualityText',
      'gaugeBar', 'gaugeNum', 'levelChip', 'levelText', 'scoreReason',
      'metaDuration', 'metaPeak', 'metaAvg',
      'vPerclos', 'sPerclos', 'kPerclos', 'mPerclos',
      'vClosure', 'sClosure', 'kClosure', 'mClosure',
      'vBlink', 'sBlink', 'kBlink', 'mBlink',
      'vBlinkDur', 'sBlinkDur', 'kBlinkDur', 'mBlinkDur',
      'vYawn', 'sYawn', 'kYawn', 'mYawn',
      'vNod', 'sNod', 'kNod', 'mNod',
      'vHeadDev', 'sHeadDev', 'kHeadDev', 'mHeadDev',
      'vMicro', 'sMicro', 'kMicro', 'mMicro',
      'contribList', 'fusionSum',
      'calibQuality', 'cbEarBase', 'cbEarClose', 'cbMarOpen', 'cbPose', 'cbInfer',
    ];
    for (const id of ids) this.q[id] = document.getElementById(id);
  }

  setStatus(text, color = 'var(--text-quaternary)', pulse = false) {
    setText(this.q.navStatusText, text);
    const dot = this.q.navDot;
    if (!dot) return;
    setStyle(dot, 'background', color);
    dot.classList.toggle('dot-pulse', pulse);
  }

  updateHud(feat, ind, fps, now) {
    if (now - this.lastHud < 66) return;
    this.lastHud = now;

    const q = this.q;
    setText(q.hudEar, fmt(feat && feat.ear, 3));
    setText(q.hudMar, fmt(feat && feat.mar, 3));
    setText(q.hudClosure, ind ? fmt(ind.closure * 100, 0) + '%' : '--');
    setText(q.hudPitch, feat && Number.isFinite(feat.pitch) ? fmt(feat.pitch, 1) + '°' : '--');
    setText(q.hudYaw, feat && Number.isFinite(feat.yaw) ? fmt(feat.yaw, 1) + '°' : '--');
    setText(q.hudRoll, feat && Number.isFinite(feat.roll) ? fmt(feat.roll, 1) + '°' : '--');
    setText(q.stageFps, Number.isFinite(fps) ? `${fps.toFixed(0)} FPS` : '-- FPS');
  }

  setFaceState(present, lostMs = 0) {
    const node = this.q.stageFaceText;
    if (present) {
      setText(node, '人脸已锁定');
      setStyle(node, 'color', 'var(--ok)');
    } else {
      setText(node, lostMs > 1500 ? '未检测到人脸' : '搜索人脸…');
      setStyle(node, 'color', 'var(--warn)');
    }
  }

  setQualityState(ind) {
    const pill = this.q.stageQuality;
    const txt = this.q.stageQualityText;
    if (!pill || !txt) return;

    // 丢脸直接藏胶囊，免得一直挂着丢脸前留下的质量提示
    if (ind.facePresent === false) {
      if (!pill.hidden) {
        pill.hidden = true;
        setText(txt, '');
      }
      return;
    }

    const fq = ind.quality || { valid: true, reasons: [] };
    const lt = ind.lighting || { valid: true, label: '' };
    let msg = null;
    let clr = 'var(--warn)';

    if (ind.dataValid === false && fq.reasons && fq.reasons.length) {
      msg = fq.reasons[0];
      clr = 'var(--danger)';
    } else if (!lt.valid && lt.label) {
      msg = lt.label;
    } else if (ind.perclosReady === false && ind.facePresent) {
      msg = `正在积累数据 ${((ind.perclosObservedMs || 0) / 1000).toFixed(0)} 秒`;
      clr = 'var(--accent)';
    }

    if (msg) {
      pill.hidden = false;
      setText(txt, msg);
      setStyle(txt, 'color', clr);
    } else if (!pill.hidden) {
      pill.hidden = true;
      setText(txt, '');
    }
  }

  updateScore(fusion, ind, reason) {
    const q = this.q;
    const bad = fusion.unreliable === true;
    const clr = bad ? 'var(--text-quaternary)' : lvColor[fusion.level];
    const lvKey = bad ? 'unknown' : fusion.level;
    const lvTxt = bad ? '无法评估' : fusion.levelLabel;

    setText(q.gaugeNum, bad ? '--' : Math.round(fusion.score));
    const frac = bad ? 0 : clamp(fusion.score / 100, 0, 1);
    setStyle(q.gaugeBar, 'stroke-dashoffset', (2 * Math.PI * 50 * (1 - frac)).toFixed(2));
    setStyle(q.gaugeBar, 'stroke', clr);

    setAttr(q.levelChip, 'data-level', lvKey);
    setText(q.levelText, lvTxt);
    setText(q.scoreReason, reason);

    setAttr(q.stagePill, 'data-level', lvKey);
    setText(q.stageLevel, lvTxt);
    setStyle(q.stageDot, 'background', clr);

    const noScore = !fusion.scoreCount;
    setText(q.metaDuration, fmtDuration(ind.sessionMs));
    setText(q.metaPeak, noScore ? '--' : Math.round(fusion.peakScore));
    setText(q.metaAvg, noScore ? '--' : fusion.avgScore.toFixed(1));
  }

  updateMetrics(ind, fusion, now) {
    if (now - this.lastMetric < 160) return;
    this.lastMetric = now;

    const q = this.q;
    const mu = fusion.memberships;

    setText(q.vPerclos, (ind.perclos * 100).toFixed(1));
    let st = markRange(q.mPerclos, ind.perclos, 0.15, 0.30);
    setText(q.sPerclos, addHighTag(st, `最近 ${CONFIG.window.perclosSec} 秒`));
    paintBar(q.kPerclos, mu.perclos, st);

    setText(q.vClosure, (ind.currentClosureMs / 1000).toFixed(2));
    setText(q.sClosure, ind.eyeState === 'closed' ? '闭眼中' : `最长 ${(ind.maxClosureMs / 1000).toFixed(2)} 秒`);
    st = markRange(q.mClosure, ind.currentClosureMs, 500, CONFIG.event.criticalClosureMs);
    paintBar(q.kClosure, mu.closureDur, st);

    setText(q.vBlink, ind.blinkRate.toFixed(1));
    let blinkTip;
    if (ind.observedMs < 15000) blinkTip = '统计中…';
    else if (ind.blinkRate < 12) blinkTip = '低于正常区间，危险升高';
    else if (ind.blinkRate > 22) blinkTip = '高于正常区间（疲劳早期代偿）';
    else blinkTip = '正常区间 12–22';
    setText(q.sBlink, blinkTip);
    paintBar(q.kBlink, mu.blinkRate, markMu(q.mBlink, mu.blinkRate));

    const hasDur = Number.isFinite(ind.avgBlinkMs);
    setText(q.vBlinkDur, hasDur ? ind.avgBlinkMs.toFixed(0) : '--');
    setText(q.sBlinkDur, hasDur && ind.avgBlinkMs > 200 ? '偏长，危险升高' : '清醒约 100–200');
    paintBar(q.kBlinkDur, mu.blinkDur, markMu(q.mBlinkDur, mu.blinkDur));

    setText(q.vYawn, ind.totals.yawn);
    st = markMu(q.mYawn, mu.yawn);
    setText(q.sYawn, addHighTag(st, `${ind.yawnRate.toFixed(1)} 次/分`));
    paintBar(q.kYawn, mu.yawn, st);

    setText(q.vNod, ind.totals.nod);
    st = markMu(q.mNod, mu.nod);
    setText(q.sNod, addHighTag(st, `${ind.nodRate.toFixed(1)} 次/分`));
    paintBar(q.kNod, mu.nod, st);

    setText(q.vHeadDev, (ind.headDevRatio * 100).toFixed(1));
    st = markMu(q.mHeadDev, mu.headDev);
    const headTxt = ind.headDeviateMs > 0 ? `已偏离 ${(ind.headDeviateMs / 1000).toFixed(1)} 秒` : '头部朝向前方';
    setText(q.sHeadDev, addHighTag(st, headTxt));
    paintBar(q.kHeadDev, mu.headDev, st);

    const longCnt = ind.totals.microsleep + ind.totals.criticalClosure;
    setText(q.vMicro, longCnt);
    st = markRange(q.mMicro, longCnt, 1, 3);
    const microTxt = ind.totals.criticalClosure > 0 ? `其中 ${ind.totals.criticalClosure} 次危险闭眼` : '单次超过 0.5 秒';
    setText(q.sMicro, addHighTag(st, microTxt));
    paintBar(q.kMicro, clamp(longCnt / 5, 0, 1), st);

    this._syncContrib(fusion);
  }

  // 贡献度列表只首次创建 DOM，后面原地改宽度和分数
  _syncContrib(fusion) {
    const box = this.q.contribList;
    if (!box) return;

    const keys = Object.keys(INDICATOR_META);
    if (!this.contribRows) {
      clear(box);
      this.contribRows = {};
      keys.forEach((k) => {
        const meta = INDICATOR_META[k];
        const fill = el('div.contrib-fill', { style: { width: '0%' } });
        const val = el('div.contrib-val', { text: '0.0' });
        box.appendChild(
          el('div.contrib', { title: meta.desc }, [
            el('div.contrib-name', { text: meta.label }),
            el('div.contrib-track', {}, [fill]),
            val,
          ])
        );
        this.contribRows[k] = { fill, val };
      });
    }

    let sum = 0;
    for (const k of keys) {
      const it = fusion.contributions[k];
      if (!it) continue;
      const row = this.contribRows[k];
      const maxPts = it.weight * 100;
      const pct = maxPts > 0 ? clamp((it.points / maxPts) * 100, 0, 100) : 0;
      setStyle(row.fill, 'width', pct.toFixed(1) + '%');
      setText(row.val, `${it.points.toFixed(1)} / ${maxPts.toFixed(0)}`);
      sum += it.points;
    }
    setText(this.q.fusionSum, `合计 ${sum.toFixed(1)} 分`);
  }

  updateCalibration(calib, engine) {
    if (!calib) return;
    const q = this.q;

    if (q.calibQuality) {
      setText(q.calibQuality, calib.skipped ? '未测个人基准' : `校准质量 ${calib.qualityLabel}`);
      q.calibQuality.className = 'badge ' + (!calib.skipped && calib.quality > 0.5 ? 'badge-ok' : 'badge-warn');
    }

    setText(q.cbEarBase, fmt(calib.earBaseline, 4));
    setText(q.cbEarClose, fmt(calib.earCloseThresh, 4));
    setText(q.cbMarOpen, fmt(calib.marOpenThresh, 3));
    setText(q.cbPose, `${fmt(calib.pitch0, 1)}° / ${fmt(calib.yaw0, 1)}° / ${fmt(calib.roll0, 1)}°`);
    if (engine) setText(q.cbInfer, `${engine.avgMs.toFixed(1)} 毫秒 · ${engine.delegate}`);
  }

  updateEngineInfo(engine) {
    if (engine) setText(this.q.cbInfer, `${engine.avgMs.toFixed(1)} 毫秒 · ${engine.delegate}`);
  }
}

function paintBar(node, mu, st = 'normal') {
  if (!node) return;
  const pct = clamp((mu || 0) * 100, 0, 100);
  setStyle(node, 'width', pct.toFixed(1) + '%');
  const bg = st === 'danger' ? 'var(--danger)' : st === 'caution' ? 'var(--caution)' : 'var(--accent)';
  setStyle(node, 'background', bg);
  setAttr(node, 'title', `当前值相对预警阈值的位置：${pct.toFixed(0)}%`);
}

function markRange(card, val, warnAt, dangerAt) {
  if (!card) return 'normal';
  const st = val >= dangerAt ? 'danger' : val >= warnAt ? 'caution' : 'normal';
  setAttr(card, 'data-state', st);
  return st;
}

function markMu(card, mu) {
  if (!card) return 'normal';
  const st = mu > 0.66 ? 'danger' : mu > 0.33 ? 'caution' : 'normal';
  setAttr(card, 'data-state', st);
  return st;
}

const addHighTag = (st, label) => (st === 'normal' ? label : `${label} · ↑ 偏高`);
