// 报告页视频离线评测面板：本地视频载入、区间标注、定步长评测与结果导出
import { $, el, clear, setText, setStyle, svgIcon } from '../util/dom.js';
import { CONFIG } from '../config.js';
import { VideoFileSource, IntervalAnnotation } from '../core/video-source.js';
import { VideoEvaluator } from '../core/evaluator.js';
import { pct, num, summarize } from '../core/evaluation.js';
import { downloadFile, timestampName, csvCell } from '../core/recorder.js';
import { EVAL_SAMPLE_COLUMNS, LEVEL_KEY_TO_ZH, TRUTH_KEY_TO_ZH } from '../core/csv-schema.js';
import { toast, toastOk, toastWarn, toastError, toastConfirm } from './toast.js';

export class EvaluationPanel {
  constructor(getEngine, ensureEngine) {
    this.getEngine = getEngine;
    this.ensureEngine = ensureEngine;
    this.source = null;
    this.annotation = new IntervalAnnotation();
    this.evaluator = null;
    this.markStart = null;
    this.markEnd = null;
    this.lastResult = null;
    this.videoMeta = null;
    this._initSliders();
    this._bindEvents();
  }

  _initSliders() {
    const host = $('#evalSliders');
    if (!host) return;
    clear(host);
    this.sliderRefs = {};

    const defs = [
      ['evaluation.stepMs', '采样步长', 40, 400, 20, ' 毫秒'],
      ['evaluation.calibSec', '标定时长', 0, 20, 1, ' 秒'],
    ];

    defs.forEach(([path, label, min, max, step, unit]) => {
      const cur = getCfg(path);
      const badge = el('span.slider-value', { text: `${cur}${unit}` });
      const range = el('input.slider', {
        type: 'range',
        min: String(min),
        max: String(max),
        step: String(step),
        value: String(cur),
        'aria-label': label,
      });

      const paintFill = () => {
        const ratio = ((Number(range.value) - min) / (max - min)) * 100;
        range.style.setProperty('--pct', ratio.toFixed(1) + '%');
      };
      paintFill();

      range.addEventListener('input', () => {
        const v = Number(range.value);
        setCfg(path, v);
        badge.textContent = v === 0 && path === 'evaluation.calibSec' ? '跳过标定' : `${v}${unit}`;
        paintFill();
        this._checkStep();
      });

      host.appendChild(el('div.slider-row', {}, [el('span.slider-label', { text: label }), badge, range]));
      this.sliderRefs[path] = range;
    });

    this._checkStep();
  }

  // 步长一旦比间断阈值大，相邻两帧全会被判掉线，PERCLOS 根本攒不起来
  _checkStep() {
    const statusEl = $('#evalStatus');
    if (!statusEl) return;

    const step = CONFIG.evaluation.stepMs;
    const gap = CONFIG.window.maxSampleGapMs;
    if (step > gap) {
      setText(
        statusEl,
        `步长 ${step} 毫秒已超过观测间断阈值 ${gap} 毫秒，` + `每帧都会被判为间断，PERCLOS 将无法累积。请调小步长。`
      );
      setStyle(statusEl, 'color', 'var(--danger)');
      return true;
    }

    const tip = this.videoMeta ? `预计 ${Math.ceil((this.videoMeta.duration * 1000) / step)} 个采样点` : '';
    setText(statusEl, tip);
    setStyle(statusEl, 'color', 'var(--text-tertiary)');
    return false;
  }

