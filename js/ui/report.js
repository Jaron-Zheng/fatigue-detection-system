// 检测报告视图：汇总卡片、行为表、全程曲线、建议文案与本机历史会话表
import { el, clear, setText, cssVar } from '../util/dom.js';
import { fmtDuration } from '../util/math.js';
import { LineChart, renderDistribution, levelBands, levelRefLines } from './chart.js';
import { CONFIG } from '../config.js';
import { INDICATOR_META } from '../core/fusion.js';
import { loadHistory, clearHistory, MAX_HISTORY } from '../core/history.js';
import { toastConfirm, toast } from './toast.js';

const levelNames = { awake: '清醒', mild: '轻度疲劳', moderate: '中度疲劳', severe: '重度疲劳' };

export class ReportView {
  constructor(hooks = {}) {
    this.hooks = hooks;
    this.chart = null;
    this.hasReport = false;
    this._lastSum = null;
    this._line = null;

    const btnStart = document.getElementById('rpEmptyStart');
    if (btnStart) {
      btnStart.addEventListener('click', () => {
        typeof this.hooks.onStart === 'function' ? this.hooks.onStart() : document.getElementById('btnStart')?.click();
      });
    }
    const btnDemo = document.getElementById('rpEmptyDemo');
    if (btnDemo) {
      btnDemo.addEventListener('click', () => {
        if (typeof this.hooks.onDemo === 'function') this.hooks.onDemo();
        else location.href = '?demo=1';
      });
    }

    const btnPro = document.getElementById('rpEmptyProMode');
    if (btnPro) {
      btnPro.addEventListener('click', () => {
        typeof this.hooks.onToggleProMode === 'function'
          ? this.hooks.onToggleProMode()
          : document.getElementById('btnProMode')?.click();
      });
    }

    setText(document.getElementById('historyCap'), String(MAX_HISTORY));
    const btnClr = document.getElementById('btnClearHistory');
    if (btnClr) {
      btnClr.addEventListener('click', async () => {
        if (!loadHistory().length) {
          this.renderHistory();
          toast('暂无历史会话', '完成一次检测并生成报告后才会保存摘要', 'info', 2600);
          return;
        }
        const confirmed = await toastConfirm(
          '清空历史会话？',
          `本机保存的最多 ${MAX_HISTORY} 条会话摘要将被删除，不可恢复。`,
          { confirmText: '清空', danger: true }
        );
        if (!confirmed) return;
        clearHistory();
        this.renderHistory();
        toast('已清空', '历史会话摘要已全部删除', 'info', 2600);
      });
    }
    this.renderHistory();

    const navBar = document.getElementById('rpAnchors');
    if (navBar) {
      navBar.addEventListener('click', (e) => {
        const link = e.target.closest('a[data-anchor]');
        if (!link) return;
        const sec = document.getElementById(link.dataset.anchor);
        if (!sec || sec.hidden) return;
        e.preventDefault();
        for (const a of navBar.querySelectorAll('a[data-anchor]')) {
          a.classList.toggle('is-active', a === link);
        }
        sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }

    const expMenu = document.getElementById('exportMenu');
    if (expMenu) {
      expMenu.addEventListener('click', (e) => {
        if (e.target.closest('.menu-list button')) expMenu.open = false;
      });
      document.addEventListener('click', (e) => {
        if (expMenu.open && !expMenu.contains(e.target)) expMenu.open = false;
      });
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && expMenu.open) {
          expMenu.open = false;
          expMenu.querySelector('summary')?.focus();
        }
      });
    }

