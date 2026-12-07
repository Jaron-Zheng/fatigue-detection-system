import { el, clear, setText, cssVar } from '../util/dom.js';
import { fmtDuration } from '../util/math.js';
import { LineChart, renderDistribution, levelBands, levelRefLines } from './chart.js';
import { CONFIG } from '../config.js';
import { INDICATOR_META } from '../core/fusion.js';
import { loadHistory, clearHistory, MAX_HISTORY } from '../core/history.js';
import { toastConfirm, toast } from './toast.js';

const lvNames = { awake: '清醒', mild: '轻度疲劳', moderate: '中度疲劳', severe: '重度疲劳' };

export class ReportView {
  constructor(hooks = {}) {
    this.hooks = hooks;
    this.chart = null;
    this.hasReport = false;
    this._lastSum = null;
    this._line = null;

    const startBtn = document.getElementById('rpEmptyStart');
    if (startBtn) {
      startBtn.addEventListener('click', () => {
        if (typeof this.hooks.onStart === 'function') this.hooks.onStart();
        else document.getElementById('btnStart')?.click();
      });
    }
    const demoBtn = document.getElementById('rpEmptyDemo');
    if (demoBtn) demoBtn.addEventListener('click', () => (location.href = '?demo=1'));

    const proBtn = document.getElementById('rpEmptyProMode');
    if (proBtn) {
      proBtn.addEventListener('click', () => {
        if (typeof this.hooks.onToggleProMode === 'function') this.hooks.onToggleProMode();
        else document.getElementById('btnProMode')?.click();
      });
    }

    setText(document.getElementById('historyCap'), String(MAX_HISTORY));
    const clrBtn = document.getElementById('btnClearHistory');
    if (clrBtn) {
      clrBtn.addEventListener('click', async () => {
        if (loadHistory().length === 0) {
          this.renderHistory();
          toast('暂无历史会话', '完成一次检测并生成报告后才会保存摘要', 'info', 2600);
          return;
        }
        const ok = await toastConfirm(
          '清空历史会话？',
          `本机保存的最多 ${MAX_HISTORY} 条会话摘要将被删除，不可恢复。`,
          { confirmText: '清空', danger: true }
        );
        if (!ok) return;
        clearHistory();
        this.renderHistory();
        toast('已清空', '历史会话摘要已全部删除', 'info', 2600);
      });
    }
    this.renderHistory();

    const bar = document.getElementById('rpAnchors');
    if (bar) {
      bar.addEventListener('click', (e) => {
        const a = e.target.closest('a[data-anchor]');
        if (!a) return;
        const dst = document.getElementById(a.dataset.anchor);
        if (!dst) return;
        e.preventDefault();
        dst.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }

    const menu = document.getElementById('exportMenu');
    if (menu) {
      menu.addEventListener('click', (e) => {
        if (e.target.closest('.menu-list button')) menu.open = false;
      });
      document.addEventListener('click', (e) => {
        if (menu.open && !menu.contains(e.target)) menu.open = false;
      });
    }

    this._mo = new MutationObserver(() => this.redraw());
    this._mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  }

  render(summary, samples) {
    const g = (id) => document.getElementById(id);
    this._lastSum = summary;
    this.hasReport = true;

    const empty = g('rpEmpty');
    if (empty) empty.hidden = true;
    this._setCardsHidden(false);
    this.renderHistory();

    const menu = g('exportMenu');
    if (menu) menu.hidden = false;
    const pBtn = g('btnPrint');
    if (pBtn) pBtn.disabled = false;
    ['btnExportJson', 'btnExportCsv'].forEach((id) => {
      const btn = g(id);
      if (btn) btn.disabled = false;
    });

    const dt = summary.startedAt ? new Date(summary.startedAt) : new Date();
    const peakLv = summary.worstLevel || summary.finalLevel;
    const peakTxt = summary.worstLevelLabel || summary.finalLevelLabel;

    setText(g('rpTitle'), summary.insufficient ? '本次检测未能得出结论' : `本次检测结论：${peakTxt}`);

    const sampleSeg = document.body.classList.contains('pro-mode') ? `${summary.sampleCount} 个采样点 · ` : '';
    const dwellHint =
      !summary.insufficient && summary.worstLevel !== summary.finalLevel
        ? '；结论按各等级持续超过 1.5 秒判定，瞬时波动不计入'
        : '';
    const tail = summary.insufficient
      ? `其中只有 ${summary.measuredText} 测到了人脸`
      : `结束时状态：${summary.finalLevelLabel}${dwellHint}`;

    setText(g('rpSubtitle'), `${fmtTime(dt)} 开始 · 持续 ${summary.durationText} · ${sampleSeg}${tail}`);

    const badge = g('rpLevelBadge');
    if (badge) {
      setText(badge, summary.insufficient ? '有效数据不足' : `最高等级 ${peakTxt}`);
      badge.className = 'badge ' + pickBadgeCls(summary.insufficient, peakLv);
    }

    const pills = g('rpMetaPills');
    if (pills) {
      clear(pills);
      const arr = [
        ['检测时长', summary.durationText],
        ['均值', summary.insufficient ? '--' : summary.avgScore.toFixed(1)],
        ['峰值', summary.insufficient ? '--' : summary.peakScore.toFixed(1)],
        ['画面可用率', `${((summary.coverage || 0) * 100).toFixed(0)}%`],
      ];
      for (const [k, v] of arr) {
        pills.appendChild(el('span.report-meta-pill', {}, [document.createTextNode(k + ' '), el('strong', { text: v })]));
      }
    }

    setText(g('rpDuration'), summary.durationText);
    if (summary.insufficient) {
      setText(g('rpAvgScore'), '--');
      setText(g('rpPeakScore'), '--');
      setText(g('rpAvgPerclos'), '--');
    } else {
      setText(g('rpAvgScore'), summary.avgScore.toFixed(1));
      setText(g('rpPeakScore'), summary.peakScore.toFixed(1));
      setText(g('rpAvgPerclos'), (summary.avgPerclos * 100).toFixed(1) + '%');
    }
    this._setCovTip(summary);

    this._paintDist(g('rpDist'), summary);
    const distSlots = [
      ['awake', 'rpdAwake'],
      ['mild', 'rpdMild'],
      ['moderate', 'rpdModerate'],
      ['severe', 'rpdSevere'],
    ];
    for (const [k, id] of distSlots) {
      const p = (summary.levelRatios[k] || 0) * 100;
      setText(g(id), `${p.toFixed(1)}% · ${fmtDuration(summary.levelDurations[k] || 0)}`);
    }

    this._setTrend(summary);

    const tb = g('rpEventTable');
    clear(tb);
    const mins = Math.max(summary.durationMs / 60000, 1 / 60);
    // 第三项表示缩进（危险闭眼是长时间闭眼的子集）
    const rows = [
      ['blink', '眨眼', false],
      ['microsleep', '长时间闭眼（超过 0.5 秒）', false],
      ['criticalClosure', '其中危险闭眼（超过 1.8 秒）', true],
      ['yawn', '打哈欠', false],
      ['nod', '点头', false],
      ['distraction', '注意力分散', false],
      ['faceLost', '没看到人脸', false],
      ['qualityLow', '画面看不清（已暂停判断）', false],
    ];
    for (let i = 0; i < rows.length; i++) {
      const [k, label, sub] = rows[i];
      const cnt = summary.counts[k] || 0;
      tb.appendChild(
        el('tr', {}, [
          el('td', {
            text: label,
            style: sub ? { paddingLeft: '22px', color: 'var(--text-secondary)' } : null,
          }),
          el('td', { style: { textAlign: 'right' }, text: String(cnt) }),
          el('td', { style: { textAlign: 'right', whiteSpace: 'nowrap' }, text: cnt > 0 ? `${(cnt / mins).toFixed(1)} 次/分` : '--' }),
        ])
      );
    }

    const note = g('rpAlarmNote');
    if (note) {
      note.hidden = false;
      setText(note, `另有：发出疲劳提醒 ${summary.counts.alarm || 0} 次（按等级分档）`);
    }

    this._paintChart(g('rpChart'), samples, summary.durationMs);

    const adv = g('rpAdvice');
    clear(adv);
    if (!summary.insufficient && peakLv !== 'severe' && (summary.counts.criticalClosure || 0) > 0) {
      adv.appendChild(el('div.advice-item', { text: '检测到危险闭眼（超过 1.8 秒），已按高风险处理。' }));
    }
    summary.advice.forEach((line) => adv.appendChild(el('div.advice-item', { text: line })));

    this._buildParams(g('rpParams'), summary);
  }

  resetReport() {
    this.hasReport = false;
    this._lastSum = null;
    this._showEmpty();
  }

  redraw() {
    if (!this.hasReport) {
      this._showEmpty();
      return;
    }
    if (this._lastSum) this._paintDist(document.getElementById('rpDist'), this._lastSum);
    if (!this.chart) return;
    this._applyChartColors();
    this.chart.chart.resize();
    this.chart.chart.render(this.chart.data, this.chart.durationMs);
  }

  renderHistory() {
    const card = document.getElementById('cardHistory');
    if (!card) return;

    const list = loadHistory();
    card.hidden = false;
    const empty = list.length === 0;

    const hint = document.getElementById('historyEmpty');
    if (hint) hint.hidden = !empty;
    const wrap = document.getElementById('historyTableWrap');
    if (wrap) wrap.hidden = empty;
    const clrBtn = document.getElementById('btnClearHistory');
    if (clrBtn) clrBtn.disabled = empty;

    const tb = document.getElementById('historyTable');
    if (!tb) return;
    clear(tb);

    for (const rec of list) {
      const dt = new Date(rec.endedAt);
      const ts = Number.isNaN(dt.getTime()) ? '--' : fmtTime(dt);
      const res = rec.insufficient ? '数据不足' : rec.worstLevelLabel || lvNames[rec.worstLevel] || '清醒';
      tb.appendChild(
        el('tr', {}, [
          el('td', { text: ts + (rec.simulated ? '（演示）' : '') }),
          el('td', { text: fmtDuration(rec.durationMs || 0) }),
          el('td', { text: res }),
          el('td', { text: String(rec.peakScore ?? 0), style: { textAlign: 'right' } }),
          el('td', { text: `${Math.round((rec.coverage || 0) * 100)}%`, style: { textAlign: 'right' } }),
        ])
      );
    }
  }

  _setCovTip(sum) {
    const node = document.getElementById('rpCoverage');
    if (!node) return;
    if ((sum.unreliableMs || 0) < 1000) {
      node.hidden = true;
      setText(node, '');
      return;
    }

    node.hidden = false;
    const cov = ((sum.coverage || 0) * 100).toFixed(0);
    if (sum.insufficient) {
      setText(
        node,
        `画面可用率 = 真正测到人脸的时间占比。全程 ${sum.durationText} 中只有 ` +
          `${sum.measuredText}（${cov}%）看到了人脸，其余 ${sum.unreliableText} ` +
          `无法判断，因此本次不给出疲劳结论。`
      );
      node.style.color = 'var(--danger)';
    } else {
      setText(
        node,
        `有效检测 ${sum.measuredText}（画面可用率 ${cov}%，即真正测到人脸的时间占比），` +
          `另有 ${sum.unreliableText} 未测到人脸，未计入下方各项统计。`
      );
      node.style.color = 'var(--text-tertiary)';
    }
  }

  _setTrend(sum) {
    const node = document.getElementById('rpTrend');
    if (!node) return;
    const tr = sum.trend;
    if (!tr) {
      node.hidden = true;
      setText(node, '');
      return;
    }

    const styles = {
      worsening: ['疲劳呈加重趋势', 'var(--danger)'],
      recovering: ['状态在好转', 'var(--ok)'],
      stable: ['全程状态稳定', 'var(--text-tertiary)'],
    };
    const [head, col] = styles[tr.direction] || styles.stable;
    const toPct = (v) => (v != null ? (v * 100).toFixed(1) + '%' : '--');

    node.hidden = false;
    setText(
      node,
      `${head}：前半程平均疲劳指数 ${tr.firstHalfScore} / PERCLOS ${toPct(tr.firstHalfPerclos)}，` +
        `后半程 ${tr.secondHalfScore} / ${toPct(tr.secondHalfPerclos)}（按有效样本时间中点分割）。`
    );
    node.style.color = col;
  }

  _paintChart(canvas, samples, durationMs) {
    if (!canvas) return;
    const data = { score: samples.map((p) => ({ t: p.t, v: p.score })) };
    const bands = levelBands();
    const last = samples.length ? samples[samples.length - 1].t : durationMs;
    const endTs = Math.max(10000, last);
    const span = Math.max(10000, durationMs);

    // 复用同一个 LineChart，防止每次切进报告页重复绑鼠标事件
    if (!this._line) {
      this._line = new LineChart(canvas, {
        yMin: 0,
        yMax: 100,
        windowMs: span,
        yTicks: 5,
        bands,
        interactive: true,
        series: [
          {
            key: 'score',
            color: cssVar('--chart-score', '#3e6ae1'),
            width: 2,
            fill: 'rgba(62,106,225,0.22)',
          },
        ],
        refLines: levelRefLines({ withValue: true }),
      });
    } else {
      this._line.opts.windowMs = span;
      this._applyChartColors();
    }

    this._line.resize();
    this._line.render(data, endTs);
    this.chart = { chart: this._line, data, durationMs: endTs };
  }

  _applyChartColors() {
    if (!this._line) return;
    const o = this._line.opts;
    o.series[0].color = cssVar('--chart-score', '#3e6ae1');
    o.refLines = levelRefLines({ withValue: true });
    o.bands = levelBands();
  }

  _paintDist(host, sum) {
    if (!host) return;
    const pal = {
      awake: cssVar('--lv-awake', '#1fa355'),
      mild: cssVar('--lv-mild', '#a87705'),
      moderate: cssVar('--lv-moderate', '#f2680c'),
      severe: cssVar('--lv-severe', '#e02b2b'),
    };
    renderDistribution(host, sum.levelRatios, lvNames, pal);
  }

  _showEmpty() {
    const empty = document.getElementById('rpEmpty');
    if (empty) empty.hidden = false;
    const grid = document.querySelector('#viewReport .report-grid');
    if (grid) grid.hidden = false;
    this._setCardsHidden(true);

    const menu = document.getElementById('exportMenu');
    if (menu) menu.hidden = true;
    for (const id of ['btnPrint', 'btnExportJson', 'btnExportCsv']) {
      const btn = document.getElementById(id);
      if (btn) btn.disabled = true;
    }
  }

  // 只开关带 rp-data 的会话数据卡，不动下面的实验卡
  _setCardsHidden(hidden) {
    document.querySelectorAll('#viewReport .report-grid > .rp-data').forEach((card) => {
      card.hidden = hidden;
    });
  }

  _buildParams(tbl, sum) {
    if (!tbl) return;
    clear(tbl);

    const w = CONFIG.fusion.weights;
    const rows = [
      [
        '融合权重',
        Object.keys(w)
          .map((k) => `${INDICATOR_META[k].label} ${w[k].toFixed(2)}`)
          .join(' · '),
      ],
      ['EMA 平滑系数', String(CONFIG.fusion.emaAlpha)],
      ['等级滞回带宽 / 驻留', `${CONFIG.fusion.hysteresis} 分 / ${CONFIG.fusion.levelDwellMs} 毫秒`],
      ['PERCLOS 窗口', `${CONFIG.window.perclosSec} 秒`],
      ['频率统计窗口', `${CONFIG.window.rateSec} 秒`],
      [
        '事件阈值',
        `微睡眠 ≥${CONFIG.event.microsleepMs} 毫秒 · 危险闭眼 ≥${CONFIG.event.criticalClosureMs} 毫秒 · 哈欠 ≥${CONFIG.event.yawnMinMs} 毫秒 · 点头 ≥${CONFIG.event.nodPitchVelDegPerSec}°/秒 · 偏离 >${CONFIG.event.headDeviationDeg}°`,
      ],
    ];

    if (sum.calibration) {
      const cal = sum.calibration;
      rows.push([
        '个性化标定',
        cal.skipped
          ? '已跳过，使用通用固定阈值'
          : `睁眼 EAR 基线 ${fixNum(cal.earBaseline, 3)} · 闭眼阈值 ${fixNum(cal.earCloseThresh, 3)} · 张口阈值 ${fixNum(cal.marOpenThresh, 3)} · 质量 ${cal.qualityLabel}（${cal.sampleCount || 0} 样本）`,
      ]);
      rows.push([
        '姿态零点',
        `pitch ${fixNum(cal.pitch0, 1)}° / yaw ${fixNum(cal.yaw0, 1)}° / roll ${fixNum(cal.roll0, 1)}°`,
      ]);
    }

    if (sum.engine) {
      const eng = sum.engine;
      rows.push([
        '推理性能',
        eng.delegate === '模拟'
          ? '演示模式（无真实推理）'
          : `${eng.delegate} 模式 · 平均单帧 ${Number(eng.avgMs || 0).toFixed(1)} 毫秒 · 累计 ${eng.frames || 0} 帧`,
      ]);
    }

    if (sum.device) {
      const dev = sum.device;
      rows.push([
        '采集设备',
        dev.width > 0 ? `${dev.label || '默认摄像头'} · ${dev.width}×${dev.height}` : '演示模式（合成数据，无真实采集）',
      ]);
    }

    rows.push(['运行环境', parseUa(navigator.userAgent)]);
    rows.push(['数据说明', '所有视频帧均在浏览器本地处理，报告与导出文件不含任何图像数据。']);

    const tb = el('tbody');
    for (const [k, v] of rows) {
      tb.appendChild(el('tr', {}, [el('th', { text: k, style: { width: '150px' } }), el('td', { text: v })]));
    }
    tbl.appendChild(tb);
  }
}

const pad2 = (n) => String(n).padStart(2, '0');
const fixNum = (v, d) => (Number.isFinite(v) ? v.toFixed(d) : '--');

function fmtTime(dt) {
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())} ${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`;
}

function pickBadgeCls(insufficient, lv) {
  if (insufficient) return 'badge-warn';
  if (lv === 'severe') return 'badge-danger';
  if (lv === 'moderate') return 'badge-caution';
  if (lv === 'mild') return 'badge-warn';
  return 'badge-ok';
}

function parseUa(ua) {
  let br = '';
  let os = '';
  // Edge 的 UA 里带 Chrome，Android 里带 Linux，顺序别乱动
  const edg = ua.match(/Edg(?:e|A|iOS)?\/(\d+)/);
  const ff = ua.match(/Firefox\/(\d+)/);
  const chr = ua.match(/Chrome\/(\d+)/);
  const saf = ua.match(/Version\/(\d+).*Safari/);
  if (edg) br = `Edge ${edg[1]}`;
  else if (ff) br = `Firefox ${ff[1]}`;
  else if (chr) br = `Chrome ${chr[1]}`;
  else if (saf) br = `Safari ${saf[1]}`;

  if (/Windows NT/.test(ua)) os = 'Windows';
  else if (/Android/.test(ua)) os = 'Android';
  else if (/iPhone|iPad|iPod/.test(ua)) os = 'iOS';
  else if (/Mac OS X/.test(ua)) os = 'macOS';
  else if (/Linux/.test(ua)) os = 'Linux';

  if (br && os) return `${br} · ${os}`;
  if (br || os) return br || os;
  return ua.length > 80 ? ua.slice(0, 80) + '…' : ua;
}