  _bindEvents() {
    const pickBtn = $('#btnPickVideo');
    const vidInput = $('#fileVideo');
    if (pickBtn && vidInput) {
      pickBtn.addEventListener('click', () => vidInput.click());
      // 每次选完文件清空 value，允许重复导入同名视频或重新加载
      vidInput.addEventListener('change', async () => {
        await this._handleVideo(vidInput.files && vidInput.files[0]);
        vidInput.value = '';
      });
    }

    const onClick = (sel, fn) => {
      const node = $(sel);
      if (node) node.addEventListener('click', fn);
    };

    onClick('#btnMarkStart', () => {
      const vid = $('#evalVideo');
      if (!vid) return;
      this.markStart = vid.currentTime;
      if (this.markEnd !== null && this.markEnd < this.markStart) this.markEnd = null;
      this._syncMark();
    });

    onClick('#btnMarkEnd', () => {
      const vid = $('#evalVideo');
      if (!vid) return;
      this.markEnd = vid.currentTime;
      // 终点早于起点时顺手对调，方便倒着拖进度条标注
      if (this.markStart !== null && this.markEnd < this.markStart) {
        [this.markStart, this.markEnd] = [this.markEnd, this.markStart];
      }
      this._syncMark();
    });

    onClick('#btnAddNormal', () => this._pushSeg('normal'));
    onClick('#btnAddFatigue', () => this._pushSeg('fatigue'));
    onClick('#btnAddIgnore', () => this._pushSeg('ignore'));
    onClick('#btnClearAnnot', () => {
      if (!this.annotation.intervals.length) {
        toastWarn('暂无标注可清空');
        return;
      }
      this.annotation.clear();
      this._paintAnnot();
      toast('已清空标注');
    });

    onClick('#btnRunEval', () => this._doEval());
    onClick('#btnCancelEval', () => {
      if (this.evaluator) this.evaluator.cancel();
    });

    onClick('#btnExportAnnot', () => this._saveAnnot());
    const annotInput = $('#fileAnnot');
    if (annotInput) {
      onClick('#btnImportAnnot', () => annotInput.click());
      annotInput.addEventListener('change', async () => {
        await this._handleAnnot(annotInput.files && annotInput.files[0]);
        annotInput.value = '';
      });
    }

    const bar = $('#annotTimeline');
    if (bar) {
      bar.addEventListener('click', (e) => {
        if (!this.videoMeta) return;
        const rect = e.currentTarget.getBoundingClientRect();
        const frac = (e.clientX - rect.left) / rect.width;
        const vid = $('#evalVideo');
        if (vid) vid.currentTime = Math.max(0, Math.min(1, frac)) * this.videoMeta.duration;
      });
    }

    // 视频评测工作区快捷键：[ 设起点，] 设终点，空格切播放/暂停
    document.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (document.body.classList.contains('sheet-open')) return;
      if (!document.querySelector('#viewReport.active')) return;
      const ws = $('#evalWorkspace');
      if (!ws || ws.hidden) return;
      const tag = e.target && e.target.tagName;
      if (/^(INPUT|SELECT|TEXTAREA|BUTTON|A|SUMMARY)$/.test(tag || '')) return;
      if (e.target && e.target.closest && e.target.closest('.history-row')) return;

      if (e.key === '[') {
        e.preventDefault();
        $('#btnMarkStart')?.click();
      } else if (e.key === ']') {
        e.preventDefault();
        $('#btnMarkEnd')?.click();
      } else if (e.code === 'Space' && tag !== 'VIDEO') {
        const vid = $('#evalVideo');
        if (!vid) return;
        e.preventDefault();
        if (vid.paused) vid.play().catch(() => {});
        else vid.pause();
      }
    });
  }

  async _handleVideo(file) {
    if (!file) return;
    try {
      const videoEl = $('#evalVideo');
      if (!this.source) this.source = new VideoFileSource(videoEl);
      const meta = await this.source.load(file);
      this.videoMeta = meta;
      $('#evalWorkspace').hidden = false;

      const sizeMb = (meta.sizeBytes / 1048576).toFixed(1);
      setText(
        $('#videoInfo'),
        `${meta.name} · ${meta.duration.toFixed(1)}s · ${meta.width}×${meta.height} · ${sizeMb}MB`
      );

      const badge = $('#evalBadge');
      setText(badge, '已导入，待标注');
      badge.className = 'badge badge-warn';

      this.annotation.clear();
      this.markStart = null;
      this.markEnd = null;
      this._syncMark();
      this._paintAnnot();
      this._checkStep();
      clear($('#evalResult'));
      toastOk('视频已载入', `时长 ${meta.duration.toFixed(1)} 秒，请先在时间轴上标注状态区间`);
    } catch (err) {
      toastError('载入失败', String((err && err.message) || err));
    }
  }

  _syncMark() {
    const show = (v) => (v === null ? '--' : v.toFixed(2) + 's');
    setText($('#markRange'), `${show(this.markStart)} ~ ${show(this.markEnd)}`);
  }

  _pushSeg(tag) {
    if (this.markStart === null || this.markEnd === null) {
      toastWarn('请先设置起点与终点', '播放到目标位置后点“设为起点”“设为终点”');
      return;
    }
    const res = this.annotation.add(this.markStart, this.markEnd, tag);
    if (res && res.error) {
      toastWarn('无法添加区间', res.error);
      return;
    }
    // 顺手把这次终点填成下段起点，连续标的时候少点一次
    this.markStart = this.markEnd;
    this.markEnd = null;
    this._syncMark();
    this._paintAnnot();
  }

  _paintAnnot() {
    const palette = {
      normal: { text: '正常', color: 'var(--ok)', soft: 'var(--ok-soft)' },
      fatigue: { text: '疲劳', color: 'var(--danger)', soft: 'var(--danger-soft)' },
      ignore: { text: '忽略', color: 'var(--text-tertiary)', soft: 'var(--fill-tertiary)' },
    };

    const bar = $('#annotTimeline');
    clear(bar);
    const dur = this.videoMeta ? this.videoMeta.duration : 0;
    const list = this.annotation.intervals;

    if (dur > 0) {
      for (let i = 0; i < list.length; i++) {
        const seg = list[i];
        const tone = palette[seg.label];
        bar.appendChild(
          el('div', {
            title: `${seg.start.toFixed(2)}s ~ ${seg.end.toFixed(2)}s · ${tone.text}`,
            style: {
              position: 'absolute',
              left: ((seg.start / dur) * 100).toFixed(2) + '%',
              width: (((seg.end - seg.start) / dur) * 100).toFixed(2) + '%',
              top: '0',
              bottom: '0',
              background: tone.color,
              opacity: seg.label === 'ignore' ? '0.35' : '0.75',
            },
          })
        );
      }
    }

    setText($('#annotCoverage'), `已标注 ${this.annotation.coverage.toFixed(1)} 秒`);

    const table = $('#annotTable');
    clear(table);
    if (!list.length) {
      table.appendChild(
        el('tbody', {}, [
          el('tr', {}, [el('td', { text: '尚无标注区间。', style: { color: 'var(--text-tertiary)' } })]),
        ])
      );
      return;
    }

    table.appendChild(
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: '起' }),
          el('th', { text: '止' }),
          el('th', { text: '时长' }),
          el('th', { text: '标签' }),
          el('th', { text: '' }),
        ]),
      ])
    );

    const tbody = el('tbody');
    for (let i = 0; i < list.length; i++) {
      const seg = list[i];
      const tone = palette[seg.label];
      tbody.appendChild(
        el('tr', {}, [
          el('td', { text: seg.start.toFixed(2) + 's' }),
          el('td', { text: seg.end.toFixed(2) + 's' }),
          el('td', { text: (seg.end - seg.start).toFixed(2) + 's' }),
          el('td', {}, [el('span.badge', { text: tone.text, style: { background: tone.soft, color: tone.color } })]),
          el('td', {}, [
            el('button.btn.btn-secondary.btn-sm', {
              text: '删除',
              onClick: () => {
                this.annotation.remove(i);
                this._paintAnnot();
              },
            }),
          ]),
        ])
      );
    }
    table.appendChild(tbody);
  }

  async _doEval() {
    if (!this.source || !this.source.ready) {
      toastWarn('请先选择视频文件');
      return;
    }
    if (this._checkStep()) {
      toastWarn('采样步长不合法', '请调小步长后重试');
      return;
    }

    if (!this.annotation.intervals.some((seg) => seg.label !== 'ignore')) {
      const ok = await toastConfirm(
        '尚未标注任何“正常 / 疲劳”区间',
        '继续将只输出算法指标，无法计算准确率、灵敏度等评估结果。是否仍要继续？',
        { confirmText: '仍要继续', cancelText: '返回标注' }
      );
      if (!ok) return;
    }

    const engine = this.getEngine();
    if (!engine || !engine.ready) {
      setText($('#evalStatus'), '正在初始化推理引擎…');
      try {
        await this.ensureEngine();
      } catch (err) {
        toastError('引擎初始化失败', String((err && err.message) || err));
        return;
      }
    }

    const startMsg = CONFIG.evaluation.calibSec > 0 ? '引擎就绪，正在标定个人基线…' : '引擎就绪，正在开始评测…';
    setText($('#evalStatus'), startMsg);
    setStyle($('#evalStatus'), 'color', 'var(--text-secondary)');

    const startBtn = $('#btnRunEval');
    const cancelBtn = $('#btnCancelEval');
    startBtn.disabled = true;
    cancelBtn.disabled = false;
    $('#evalProgressWrap').hidden = false;
    clear($('#evalResult'));

    this.evaluator = new VideoEvaluator(this.getEngine(), this.source);
    const startedAt = performance.now();

    // 评测期间锁住开始按钮、放开取消按钮，无论成功失败都在 finally 恢复
    try {
      const res = await this.evaluator.run({
        stepMs: CONFIG.evaluation.stepMs,
        calibSec: CONFIG.evaluation.calibSec,
        annotation: this.annotation,
        positiveFrom: $('#selPositiveFrom').value,
        onProgress: (done, total, tSec, phase) => {
          const pctDone = total > 0 ? (done / total) * 100 : 0;
          setStyle($('#evalProgress'), 'width', pctDone.toFixed(1) + '%');
          const msg =
            phase === 'calib'
              ? `阶段 1/2 标定个人基线 ${done}/${total} 采样点（视频 ${tSec.toFixed(1)}s）`
              : `阶段 2/2 评测中 ${done}/${total} 采样点（视频 ${tSec.toFixed(1)}s）`;
          setText($('#evalStatus'), msg);
          setStyle($('#evalStatus'), 'color', 'var(--text-secondary)');
        },
      });

      if (res.cancelled) {
        toastWarn('评测已取消');
        setText($('#evalStatus'), '已取消');
        return;
      }
      if (res.error) {
        toastError('评测失败', res.error);
        setText($('#evalStatus'), res.error);
        setStyle($('#evalStatus'), 'color', 'var(--danger)');
        return;
      }

      this.lastResult = res;
      const elapsedSec = (performance.now() - startedAt) / 1000;
      setText($('#evalStatus'), `完成，耗时 ${elapsedSec.toFixed(1)} 秒，共 ${res.samples.length} 个采样点`);

      const badge = $('#evalBadge');
      setText(badge, res.metrics ? '已完成准确率评估' : '已完成指标评测');
      badge.className = 'badge ' + (res.metrics ? 'badge-ok' : 'badge-warn');

      this._renderRes(res);
      toastOk('评测完成', res.metrics ? `灵敏度 ${pct(res.metrics.byTime.sensitivity)}` : '已输出算法指标');
    } catch (err) {
      toastError('评测异常', String((err && err.message) || err));
      console.error(err);
    } finally {
      startBtn.disabled = false;
      cancelBtn.disabled = true;
      this.evaluator = null;
    }
  }

  _renderRes(res) {
    const wrap = $('#evalResult');
    clear(wrap);

    if (!res.quality.usable) {
      wrap.appendChild(
        el('div.advice-item', {
          style: { background: 'var(--danger-soft)', color: 'var(--danger)' },
          text:
            `人脸丢失率 ${pct(res.quality.faceLostRatio)} 过高，本段视频不适合用于准确率评估。` +
            `请确认面部完整入画、光照充足后重新录制。`,
        })
      );
    }

    const calib = res.calibration;
    let calMsg;
    if (!calib.used) {
      calMsg = '已跳过个性化标定，使用通用固定阈值。';
    } else if (calib.fallback) {
      calMsg = `个性化标定未成功（${calib.reason || '有效样本不足'}），已回退通用阈值，这会降低准确率，建议视频开头保留 ${calib.durationSec}s 正视镜头的清醒片段。`;
    } else {
      calMsg = `个性化标定成功：睁眼 EAR 基线 ${num(calib.earBaseline, 4)}，闭眼阈值 ${num(calib.earCloseThresh, 4)}，质量${calib.quality}（${calib.sampleCount} 样本）。`;
    }
    wrap.appendChild(el('div.advice-item', { text: calMsg }));

    if (!res.metrics) {
      wrap.appendChild(
        el('div.advice-item', {
          text: '未提供“正常/疲劳”标注，因此只输出算法指标而无准确率评估。请在时间轴上标注后重跑。',
        })
      );
      this._makeExportBar(wrap, res);
      return;
    }

    const byTime = res.metrics.byTime;
    const timeMatrix = res.metrics.matrixTimeMs;
    const toSec = (ms) => (ms / 1000).toFixed(1) + 's';

    wrap.appendChild(
      el('div.stat-big', { style: { marginTop: '16px' } }, [
        makeStat(pct(byTime.sensitivity), '灵敏度（查全）', 'var(--ok)'),
        makeStat(pct(byTime.specificity), '特异度（抗误报）', 'var(--accent)'),
        makeStat(pct(byTime.accuracy), '准确率'),
        makeStat(num(byTime.mcc), 'MCC 相关系数'),
      ])
    );

    wrap.appendChild(el('h4', { text: '混淆矩阵（按时间加权）', style: { margin: '22px 0 10px', fontSize: '15px' } }));
    const matrixTable = el('table.tbl');
    matrixTable.appendChild(
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: '' }),
          el('th', { text: '系统判为疲劳', style: { textAlign: 'center' } }),
          el('th', { text: '系统判为正常', style: { textAlign: 'center' } }),
        ]),
      ])
    );
    matrixTable.appendChild(
      el('tbody', {}, [
        el('tr', {}, [
          el('th', { text: '人工标注：疲劳' }),
          makeCell(`TP ${toSec(timeMatrix.tp)}`, 'var(--ok-soft)', 'var(--ok)'),
          makeCell(`FN ${toSec(timeMatrix.fn)}`, 'var(--danger-soft)', 'var(--danger)'),
        ]),
        el('tr', {}, [
          el('th', { text: '人工标注：正常' }),
          makeCell(`FP ${toSec(timeMatrix.fp)}`, 'var(--caution-soft)', 'var(--caution)'),
          makeCell(`TN ${toSec(timeMatrix.tn)}`, 'var(--ok-soft)', 'var(--ok)'),
        ]),
      ])
    );
    wrap.appendChild(matrixTable);
    wrap.appendChild(
      el('p.t-caption', {
        style: { marginTop: '8px' },
        text:
          `FN（漏报）是安全相关系统最需要关注的一格：这段时间你确实疲劳，但系统没有报警。` +
          `FP（误报）影响使用体验但不涉及安全。`,
      })
    );

    wrap.appendChild(el('h4', { text: '完整指标', style: { margin: '22px 0 10px', fontSize: '15px' } }));
    const rows = [
      ['准确率 Accuracy', pct(byTime.accuracy), '整体判对比例。类别不平衡时会虚高，不能单看'],
      ['灵敏度 / 召回率 Sensitivity', pct(byTime.sensitivity), '真实疲劳中被检出的比例，本场景首要指标'],
      ['特异度 Specificity', pct(byTime.specificity), '正常状态中未被误报的比例'],
      ['查准率 / 精确率 Precision', pct(byTime.precision), '系统报疲劳时确实疲劳的比例'],
      ['平衡准确率 Balanced Accuracy', pct(byTime.balancedAcc), '灵敏度与特异度的算术平均，抗不平衡'],
      ['F1 分数', num(byTime.f1), '查准率与查全率的调和平均'],
      ["Youden's J 指数", num(byTime.youdenJ), '灵敏度+特异度−1，0 等于随机猜测'],
      ['Matthews 相关系数 MCC', num(byTime.mcc), '相关系数（−1~1），适合类别不平衡场景'],
      ['漏报率 / 假负率 FNR', pct(byTime.fnr), '真实疲劳被判为正常的比例'],
      ['误报率 / 假正率 FPR', pct(byTime.fpr), '正常被判为疲劳的比例'],
    ];
    const metricsTable = el('table.tbl');
    metricsTable.appendChild(
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: '指标' }),
          el('th', { text: '数值', style: { textAlign: 'center' } }),
          el('th', { text: '含义' }),
        ]),
      ])
    );
    metricsTable.appendChild(
      el(
        'tbody',
        {},
        rows.map(([k, v, desc]) =>
          el('tr', {}, [
            el('td', { text: k }),
            el('td', { text: v, style: { textAlign: 'center', fontWeight: '700' } }),
            el('td', { text: desc, style: { color: 'var(--text-secondary)' } }),
          ])
        )
      )
    );
    wrap.appendChild(metricsTable);

    if (res.sweep) {
      wrap.appendChild(el('h4', { text: '疲劳判定起始等级对比', style: { margin: '22px 0 10px', fontSize: '15px' } }));
      const sweepTbl = el('table.tbl');
      sweepTbl.appendChild(
        el('thead', {}, [
          el('tr', {}, [
            el('th', { text: '正类定义' }),
            el('th', { text: '灵敏度', style: { textAlign: 'center' } }),
            el('th', { text: '特异度', style: { textAlign: 'center' } }),
            el('th', { text: '平衡准确率', style: { textAlign: 'center' } }),
            el('th', { text: 'MCC', style: { textAlign: 'center' } }),
          ]),
        ])
      );

      const activeFrom = res.config.positiveFrom;
      const tbody = el('tbody');
      res.sweep.forEach((row) => {
        const hit = row.positiveFrom === activeFrom;
        tbody.appendChild(
          el('tr', { style: hit ? { background: 'var(--accent-soft)', fontWeight: '600' } : null }, [
            el('td', { text: row.label + (hit ? '（当前）' : '') }),
            el('td', { text: pct(row.sensitivity), style: { textAlign: 'center' } }),
            el('td', { text: pct(row.specificity), style: { textAlign: 'center' } }),
            el('td', { text: pct(row.balancedAcc), style: { textAlign: 'center' } }),
            el('td', { text: num(row.mcc), style: { textAlign: 'center' } }),
          ])
        );
      });
      sweepTbl.appendChild(tbody);
      wrap.appendChild(sweepTbl);
    }

    if (res.latency && res.latency.events.length) {
      const delay = res.latency;
      wrap.appendChild(el('h4', { text: '响应延迟', style: { margin: '22px 0 10px', fontSize: '15px' } }));
      wrap.appendChild(
        el('div.stat-big', {}, [
          makeStat(Number.isFinite(delay.meanLatencySec) ? delay.meanLatencySec.toFixed(1) + 's' : '--', '平均延迟'),
          makeStat(
            Number.isFinite(delay.medianLatencySec) ? delay.medianLatencySec.toFixed(1) + 's' : '--',
            '中位延迟'
          ),
          makeStat(`${delay.detectedCount}/${delay.events.length}`, '检出/总区间'),
          makeStat(String(delay.missedCount), '漏检区间', delay.missedCount > 0 ? 'var(--danger)' : undefined),
        ])
      );
    }

    wrap.appendChild(el('h4', { text: '结论', style: { margin: '22px 0 10px', fontSize: '15px' } }));
    const advList = el('div.advice-list');
    for (const line of summarize(res.metrics, res.latency)) {
      advList.appendChild(el('div.advice-item', { text: line }));
    }
    wrap.appendChild(advList);

    this._makeExportBar(wrap, res);
  }

  _makeExportBar(wrap, res) {
    wrap.appendChild(
      el('div.lab-export-bar.no-print', {}, [
        el('div.controls-group', {}, [
          el('span.controls-label', { text: '导出' }),
          el('button.btn.btn-secondary.btn-sm', { onClick: () => this._saveJson(res) }, [
            svgIcon('i-download'),
            document.createTextNode('评测报告 JSON'),
          ]),
          el('button.btn.btn-secondary.btn-sm', { onClick: () => this._saveSamples(res) }, [
            svgIcon('i-download'),
            document.createTextNode('逐点数据 CSV'),
          ]),
          el('button.btn.btn-secondary.btn-sm', { onClick: () => this._saveMetrics(res) }, [
            svgIcon('i-download'),
            document.createTextNode('指标汇总 CSV'),
          ]),
        ]),
      ])
    );
  }

  // 兼容旧版未把 truth 写进逐点样本的结果对象，必要时回查区间表
  _findTruth(res, tSec) {
    if (typeof res?.samples?.find === 'function') {
      const found = res.samples.find((pt) => Math.abs(pt.tSec - tSec) < 1e-6 && pt.truth);
      if (found && found.truth) return found.truth;
    }
    const annotation = Array.isArray(res?.annotation) ? IntervalAnnotation.fromJSON(res.annotation) : null;
    return annotation ? annotation.labelAt(tSec) || 'unlabeled' : 'unlabeled';
  }

  _saveJson(res) {
    const payload = {
      meta: {
        product: '面部多特征融合驾驶员疲劳检测系统',
        kind: '视频离线评测报告',
        exportedAt: new Date().toISOString(),
        note: '视频仅在本机解码，本文件不含任何图像数据。标签来自人工区间标注。',
      },
      video: res.video,
      file: res.file,
      config: { ...res.config, algorithmConfig: { window: CONFIG.window, event: CONFIG.event, fusion: CONFIG.fusion } },
      calibration: res.calibration,
      annotation: Array.isArray(res.annotation) ? res.annotation : [],
      labelStats: res.labelStats,
      metrics: res.metrics,
      sweep: res.sweep,
      latency: res.latency,
      quality: res.quality,
      summary: res.summary,
      conclusion: res.metrics ? summarize(res.metrics, res.latency) : [],
      samples: res.samples,
      events: res.events,
    };
    downloadFile(timestampName('视频评测报告', 'json'), JSON.stringify(payload, null, 2), 'application/json');
    toastOk('已导出评测报告 JSON');
  }

  _saveSamples(res) {
    const rows = [
      EVAL_SAMPLE_COLUMNS.map((c) => c.zh)
        .map(csvCell)
        .join(','),
    ];
    for (let i = 0; i < res.samples.length; i++) {
      const pt = res.samples[i];
      const truthKey = pt.truth || this._findTruth(res, pt.tSec);
      const item = {
        tSec: pt.tSec,
        truth: TRUTH_KEY_TO_ZH[truthKey] || truthKey,
        pred: LEVEL_KEY_TO_ZH[pt.level] || pt.level,
        score: pt.score,
        raw: pt.raw,
        perclos: pt.perclos,
        perclosReady: pt.perclosReady ? 1 : 0,
        maxClosureMs: pt.maxClosureMs,
        currentClosureMs: pt.currentClosureMs,
        blinkRate: pt.blinkRate,
        avgBlinkMs: pt.avgBlinkMs ?? '',
        yawnRate: pt.yawnRate,
        nodRate: pt.nodRate,
        headDevRatio: pt.headDevRatio,
        ear: pt.ear ?? '',
        mar: pt.mar ?? '',
        pitch: pt.pitch ?? '',
        yaw: pt.yaw ?? '',
        facePresent: pt.facePresent,
        dataValid: pt.dataValid,
      };
      rows.push(EVAL_SAMPLE_COLUMNS.map((c) => csvCell(item[c.key])).join(','));
    }
    downloadFile(timestampName('视频评测逐点数据', 'csv'), '\ufeff' + rows.join('\r\n'), 'text/csv;charset=utf-8');
    toastOk('已导出逐点数据 CSV', `${res.samples.length} 行`);
  }

  _saveMetrics(res) {
    if (!res.metrics) {
      toastWarn('无准确率指标可导出', '请先完成标注再评测');
      return;
    }

    const byTime = res.metrics.byTime;
    const byCount = res.metrics.byCount;
    const timeMatrix = res.metrics.matrixTimeMs;
    const rows = [['指标', '按时间加权', '按采样点计数']];
    const round6 = (v) => (Number.isFinite(v) ? Number(v.toFixed(6)) : '');
    const pushRow = (k, a, b) => rows.push([k, round6(a), round6(b)]);

    pushRow('准确率 Accuracy', byTime.accuracy, byCount.accuracy);
    pushRow('灵敏度 / 召回率 Sensitivity', byTime.sensitivity, byCount.sensitivity);
    pushRow('特异度 Specificity', byTime.specificity, byCount.specificity);
    pushRow('查准率 / 精确率 Precision', byTime.precision, byCount.precision);
    pushRow('阴性预测值 NPV', byTime.npv, byCount.npv);
    pushRow('平衡准确率 Balanced Accuracy', byTime.balancedAcc, byCount.balancedAcc);
    pushRow('F1 分数', byTime.f1, byCount.f1);
    pushRow("Youden's J 指数", byTime.youdenJ, byCount.youdenJ);
    pushRow('Matthews 相关系数 MCC', byTime.mcc, byCount.mcc);
    pushRow('漏报率 / 假负率 FNR', byTime.fnr, byCount.fnr);
    pushRow('误报率 / 假正率 FPR', byTime.fpr, byCount.fpr);

    rows.push(['真正例 TP（时间列为毫秒）', Math.round(timeMatrix.tp), res.metrics.matrix.tp]);
    rows.push(['假正例 FP（时间列为毫秒）', Math.round(timeMatrix.fp), res.metrics.matrix.fp]);
    rows.push(['真负例 TN（时间列为毫秒）', Math.round(timeMatrix.tn), res.metrics.matrix.tn]);
    rows.push(['假负例 FN（时间列为毫秒）', Math.round(timeMatrix.fn), res.metrics.matrix.fn]);

    if (res.latency) {
      rows.push(['平均响应延迟(秒)', round6(res.latency.meanLatencySec), '']);
      rows.push(['响应延迟中位数(秒)', round6(res.latency.medianLatencySec), '']);
      rows.push(['已检出的疲劳区间数', res.latency.detectedCount, '']);
      rows.push(['漏检的疲劳区间数', res.latency.missedCount, '']);
    }

    const csv = '\ufeff' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
    downloadFile(timestampName('视频评测指标汇总', 'csv'), csv, 'text/csv;charset=utf-8');
    toastOk('已导出指标汇总 CSV');
  }

  _saveAnnot() {
    if (!this.annotation.intervals.length) {
      toastWarn('尚无标注可导出');
      return;
    }
    const payload = {
      video: this.videoMeta ? { name: this.videoMeta.name, duration: this.videoMeta.duration } : null,
      createdAt: new Date().toISOString(),
      labelScheme: { normal: '正常/清醒', fatigue: '疲劳（轻度及以上）', ignore: '不计入评估' },
      note: '标签来自人工区间标注（正常 / 疲劳 / 忽略）。',
      intervals: this.annotation.toJSON(),
    };
    downloadFile(timestampName('人工标注', 'json'), JSON.stringify(payload, null, 2), 'application/json');
    toastOk('已导出标注');
  }

  async _handleAnnot(file) {
    if (!file) return;
    try {
      if (file.size <= 0) throw new Error('所选标注文件为空。');
      if (file.size > 2 * 1024 * 1024) throw new Error('标注文件超过 2MB 安全限制。');
      if (file.type && file.type !== 'application/json' && !/\.json$/i.test(file.name)) {
        throw new Error('请选择 JSON 格式的标注文件。');
      }

      const parsed = JSON.parse(await file.text());
      const list = Array.isArray(parsed) ? parsed : parsed.intervals;
      if (!Array.isArray(list)) {
        toastError('标注文件格式不正确', '缺少 intervals 数组');
        return;
      }

      this.annotation = IntervalAnnotation.fromJSON(list);
      this._paintAnnot();

      if (parsed.video && this.videoMeta && parsed.video.name !== this.videoMeta.name) {
        toastWarn('标注与当前视频可能不匹配', `标注来自“${parsed.video.name}”`);
      } else {
        toastOk('标注已导入', `${this.annotation.intervals.length} 个区间`);
      }
    } catch (err) {
      toastError('导入失败', String((err && err.message) || err));
    }
  }
}

function getCfg(path) {
  const parts = path.split('.');
  let cur = CONFIG;
  for (let i = 0; i < parts.length; i++) cur = cur[parts[i]];
  return cur;
}

function setCfg(path, val) {
  const parts = path.split('.');
  const leaf = parts.pop();
  let cur = CONFIG;
  for (const part of parts) cur = cur[part];
  cur[leaf] = val;
}

function makeStat(v, label, color) {
  return el('div.stat-item', {}, [
    el('div.n', { text: String(v), style: color ? { color } : null }),
    el('div.l', { text: label }),
  ]);
}

function makeCell(txt, bg, color) {
  return el('td', {
    text: txt,
    style: { textAlign: 'center', background: bg, color, fontWeight: '700' },
  });
}