    // 主题切换（含导出报告时临时翻浅色）自动重绘曲线和占比条
    this._mo = new MutationObserver(() => this.redraw());
    this._mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  }

  /** 渲染完整会话报告和历史列表 */
  render(summary, samples) {
    const byId = (id) => document.getElementById(id);
    this._lastSum = summary;
    this.hasReport = true;

    const emptyBox = byId('rpEmpty');
    if (emptyBox) emptyBox.hidden = true;
    this._setCardsHidden(false);
    this.renderHistory();

    const expMenu = byId('exportMenu');
    if (expMenu) expMenu.hidden = false;
    const printBtn = byId('btnPrint');
    if (printBtn) printBtn.disabled = false;
    for (const id of ['btnExportJson', 'btnExportCsv']) {
      const btn = byId(id);
      if (btn) btn.disabled = false;
    }

    const at = summary.startedAt ? new Date(summary.startedAt) : new Date();
    const topLv = summary.worstLevel || summary.finalLevel;
    const topTxt = summary.worstLevelLabel || summary.finalLevelLabel;

    setText(byId('rpTitle'), summary.insufficient ? '本次检测未能得出结论' : `本次检测结论：${topTxt}`);

    const ptsPart = document.body.classList.contains('pro-mode') ? `${summary.sampleCount} 个采样点 · ` : '';
    const dwellTip =
      !summary.insufficient && summary.worstLevel !== summary.finalLevel
        ? '；结论按各等级持续超过 1.5 秒判定，瞬时波动不计入'
        : '';
    const endPart = summary.insufficient
      ? `其中只有 ${summary.measuredText} 测到了人脸`
      : `结束时状态：${summary.finalLevelLabel}${dwellTip}`;

    setText(byId('rpSubtitle'), `${fmtTime(at)} 开始 · 持续 ${summary.durationText} · ${ptsPart}${endPart}`);

    const tagEl = byId('rpLevelBadge');
    if (tagEl) {
      setText(tagEl, summary.insufficient ? '有效数据不足' : `最高等级 ${topTxt}`);
      tagEl.className = 'badge ' + pickBadgeCls(summary.insufficient, topLv);
    }

    const pillBox = byId('rpMetaPills');
    if (pillBox) {
      clear(pillBox);
      const items = [
        ['检测时长', summary.durationText],
        ['均值', summary.insufficient ? '--' : summary.avgScore.toFixed(1)],
        ['峰值', summary.insufficient ? '--' : summary.peakScore.toFixed(1)],
        ['画面可用率', `${((summary.coverage || 0) * 100).toFixed(0)}%`],
      ];
      for (let i = 0; i < items.length; i++) {
        const [k, v] = items[i];
        pillBox.appendChild(
          el('span.report-meta-pill', {}, [document.createTextNode(k + ' '), el('strong', { text: v })])
        );
      }
    }

    setText(byId('rpDuration'), summary.durationText);
    const lack = summary.insufficient;
    setText(byId('rpAvgScore'), lack ? '--' : summary.avgScore.toFixed(1));
    setText(byId('rpPeakScore'), lack ? '--' : summary.peakScore.toFixed(1));
    setText(byId('rpAvgPerclos'), lack ? '--' : (summary.avgPerclos * 100).toFixed(1) + '%');
    this._setCovTip(summary);

    this._paintDist(byId('rpDist'), summary);
    const slots = [
      ['awake', 'rpdAwake'],
      ['mild', 'rpdMild'],
      ['moderate', 'rpdModerate'],
      ['severe', 'rpdSevere'],
    ];
    slots.forEach(([k, id]) => {
      const pct = (summary.levelRatios[k] || 0) * 100;
      setText(byId(id), `${pct.toFixed(1)}% · ${fmtDuration(summary.levelDurations[k] || 0)}`);
    });

    this._setTrend(summary);

    const tbody = byId('rpEventTable');
    clear(tbody);
    const durMin = Math.max(summary.durationMs / 60000, 1 / 60);
    // 第三列标 true 用来缩进，危险闭眼本来就算在长闭眼里
    const evRows = [
      ['blink', '眨眼', false],
      ['microsleep', '长时间闭眼（超过 0.5 秒）', false],
      ['criticalClosure', '其中危险闭眼（超过 1.8 秒）', true],
      ['yawn', '打哈欠', false],
      ['nod', '点头', false],
      ['distraction', '注意力分散', false],
      ['faceLost', '没看到人脸', false],
      ['qualityLow', '画面看不清（已暂停判断）', false],
    ];
    for (const [k, label, indent] of evRows) {
      const cnt = summary.counts[k] || 0;
      const rateTxt = cnt > 0 ? `${(cnt / durMin).toFixed(1)} 次/分` : '--';
      tbody.appendChild(
        el('tr', {}, [
          el('td', {
            text: label,
            style: indent ? { paddingLeft: '22px', color: 'var(--text-secondary)' } : null,
          }),
          el('td', { style: { textAlign: 'right' }, text: String(cnt) }),
          el('td', { style: { textAlign: 'right', whiteSpace: 'nowrap' }, text: rateTxt }),
        ])
      );
    }

    const alarmTip = byId('rpAlarmNote');
    if (alarmTip) {
      alarmTip.hidden = false;
      setText(alarmTip, `另有：发出疲劳提醒 ${summary.counts.alarm || 0} 次（按等级分档）`);
    }

    this._paintChart(byId('rpChart'), samples, summary.durationMs);

    const advBox = byId('rpAdvice');
    clear(advBox);
    if (!lack && topLv !== 'severe' && (summary.counts.criticalClosure || 0) > 0) {
      advBox.appendChild(el('div.advice-item', { text: '检测到危险闭眼（超过 1.8 秒），已按高风险处理。' }));
    }
    for (const txt of summary.advice) {
      advBox.appendChild(el('div.advice-item', { text: txt }));
    }

    this._buildParams(byId('rpParams'), summary);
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

  // 重绘 localStorage 里存的最近会话记录
  renderHistory() {
    const box = document.getElementById('cardHistory');
    if (!box) return;

    const records = loadHistory();
    box.hidden = false;
    const isEmpty = !records.length;

    const emptyEl = document.getElementById('historyEmpty');
    if (emptyEl) emptyEl.hidden = !isEmpty;
    const tblWrap = document.getElementById('historyTableWrap');
    if (tblWrap) tblWrap.hidden = isEmpty;
    const btnClr = document.getElementById('btnClearHistory');
    if (btnClr) btnClr.disabled = isEmpty;

    const tbody = document.getElementById('historyTable');
    if (!tbody) return;
    clear(tbody);

    for (let i = 0; i < records.length; i++) {
      const item = records[i];
      const prev = records[i + 1] || null;
      const at = new Date(item.endedAt);
      const tStr = Number.isNaN(at.getTime()) ? '--' : fmtTime(at);
      const verdict = item.insufficient ? '数据不足' : item.worstLevelLabel || levelNames[item.worstLevel] || '清醒';

      const detailRow = el('tr.history-detail-row', { hidden: true }, [
        el('td', { colspan: '5' }, [buildHistoryDetail(item, prev)]),
      ]);
      const row = el(
        'tr.history-row',
        { tabindex: '0', 'aria-expanded': 'false', title: '点击展开详细统计与上次对比' },
        [
          el('td', {}, [
            el('span.history-time-cell', {}, [
              el('span.history-chevron', { 'aria-hidden': 'true' }),
              document.createTextNode(tStr + (item.simulated ? '（演示）' : '')),
            ]),
          ]),
          el('td', { text: fmtDuration(item.durationMs || 0) }),
          el('td', { text: verdict }),
          el('td', { text: String(item.peakScore ?? 0), style: { textAlign: 'right' } }),
          el('td', { text: `${Math.round((item.coverage || 0) * 100)}%`, style: { textAlign: 'right' } }),
        ]
      );

      const toggleRow = () => {
        const opening = detailRow.hidden;
        detailRow.hidden = !opening;
        row.classList.toggle('is-open', opening);
        row.setAttribute('aria-expanded', String(opening));
      };
      row.addEventListener('click', toggleRow);
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.code === 'Space') {
          e.preventDefault();
          toggleRow();
        }
      });

      tbody.appendChild(row);
      tbody.appendChild(detailRow);
    }
  }

  _setCovTip(sum) {
    const box = document.getElementById('rpCoverage');
    if (!box) return;
    // 少于 1 秒的极短丢脸没必要单列提示，免得干扰阅读
    if ((sum.unreliableMs || 0) < 1000) {
      box.hidden = true;
      setText(box, '');
      return;
    }

    box.hidden = false;
    const pct = ((sum.coverage || 0) * 100).toFixed(0);
    const txt = sum.insufficient
      ? `画面可用率 = 真正测到人脸的时间占比。全程 ${sum.durationText} 中只有 ` +
        `${sum.measuredText}（${pct}%）看到了人脸，其余 ${sum.unreliableText} ` +
        `无法判断，因此本次不给出疲劳结论。`
      : `有效检测 ${sum.measuredText}（画面可用率 ${pct}%，即真正测到人脸的时间占比），` +
        `另有 ${sum.unreliableText} 未测到人脸，未计入下方各项统计。`;
    setText(box, txt);
    box.style.color = sum.insufficient ? 'var(--danger)' : 'var(--text-tertiary)';
  }

  _setTrend(sum) {
    const box = document.getElementById('rpTrend');
    if (!box) return;
    const info = sum.trend;
    if (!info) {
      box.hidden = true;
      setText(box, '');
      return;
    }

    const cfgMap = {
      worsening: ['疲劳呈加重趋势', 'var(--danger)'],
      recovering: ['状态在好转', 'var(--ok)'],
      stable: ['全程状态稳定', 'var(--text-tertiary)'],
    };
    const [lead, color] = cfgMap[info.direction] || cfgMap.stable;
    const pctStr = (v) => (v != null ? (v * 100).toFixed(1) + '%' : '--');

    box.hidden = false;
    setText(
      box,
      `${lead}：前半程平均疲劳指数 ${info.firstHalfScore} / PERCLOS ${pctStr(info.firstHalfPerclos)}，` +
        `后半程 ${info.secondHalfScore} / ${pctStr(info.secondHalfPerclos)}（按有效样本时间中点分割）。`
    );
    box.style.color = color;
  }

  _paintChart(canvas, samples, durationMs) {
    if (!canvas) return;
    const seriesData = { score: samples.map((p) => ({ t: p.t, v: p.score })) };
    const tailTs = samples.length ? samples[samples.length - 1].t : durationMs;
    const maxTs = Math.max(10000, tailTs);
    const winMs = Math.max(10000, durationMs);

    // 重复 new LineChart 会叠鼠标监听，这里留着复用
    if (this._line) {
      this._line.opts.windowMs = winMs;
      this._applyChartColors();
    } else {
      this._line = new LineChart(canvas, {
        yMin: 0,
        yMax: 100,
        windowMs: winMs,
        yTicks: 5,
        bands: levelBands(),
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
    }

    this._line.resize();
    this._line.render(seriesData, maxTs);
    this.chart = { chart: this._line, data: seriesData, durationMs: maxTs };
  }

  _applyChartColors() {
    if (!this._line) return;
    const opts = this._line.opts;
    opts.series[0].color = cssVar('--chart-score', '#3e6ae1');
    opts.refLines = levelRefLines({ withValue: true });
    opts.bands = levelBands();
  }

  _paintDist(host, sum) {
    if (!host) return;
    const colors = {
      awake: cssVar('--lv-awake', '#1fa355'),
      mild: cssVar('--lv-mild', '#a87705'),
      moderate: cssVar('--lv-moderate', '#f2680c'),
      severe: cssVar('--lv-severe', '#e02b2b'),
    };
    renderDistribution(host, sum.levelRatios, levelNames, colors, {
      durations: sum.levelDurations,
      legendRoot: document.getElementById('rpDistLegend'),
      insufficient: sum.insufficient,
    });
  }

  _showEmpty() {
    const emptyBox = document.getElementById('rpEmpty');
    if (emptyBox) emptyBox.hidden = false;
    const gridEl = document.querySelector('#viewReport .report-grid');
    if (gridEl) gridEl.hidden = false;
    this._setCardsHidden(true);

    const expMenu = document.getElementById('exportMenu');
    if (expMenu) expMenu.hidden = true;
    ['btnPrint', 'btnExportJson', 'btnExportCsv'].forEach((id) => {
      const btn = document.getElementById(id);
      if (btn) btn.disabled = true;
    });
  }

  // 只动 rp-data 的卡和对应目录项，底下实验区块保持不动
  _setCardsHidden(hidden) {
    const cards = document.querySelectorAll('#viewReport .report-grid > .rp-data');
    for (const card of cards) card.hidden = hidden;

    const navBar = document.getElementById('rpAnchors');
    if (navBar) {
      navBar.classList.toggle('is-empty', hidden);
      for (const link of navBar.querySelectorAll('.rp-data')) link.hidden = hidden;
      for (const link of navBar.querySelectorAll('a[data-anchor]')) link.classList.remove('is-active');
    }
  }

  _buildParams(tbl, sum) {
    if (!tbl) return;
    clear(tbl);

    const weights = CONFIG.fusion.weights;
    const pairs = [
      [
        '融合权重',
        Object.keys(weights)
          .map((k) => `${INDICATOR_META[k].label} ${weights[k].toFixed(2)}`)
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
      const c = sum.calibration;
      pairs.push([
        '个性化标定',
        c.skipped
          ? '已跳过，使用通用固定阈值'
          : `睁眼 EAR 基线 ${fixNum(c.earBaseline, 3)} · 闭眼阈值 ${fixNum(c.earCloseThresh, 3)} · 张口阈值 ${fixNum(c.marOpenThresh, 3)} · 质量 ${c.qualityLabel}（${c.sampleCount || 0} 样本）`,
      ]);
      pairs.push([
        '姿态零点',
        `pitch ${fixNum(c.pitch0, 1)}° / yaw ${fixNum(c.yaw0, 1)}° / roll ${fixNum(c.roll0, 1)}°`,
      ]);
    }

    if (sum.engine) {
      const e = sum.engine;
      pairs.push([
        '推理性能',
        e.delegate === '模拟'
          ? '演示模式（无真实推理）'
          : `${e.delegate} 模式 · 平均单帧 ${Number(e.avgMs || 0).toFixed(1)} 毫秒 · 累计 ${e.frames || 0} 帧`,
      ]);
    }

    if (sum.device) {
      const d = sum.device;
      pairs.push([
        '采集设备',
        d.width > 0 ? `${d.label || '默认摄像头'} · ${d.width}×${d.height}` : '演示模式（合成数据，无真实采集）',
      ]);
    }

    pairs.push(['运行环境', parseUa(navigator.userAgent)]);
    pairs.push(['数据说明', '所有视频帧均在浏览器本地处理，报告与导出文件不含任何图像数据。']);

    const tbody = el('tbody');
    for (let i = 0; i < pairs.length; i++) {
      const [k, v] = pairs[i];
      tbody.appendChild(el('tr', {}, [el('th', { text: k, style: { width: '150px' } }), el('td', { text: v })]));
    }
    tbl.appendChild(tbody);
  }
}

const pad2 = (n) => String(n).padStart(2, '0');
const fixNum = (v, d) => (Number.isFinite(v) ? v.toFixed(d) : '--');

function fmtTime(dt) {
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())} ${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`;
}

function pickBadgeCls(insufficient, lv) {
  if (insufficient) return 'badge-warn';
  const clsMap = { severe: 'badge-danger', moderate: 'badge-caution', mild: 'badge-warn' };
  return clsMap[lv] || 'badge-ok';
}

function buildHistoryDetail(item, prev) {
  const lack = !!item.insufficient;
  const covPct = `${Math.round((item.coverage || 0) * 100)}%`;
  const kvList = [
    ['平均疲劳指数', lack ? '--' : String(item.avgScore ?? 0)],
    ['峰值疲劳指数', lack ? '--' : String(item.peakScore ?? 0)],
    ['结束状态', lack ? '数据不足' : item.finalLevelLabel || '清醒'],
    ['有效检测', `${fmtDuration(item.measuredMs || 0)}（${covPct}）`],
  ];
  const grid = el(
    'div.history-detail-grid',
    {},
    kvList.map(([k, v]) =>
      el('div.history-detail-kv', {}, [
        el('span.history-detail-k', { text: k }),
        el('span.history-detail-v', { text: v }),
      ])
    )
  );

  const lds = item.levelDurations || {};
  const totalLvMs = (lds.awake || 0) + (lds.mild || 0) + (lds.moderate || 0) + (lds.severe || 0);
  const lvDefs = [
    ['awake', '清醒', 'var(--lv-awake)'],
    ['mild', '轻度', 'var(--lv-mild)'],
    ['moderate', '中度', 'var(--lv-moderate)'],
    ['severe', '重度', 'var(--lv-severe)'],
  ];
  const levelsEl = el(
    'div.history-detail-levels',
    {},
    lvDefs.map(([key, label, color]) => {
      const ms = lds[key] || 0;
      const ratio = totalLvMs > 0 ? ` ${((ms / totalLvMs) * 100).toFixed(0)}%` : '';
      return el('span.history-detail-lv', {}, [
        el('i', { style: { background: color } }),
        document.createTextNode(`${label} ${fmtDuration(ms)}${ratio}`),
      ]);
    })
  );

  const c = item.counts || {};
  const countsEl = el('div.history-detail-counts', {
    text:
      `行为统计：眨眼 ${c.blink || 0} 次 · 长时间闭眼 ${c.microsleep || 0} 次 · ` +
      `打哈欠 ${c.yawn || 0} 次 · 点头 ${c.nod || 0} 次 · 注意力分散 ${c.distraction || 0} 次 · ` +
      `疲劳提醒 ${c.alarm || 0} 次`,
  });

  const children = [grid, levelsEl, countsEl];

  if (prev && !lack && !prev.insufficient) {
    const prevAt = new Date(prev.endedAt);
    const prevStr = Number.isNaN(prevAt.getTime()) ? '上次' : fmtTime(prevAt);
    const avgDiff = Number(((item.avgScore || 0) - (prev.avgScore || 0)).toFixed(1));
    const peakDiff = Number(((item.peakScore || 0) - (prev.peakScore || 0)).toFixed(1));
    children.push(
      el('div.history-detail-compare', {}, [
        document.createTextNode(`较上次（${prevStr}）：均值 `),
        makeDeltaSpan(avgDiff),
        document.createTextNode(' 分 · 峰值 '),
        makeDeltaSpan(peakDiff),
        document.createTextNode(' 分'),
      ])
    );
  }

  return el('div.history-detail', {}, children);
}

function makeDeltaSpan(diff) {
  const txt = diff > 0 ? `+${diff.toFixed(1)}` : diff < 0 ? diff.toFixed(1) : '0.0';
  const cls = diff < 0 ? 'history-delta is-better' : diff > 0 ? 'history-delta is-worse' : 'history-delta';
  return el('span', { class: cls, text: txt });
}

function parseUa(ua) {
  let browser = '';
  let os = '';
  // Edge 带 Chrome 字样、Android 带 Linux，正则匹配顺序不能换
  const edgeMatch = ua.match(/Edg(?:e|A|iOS)?\/(\d+)/);
  const ffMatch = ua.match(/Firefox\/(\d+)/);
  const chromeMatch = ua.match(/Chrome\/(\d+)/);
  const safariMatch = ua.match(/Version\/(\d+).*Safari/);
  if (edgeMatch) browser = `Edge ${edgeMatch[1]}`;
  else if (ffMatch) browser = `Firefox ${ffMatch[1]}`;
  else if (chromeMatch) browser = `Chrome ${chromeMatch[1]}`;
  else if (safariMatch) browser = `Safari ${safariMatch[1]}`;

  if (/Windows NT/.test(ua)) os = 'Windows';
  else if (/Android/.test(ua)) os = 'Android';
  else if (/iPhone|iPad|iPod/.test(ua)) os = 'iOS';
  else if (/Mac OS X/.test(ua)) os = 'macOS';
  else if (/Linux/.test(ua)) os = 'Linux';

  if (browser && os) return `${browser} · ${os}`;
  if (browser || os) return browser || os;
  return ua.length > 80 ? `${ua.slice(0, 80)}…` : ua;
}
