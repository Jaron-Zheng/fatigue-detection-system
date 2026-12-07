// 实时工作台仪表盘：负责环形表盘、HUD 原始读数、指标卡与贡献明细条更新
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
      'navDot',
      'navStatusText',
      'hudEar',
      'hudMar',
      'hudClosure',
      'hudPitch',
      'hudYaw',
      'hudRoll',
      'hud',
      'stageDot',
      'stageLevel',
      'stageFps',
      'stageFaceText',
      'stagePill',
      'stageQuality',
      'stageQualityText',
      'gaugeBar',
      'gaugeNum',
      'levelChip',
      'levelText',
      'scoreReason',
      'metaDuration',
      'metaPeak',
      'metaAvg',
      'vPerclos',
      'sPerclos',
      'kPerclos',
      'mPerclos',
      'vClosure',
      'sClosure',
      'kClosure',
      'mClosure',
      'vBlink',
      'sBlink',
      'kBlink',
      'mBlink',
      'vBlinkDur',
      'sBlinkDur',
      'kBlinkDur',
      'mBlinkDur',
      'vYawn',
      'sYawn',
      'kYawn',
      'mYawn',
      'vNod',
      'sNod',
      'kNod',
      'mNod',
      'vHeadDev',
      'sHeadDev',
      'kHeadDev',
      'mHeadDev',
      'vMicro',
      'sMicro',
      'kMicro',
      'mMicro',
      'contribList',
      'fusionSum',
      'calibQuality',
      'cbEarBase',
      'cbEarClose',
      'cbMarOpen',
      'cbPose',
      'cbInfer',
    ];
    ids.forEach((id) => {
      this.q[id] = document.getElementById(id);
    });
  }

  setStatus(text, color = 'var(--text-quaternary)', pulse = false) {
    setText(this.q.navStatusText, text);
    const dot = this.q.navDot;
    if (!dot) return;
    setStyle(dot, 'background', color);
    dot.classList.toggle('dot-pulse', pulse);
  }

  // HUD 约 15fps、指标卡约 6fps 分开节流，免得每帧都狂改 DOM
  updateHud(feat, ind, fps, now) {
    if (now - this.lastHud < 66) return;
    this.lastHud = now;

    const dom = this.q;
    setText(dom.hudEar, fmt(feat && feat.ear, 3));
    setText(dom.hudMar, fmt(feat && feat.mar, 3));
    setText(dom.hudClosure, ind ? fmt(ind.closure * 100, 0) + '%' : '--');
    setText(dom.hudPitch, feat && Number.isFinite(feat.pitch) ? fmt(feat.pitch, 1) + '°' : '--');
    setText(dom.hudYaw, feat && Number.isFinite(feat.yaw) ? fmt(feat.yaw, 1) + '°' : '--');
    setText(dom.hudRoll, feat && Number.isFinite(feat.roll) ? fmt(feat.roll, 1) + '°' : '--');
    const fpsTxt = Number.isFinite(fps) ? `${fps.toFixed(0)} FPS` : '-- FPS';
    setText(dom.stageFps, fpsTxt);
  }

  setFaceState(present, lostMs = 0) {
    const labelEl = this.q.stageFaceText;
    const text = present ? '人脸已锁定' : lostMs > 1500 ? '未检测到人脸' : '搜索人脸…';
    const color = present ? 'var(--ok)' : 'var(--warn)';
    setText(labelEl, text);
    setStyle(labelEl, 'color', color);
  }

  setQualityState(ind) {
    const pill = this.q.stageQuality;
    const txt = this.q.stageQualityText;
    if (!pill || !txt) return;

    // 人脸丢了就把提示胶囊收起来，别一直留着丢脸前的那条
    if (ind.facePresent === false) {
      if (!pill.hidden) {
        pill.hidden = true;
        setText(txt, '');
      }
      return;
    }

    const qual = ind.quality || { valid: true, reasons: [] };
    const light = ind.lighting || { valid: true, label: '' };
    let text = null;
    let color = 'var(--warn)';

    if (ind.dataValid === false && qual.reasons && qual.reasons.length) {
      text = qual.reasons[0];
      color = 'var(--danger)';
    } else if (!light.valid && light.label) {
      text = light.label;
    } else if (ind.perclosReady === false && ind.facePresent) {
      text = `正在积累数据 ${((ind.perclosObservedMs || 0) / 1000).toFixed(0)} 秒`;
      color = 'var(--accent)';
    }

    if (text) {
      pill.hidden = false;
      setText(txt, text);
      setStyle(txt, 'color', color);
    } else if (!pill.hidden) {
      pill.hidden = true;
      setText(txt, '');
    }
  }

  // 刷环形表盘、等级胶囊和顶部统计
  updateScore(fusion, ind, reason) {
    const dom = this.q;
    const invalid = fusion.unreliable === true;
    const strokeCol = invalid ? 'var(--text-quaternary)' : lvColor[fusion.level];
    const lvKey = invalid ? 'unknown' : fusion.level;
    const lvTxt = invalid ? '无法评估' : fusion.levelLabel;

    setText(dom.gaugeNum, invalid ? '--' : Math.round(fusion.score));
    const ratio = invalid ? 0 : clamp(fusion.score / 100, 0, 1);
    // 圆环半径 r=50（见 index.html #gaugeBar），按周长比例算 dashoffset
    const circ = 2 * Math.PI * 50;
    setStyle(dom.gaugeBar, 'stroke-dashoffset', (circ * (1 - ratio)).toFixed(2));
    setStyle(dom.gaugeBar, 'stroke', strokeCol);

    setAttr(dom.levelChip, 'data-level', lvKey);
    setText(dom.levelText, lvTxt);
    setText(dom.scoreReason, reason);

    setAttr(dom.stagePill, 'data-level', lvKey);
    setText(dom.stageLevel, lvTxt);
    setStyle(dom.stageDot, 'background', strokeCol);

    const empty = !fusion.scoreCount;
    setText(dom.metaDuration, fmtDuration(ind.sessionMs));
    setText(dom.metaPeak, empty ? '--' : Math.round(fusion.peakScore));
    setText(dom.metaAvg, empty ? '--' : fusion.avgScore.toFixed(1));
  }

  // 8 张指标卡和 7 项贡献条按 160ms 左右节流刷新
  updateMetrics(ind, fusion, now) {
    if (now - this.lastMetric < 160) return;
    this.lastMetric = now;

    const dom = this.q;
    const mu = fusion.memberships;

    setText(dom.vPerclos, (ind.perclos * 100).toFixed(1));
    let state = markRange(dom.mPerclos, ind.perclos, 0.15, 0.3);
    setText(dom.sPerclos, addHighTag(state, `最近 ${CONFIG.window.perclosSec} 秒`));
    paintBar(dom.kPerclos, mu.perclos, state);

    setText(dom.vClosure, (ind.currentClosureMs / 1000).toFixed(2));
    setText(dom.sClosure, ind.eyeState === 'closed' ? '闭眼中' : `最长 ${(ind.maxClosureMs / 1000).toFixed(2)} 秒`);
    state = markRange(dom.mClosure, ind.currentClosureMs, 500, CONFIG.event.criticalClosureMs);
    paintBar(dom.kClosure, mu.closureDur, state);

    setText(dom.vBlink, ind.blinkRate.toFixed(1));
    let blinkTip;
    if (ind.observedMs < 15000) blinkTip = '统计中…';
    else if (ind.blinkRate < 12) blinkTip = '低于正常区间，危险升高';
    else if (ind.blinkRate > 22) blinkTip = '高于正常区间（疲劳早期代偿）';
    else blinkTip = '正常区间 12–22';
    setText(dom.sBlink, blinkTip);
    paintBar(dom.kBlink, mu.blinkRate, markMu(dom.mBlink, mu.blinkRate));

    const okDur = Number.isFinite(ind.avgBlinkMs);
    setText(dom.vBlinkDur, okDur ? ind.avgBlinkMs.toFixed(0) : '--');
    setText(dom.sBlinkDur, okDur && ind.avgBlinkMs > 200 ? '偏长，危险升高' : '清醒约 100–200');
    paintBar(dom.kBlinkDur, mu.blinkDur, markMu(dom.mBlinkDur, mu.blinkDur));

    setText(dom.vYawn, ind.totals.yawn);
    state = markMu(dom.mYawn, mu.yawn);
    setText(dom.sYawn, addHighTag(state, `${ind.yawnRate.toFixed(1)} 次/分`));
    paintBar(dom.kYawn, mu.yawn, state);

    setText(dom.vNod, ind.totals.nod);
    state = markMu(dom.mNod, mu.nod);
    setText(dom.sNod, addHighTag(state, `${ind.nodRate.toFixed(1)} 次/分`));
    paintBar(dom.kNod, mu.nod, state);

    setText(dom.vHeadDev, (ind.headDevRatio * 100).toFixed(1));
    state = markMu(dom.mHeadDev, mu.headDev);
    const headText = ind.headDeviateMs > 0 ? `已偏离 ${(ind.headDeviateMs / 1000).toFixed(1)} 秒` : '头部朝向前方';
    setText(dom.sHeadDev, addHighTag(state, headText));
    paintBar(dom.kHeadDev, mu.headDev, state);

    const longCount = ind.totals.microsleep + ind.totals.criticalClosure;
    setText(dom.vMicro, longCount);
    state = markRange(dom.mMicro, longCount, 1, 3);
    const microText =
      ind.totals.criticalClosure > 0 ? `其中 ${ind.totals.criticalClosure} 次危险闭眼` : '单次超过 0.5 秒';
    setText(dom.sMicro, addHighTag(state, microText));
    paintBar(dom.kMicro, clamp(longCount / 5, 0, 1), state);

    this._syncContrib(fusion);
  }

  // 只在第一次建节点，后面每帧原地改 width 和数字
  _syncContrib(fusion) {
    const list = this.q.contribList;
    if (!list) return;

    const keys = Object.keys(INDICATOR_META);
    if (!this.contribRows) {
      clear(list);
      this.contribRows = {};
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        const meta = INDICATOR_META[key];
        const fill = el('div.contrib-fill', { style: { width: '0%' } });
        const val = el('div.contrib-val', { text: '0.0' });
        list.appendChild(
          el('div.contrib', { title: meta.desc }, [
            el('div.contrib-name', { text: meta.label }),
            el('div.contrib-track', {}, [fill]),
            val,
          ])
        );
        this.contribRows[key] = { fill, val };
      }
    }

    let sum = 0;
    for (const key of keys) {
      const item = fusion.contributions[key];
      if (!item) continue;
      const row = this.contribRows[key];
      const maxPts = item.weight * 100;
      const wPct = maxPts > 0 ? clamp((item.points / maxPts) * 100, 0, 100) : 0;
      setStyle(row.fill, 'width', wPct.toFixed(1) + '%');
      setText(row.val, `${item.points.toFixed(1)} / ${maxPts.toFixed(0)}`);
      sum += item.points;
    }
    setText(this.q.fusionSum, `合计 ${sum.toFixed(1)} 分`);
  }

  updateCalibration(calib, engine) {
    if (!calib) return;
    const dom = this.q;

    if (dom.calibQuality) {
      setText(dom.calibQuality, calib.skipped ? '未测个人基准' : `校准质量 ${calib.qualityLabel}`);
      const ok = !calib.skipped && calib.quality > 0.5;
      dom.calibQuality.className = 'badge ' + (ok ? 'badge-ok' : 'badge-warn');
    }

    setText(dom.cbEarBase, fmt(calib.earBaseline, 4));
    setText(dom.cbEarClose, fmt(calib.earCloseThresh, 4));
    setText(dom.cbMarOpen, fmt(calib.marOpenThresh, 3));
    setText(dom.cbPose, `${fmt(calib.pitch0, 1)}° / ${fmt(calib.yaw0, 1)}° / ${fmt(calib.roll0, 1)}°`);
    if (engine) setText(dom.cbInfer, `${engine.avgMs.toFixed(1)} 毫秒 · ${engine.delegate}`);
  }

  updateEngineInfo(engine) {
    if (engine) setText(this.q.cbInfer, `${engine.avgMs.toFixed(1)} 毫秒 · ${engine.delegate}`);
  }
}

function paintBar(node, mu, state = 'normal') {
  if (!node) return;
  const widthPct = clamp((mu || 0) * 100, 0, 100);
  setStyle(node, 'width', widthPct.toFixed(1) + '%');
  let bg = 'var(--accent)';
  if (state === 'danger') bg = 'var(--danger)';
  else if (state === 'caution') bg = 'var(--caution)';
  setStyle(node, 'background', bg);
  setAttr(node, 'title', `当前值相对预警阈值的位置：${widthPct.toFixed(0)}%`);
}

function markRange(card, val, warnAt, dangerAt) {
  if (!card) return 'normal';
  const lvl = val >= dangerAt ? 'danger' : val >= warnAt ? 'caution' : 'normal';
  setAttr(card, 'data-state', lvl);
  return lvl;
}

function markMu(card, mu) {
  if (!card) return 'normal';
  const lvl = mu > 0.66 ? 'danger' : mu > 0.33 ? 'caution' : 'normal';
  setAttr(card, 'data-state', lvl);
  return lvl;
}

function addHighTag(state, label) {
  return state === 'normal' ? label : `${label} · ↑ 偏高`;
}
