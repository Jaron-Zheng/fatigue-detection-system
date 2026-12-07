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
    const wrap = $('#evalSliders');
    if (!wrap) return;
    clear(wrap);
    this.sliderRefs = {};

    const specs = [
      ['evaluation.stepMs', '采样步长', 40, 400, 20, ' 毫秒'],
      ['evaluation.calibSec', '标定时长', 0, 20, 1, ' 秒'],
    ];

    for (const [path, label, min, max, step, unit] of specs) {
      const cur = getCfg(path);
      const badge = el('span.slider-value', { text: `${cur}${unit}` });
      const inp = el('input.slider', {
        type: 'range',
        min: String(min),
        max: String(max),
        step: String(step),
        value: String(cur),
        'aria-label': label,
      });

      const paintFill = () => {
        const p = ((Number(inp.value) - min) / (max - min)) * 100;
        inp.style.setProperty('--pct', p.toFixed(1) + '%');
      };
      paintFill();

      inp.addEventListener('input', () => {
        const v = Number(inp.value);
        setCfg(path, v);
        badge.textContent = v === 0 && path === 'evaluation.calibSec' ? '跳过标定' : `${v}${unit}`;
        paintFill();
        this._checkStep();
      });

      wrap.appendChild(el('div.slider-row', {}, [el('span.slider-label', { text: label }), badge, inp]));
      this.sliderRefs[path] = inp;
    }

    this._checkStep();
  }

  // 步长大于间断阈值时相邻样本全当掉线，PERCLOS 累不起来
  _checkStep() {
    const st = $('#evalStatus');
    if (!st) return;

    if (CONFIG.evaluation.stepMs > CONFIG.window.maxSampleGapMs) {
      setText(
        st,
        `步长 ${CONFIG.evaluation.stepMs} 毫秒已超过观测间断阈值 ${CONFIG.window.maxSampleGapMs} 毫秒，` +
          `每帧都会被判为间断，PERCLOS 将无法累积。请调小步长。`
      );
      setStyle(st, 'color', 'var(--danger)');
      return true;
    }

    let tip = '';
    if (this.videoMeta) {
      tip = `预计 ${Math.ceil((this.videoMeta.duration * 1000) / CONFIG.evaluation.stepMs)} 个采样点`;
    }
    setText(st, tip);
    setStyle(st, 'color', 'var(--text-tertiary)');
    return false;
  }

  _bindEvents() {
    const pick = $('#btnPickVideo');
    const fileVid = $('#fileVideo');
    if (pick && fileVid) {
      pick.addEventListener('click', () => fileVid.click());
      fileVid.addEventListener('change', async () => {
        await this._handleVideo(fileVid.files && fileVid.files[0]);
        fileVid.value = '';
      });
    }

    function bindClick(sel, cb) {
      const node = $(sel);
      if (node) node.addEventListener('click', cb);
    }

    bindClick('#btnMarkStart', () => {
      const vid = $('#evalVideo');
      if (!vid) return;
      this.markStart = vid.currentTime;
      if (this.markEnd !== null && this.markEnd < this.markStart) this.markEnd = null;
      this._syncMark();
    });

    bindClick('#btnMarkEnd', () => {
      const vid = $('#evalVideo');
      if (!vid) return;
      this.markEnd = vid.currentTime;
      if (this.markStart !== null && this.markEnd < this.markStart) {
        const tmp = this.markStart;
        this.markStart = this.markEnd;
        this.markEnd = tmp;
      }
      this._syncMark();
    });

    bindClick('#btnAddNormal', () => this._pushSeg('normal'));
    bindClick('#btnAddFatigue', () => this._pushSeg('fatigue'));
    bindClick('#btnAddIgnore', () => this._pushSeg('ignore'));
    bindClick('#btnClearAnnot', () => {
      if (!this.annotation.intervals.length) {
        toastWarn('暂无标注可清空');
        return;
      }
      this.annotation.clear();
      this._paintAnnot();
      toast('已清空标注');
    });

    bindClick('#btnRunEval', () => this._doEval());
    bindClick('#btnCancelEval', () => {
      if (this.evaluator) this.evaluator.cancel();
    });

    bindClick('#btnExportAnnot', () => this._saveAnnot());
    const fileAnnot = $('#fileAnnot');
    if (fileAnnot) {
      bindClick('#btnImportAnnot', () => fileAnnot.click());
      fileAnnot.addEventListener('change', async () => {
        await this._handleAnnot(fileAnnot.files && fileAnnot.files[0]);
        fileAnnot.value = '';
      });
    }

    const tl = $('#annotTimeline');
    if (tl) {
      tl.addEventListener('click', (e) => {
        if (!this.videoMeta) return;
        const rect = e.currentTarget.getBoundingClientRect();
        const f = (e.clientX - rect.left) / rect.width;
        const vid = $('#evalVideo');
        if (vid) vid.currentTime = Math.max(0, Math.min(1, f)) * this.videoMeta.duration;
      });
    }
  }

  async _handleVideo(file) {
    if (!file) return;
    try {
      const vid = $('#evalVideo');
      if (!this.source) this.source = new VideoFileSource(vid);
      const meta = await this.source.load(file);
      this.videoMeta = meta;
      $('#evalWorkspace').hidden = false;

      const mb = (meta.sizeBytes / 1048576).toFixed(1);
      setText($('#videoInfo'), `${meta.name} · ${meta.duration.toFixed(1)}s · ${meta.width}×${meta.height} · ${mb}MB`);

      const b = $('#evalBadge');
      setText(b, '已导入，待标注');
      b.className = 'badge badge-warn';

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
    const fmt = (v) => (v === null ? '--' : v.toFixed(2) + 's');
    setText($('#markRange'), `${fmt(this.markStart)} ~ ${fmt(this.markEnd)}`);
  }

  _pushSeg(tag) {
    if (this.markStart === null || this.markEnd === null) {
      toastWarn('请先设置起点与终点', '播放到目标位置后点「设为起点」「设为终点」');
      return;
    }
    const ret = this.annotation.add(this.markStart, this.markEnd, tag);
    if (ret && ret.error) {
      toastWarn('无法添加区间', ret.error);
      return;
    }
    // 终点顺手接成下段起点，连续打标省点一下
    this.markStart = this.markEnd;
    this.markEnd = null;
    this._syncMark();
    this._paintAnnot();
  }

  _paintAnnot() {
    const tagStyle = {
      normal: { text: '正常', color: 'var(--ok)', soft: 'var(--ok-soft)' },
      fatigue: { text: '疲劳', color: 'var(--danger)', soft: 'var(--danger-soft)' },
      ignore: { text: '忽略', color: 'var(--text-tertiary)', soft: 'var(--fill-tertiary)' },
    };

    const tl = $('#annotTimeline');
    clear(tl);
    const dur = this.videoMeta ? this.videoMeta.duration : 0;
    const arr = this.annotation.intervals;

    if (dur > 0) {
      for (const seg of arr) {
        const st = tagStyle[seg.label];
        tl.appendChild(
          el('div', {
            title: `${seg.start.toFixed(2)}s ~ ${seg.end.toFixed(2)}s · ${st.text}`,
            style: {
              position: 'absolute',
              left: ((seg.start / dur) * 100).toFixed(2) + '%',
              width: (((seg.end - seg.start) / dur) * 100).toFixed(2) + '%',
              top: '0',
              bottom: '0',
              background: st.color,
              opacity: seg.label === 'ignore' ? '0.35' : '0.75',
            },
          })
        );
      }
    }

    setText($('#annotCoverage'), `已标注 ${this.annotation.coverage.toFixed(1)} 秒`);

    const tbl = $('#annotTable');
    clear(tbl);
    if (!arr.length) {
      tbl.appendChild(
        el('tbody', {}, [el('tr', {}, [el('td', { text: '尚无标注区间。', style: { color: 'var(--text-tertiary)' } })])])
      );
      return;
    }

    tbl.appendChild(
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

    const tb = el('tbody');
    arr.forEach((seg, idx) => {
      const st = tagStyle[seg.label];
      tb.appendChild(
        el('tr', {}, [
          el('td', { text: seg.start.toFixed(2) + 's' }),
          el('td', { text: seg.end.toFixed(2) + 's' }),
          el('td', { text: (seg.end - seg.start).toFixed(2) + 's' }),
          el('td', {}, [el('span.badge', { text: st.text, style: { background: st.soft, color: st.color } })]),
          el('td', {}, [
            el('button.btn.btn-secondary.btn-sm', {
              text: '删除',
              onClick: () => {
                this.annotation.remove(idx);
                this._paintAnnot();
              },
            }),
          ]),
        ])
      );
    });
    tbl.appendChild(tb);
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
        '尚未标注任何"正常 / 疲劳"区间',
        '继续将只输出算法指标，无法计算准确率、灵敏度等评估结果。是否仍要继续？',
        { confirmText: '仍要继续', cancelText: '返回标注' }
      );
      if (!ok) return;
    }

    const eng = this.getEngine();
    if (!eng || !eng.ready) {
      setText($('#evalStatus'), '正在初始化推理引擎…');
      try {
        await this.ensureEngine();
      } catch (err) {
        toastError('引擎初始化失败', String((err && err.message) || err));
        return;
      }
    }

    setText($('#evalStatus'), CONFIG.evaluation.calibSec > 0 ? '引擎就绪，正在标定个人基线…' : '引擎就绪，正在开始评测…');
    setStyle($('#evalStatus'), 'color', 'var(--text-secondary)');

    const runBtn = $('#btnRunEval');
    const stopBtn = $('#btnCancelEval');
    runBtn.disabled = true;
    stopBtn.disabled = false;
    $('#evalProgressWrap').hidden = false;
    clear($('#evalResult'));

    this.evaluator = new VideoEvaluator(this.getEngine(), this.source);
    const t0 = performance.now();

    try {
      const res = await this.evaluator.run({
        stepMs: CONFIG.evaluation.stepMs,
        calibSec: CONFIG.evaluation.calibSec,
        annotation: this.annotation,
        positiveFrom: $('#selPositiveFrom').value,
        onProgress: (done, total, tSec, phase) => {
          const p = total > 0 ? (done / total) * 100 : 0;
          setStyle($('#evalProgress'), 'width', p.toFixed(1) + '%');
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
      const cost = (performance.now() - t0) / 1000;
      setText($('#evalStatus'), `完成，耗时 ${cost.toFixed(1)} 秒，共 ${res.samples.length} 个采样点`);

      const b = $('#evalBadge');
      setText(b, res.metrics ? '已完成准确率评估' : '已完成指标评测');
      b.className = 'badge ' + (res.metrics ? 'badge-ok' : 'badge-warn');

      this._renderRes(res);
      toastOk('评测完成', res.metrics ? `灵敏度 ${pct(res.metrics.byTime.sensitivity)}` : '已输出算法指标');
    } catch (err) {
      toastError('评测异常', String((err && err.message) || err));
      console.error(err);
    } finally {
      runBtn.disabled = false;
      stopBtn.disabled = true;
      this.evaluator = null;
    }
  }

  _renderRes(res) {
    const box = $('#evalResult');
    clear(box);

    if (!res.quality.usable) {
      box.appendChild(
        el('div.advice-item', {
          style: { background: 'var(--danger-soft)', color: 'var(--danger)' },
          text:
            `人脸丢失率 ${pct(res.quality.faceLostRatio)} 过高，本段视频不适合用于准确率评估。` +
            `请确认面部完整入画、光照充足后重新录制。`,
        })
      );
    }

    const cal = res.calibration;
    let calMsg;
    if (!cal.used) {
      calMsg = '已跳过个性化标定，使用通用固定阈值。';
    } else if (cal.fallback) {
      calMsg = `个性化标定未成功（${cal.reason || '有效样本不足'}），已回退通用阈值——这会降低准确率，建议视频开头保留 ${cal.durationSec}s 正视镜头的清醒片段。`;
    } else {
      calMsg = `个性化标定成功：睁眼 EAR 基线 ${num(cal.earBaseline, 4)}，闭眼阈值 ${num(cal.earCloseThresh, 4)}，质量${cal.quality}（${cal.sampleCount} 样本）。`;
    }
    box.appendChild(el('div.advice-item', { text: calMsg }));

    if (!res.metrics) {
      box.appendChild(
        el('div.advice-item', {
          text: '未提供「正常/疲劳」标注，因此只输出算法指标而无准确率评估。请在时间轴上标注后重跑。',
        })
      );
      this._makeExportBar(box, res);
      return;
    }

    const bt = res.metrics.byTime;
    const mm = res.metrics.matrixTimeMs;
    const sec = (ms) => (ms / 1000).toFixed(1) + 's';

    box.appendChild(
      el('div.stat-big', { style: { marginTop: '16px' } }, [
        makeStat(pct(bt.sensitivity), '灵敏度（查全）', 'var(--ok)'),
        makeStat(pct(bt.specificity), '特异度（抗误报）', 'var(--accent)'),
        makeStat(pct(bt.accuracy), '准确率'),
        makeStat(num(bt.mcc), 'MCC 相关系数'),
      ])
    );

    box.appendChild(el('h4', { text: '混淆矩阵（按时间加权）', style: { margin: '22px 0 10px', fontSize: '15px' } }));
    const matTbl = el('table.tbl');
    matTbl.appendChild(
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: '' }),
          el('th', { text: '系统判为疲劳', style: { textAlign: 'center' } }),
          el('th', { text: '系统判为正常', style: { textAlign: 'center' } }),
        ]),
      ])
    );
    matTbl.appendChild(
      el('tbody', {}, [
        el('tr', {}, [
          el('th', { text: '人工标注：疲劳' }),
          makeCell(`TP ${sec(mm.tp)}`, 'var(--ok-soft)', 'var(--ok)'),
          makeCell(`FN ${sec(mm.fn)}`, 'var(--danger-soft)', 'var(--danger)'),
        ]),
        el('tr', {}, [
          el('th', { text: '人工标注：正常' }),
          makeCell(`FP ${sec(mm.fp)}`, 'var(--caution-soft)', 'var(--caution)'),
          makeCell(`TN ${sec(mm.tn)}`, 'var(--ok-soft)', 'var(--ok)'),
        ]),
      ])
    );
    box.appendChild(matTbl);
    box.appendChild(
      el('p.t-caption', {
        style: { marginTop: '8px' },
        text:
          `FN（漏报）是安全相关系统最需要关注的一格：这段时间你确实疲劳，但系统没有报警。` +
          `FP（误报）影响使用体验但不涉及安全。`,
      })
    );

    box.appendChild(el('h4', { text: '完整指标', style: { margin: '22px 0 10px', fontSize: '15px' } }));
    const specs = [
      ['准确率 Accuracy', pct(bt.accuracy), '整体判对比例。类别不平衡时会虚高，不能单看'],
      ['灵敏度 Sensitivity / Recall', pct(bt.sensitivity), '真实疲劳中被检出的比例，本场景首要指标'],
      ['特异度 Specificity', pct(bt.specificity), '正常状态中未被误报的比例'],
      ['查准率 Precision', pct(bt.precision), '系统报疲劳时确实疲劳的比例'],
      ['平衡准确率 Balanced Acc.', pct(bt.balancedAcc), '灵敏度与特异度的算术平均，抗不平衡'],
      ['F1 分数', num(bt.f1), '查准率与查全率的调和平均'],
      ["Youden's J", num(bt.youdenJ), '灵敏度+特异度−1，0 等于随机猜测'],
      ['MCC', num(bt.mcc), 'Matthews 相关系数（−1~1），适合类别不平衡场景'],
      ['漏报率 FNR', pct(bt.fnr), '真实疲劳被判为正常的比例'],
      ['误报率 FPR', pct(bt.fpr), '正常被判为疲劳的比例'],
    ];
    const detTbl = el('table.tbl');
    detTbl.appendChild(
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: '指标' }),
          el('th', { text: '数值', style: { textAlign: 'center' } }),
          el('th', { text: '含义' }),
        ]),
      ])
    );
    detTbl.appendChild(
      el(
        'tbody',
        {},
        specs.map(([k, v, desc]) =>
          el('tr', {}, [
            el('td', { text: k }),
            el('td', { text: v, style: { textAlign: 'center', fontWeight: '700' } }),
            el('td', { text: desc, style: { color: 'var(--text-secondary)' } }),
          ])
        )
      )
    );
    box.appendChild(detTbl);

    if (res.sweep) {
      box.appendChild(el('h4', { text: '疲劳判定起始等级对比', style: { margin: '22px 0 10px', fontSize: '15px' } }));
      const swTbl = el('table.tbl');
      swTbl.appendChild(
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

      const curFrom = res.config.positiveFrom;
      const tb = el('tbody');
      for (const row of res.sweep) {
        const hit = row.positiveFrom === curFrom;
        tb.appendChild(
          el('tr', { style: hit ? { background: 'var(--accent-soft)', fontWeight: '600' } : null }, [
            el('td', { text: row.label + (hit ? '（当前）' : '') }),
            el('td', { text: pct(row.sensitivity), style: { textAlign: 'center' } }),
            el('td', { text: pct(row.specificity), style: { textAlign: 'center' } }),
            el('td', { text: pct(row.balancedAcc), style: { textAlign: 'center' } }),
            el('td', { text: num(row.mcc), style: { textAlign: 'center' } }),
          ])
        );
      }
      swTbl.appendChild(tb);
      box.appendChild(swTbl);
    }

    if (res.latency && res.latency.events.length) {
      const lat = res.latency;
      box.appendChild(el('h4', { text: '响应延迟', style: { margin: '22px 0 10px', fontSize: '15px' } }));
      box.appendChild(
        el('div.stat-big', {}, [
          makeStat(Number.isFinite(lat.meanLatencySec) ? lat.meanLatencySec.toFixed(1) + 's' : '--', '平均延迟'),
          makeStat(Number.isFinite(lat.medianLatencySec) ? lat.medianLatencySec.toFixed(1) + 's' : '--', '中位延迟'),
          makeStat(`${lat.detectedCount}/${lat.events.length}`, '检出/总区间'),
          makeStat(String(lat.missedCount), '漏检区间', lat.missedCount > 0 ? 'var(--danger)' : undefined),
        ])
      );
    }

    box.appendChild(el('h4', { text: '结论', style: { margin: '22px 0 10px', fontSize: '15px' } }));
    summarize(res.metrics, res.latency).forEach((s) => box.appendChild(el('div.advice-item', { text: s })));

    this._makeExportBar(box, res);
  }

  _makeExportBar(box, res) {
    box.appendChild(
      el('div.controls.no-print', { style: { marginTop: '20px' } }, [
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

  _findTruth(res, tSec) {
    if (typeof res?.samples?.find === 'function') {
      const hit = res.samples.find((pt) => Math.abs(pt.tSec - tSec) < 1e-6 && pt.truth);
      if (hit && hit.truth) return hit.truth;
    }
    const rebuilt = Array.isArray(res?.annotation) ? IntervalAnnotation.fromJSON(res.annotation) : null;
    return rebuilt ? rebuilt.labelAt(tSec) || 'unlabeled' : 'unlabeled';
  }

  _saveJson(res) {
    const data = {
      meta: {
        product: '基于面部多特征融合的Web端驾驶员疲劳检测系统',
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
    downloadFile(timestampName('视频评测报告', 'json'), JSON.stringify(data, null, 2), 'application/json');
    toastOk('已导出评测报告 JSON');
  }

  _saveSamples(res) {
    const lines = [EVAL_SAMPLE_COLUMNS.map((c) => c.zh).map(csvCell).join(',')];
    for (const pt of res.samples) {
      const tk = pt.truth || this._findTruth(res, pt.tSec);
      const rec = {
        tSec: pt.tSec,
        truth: TRUTH_KEY_TO_ZH[tk] || tk,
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
      lines.push(EVAL_SAMPLE_COLUMNS.map((c) => csvCell(rec[c.key])).join(','));
    }
    downloadFile(timestampName('视频评测逐点数据', 'csv'), '\ufeff' + lines.join('\r\n'), 'text/csv;charset=utf-8');
    toastOk('已导出逐点数据 CSV', `${res.samples.length} 行`);
  }

  _saveMetrics(res) {
    if (!res.metrics) {
      toastWarn('无准确率指标可导出', '请先完成标注再评测');
      return;
    }

    const bt = res.metrics.byTime;
    const bc = res.metrics.byCount;
    const mm = res.metrics.matrixTimeMs;
    const out = [['指标', '按时间加权', '按采样点计数']];
    const fix = (v) => (Number.isFinite(v) ? Number(v.toFixed(6)) : '');
    const add = (k, a, b) => out.push([k, fix(a), fix(b)]);

    add('准确率 Accuracy', bt.accuracy, bc.accuracy);
    add('灵敏度/召回率 Sensitivity', bt.sensitivity, bc.sensitivity);
    add('特异度 Specificity', bt.specificity, bc.specificity);
    add('精确率 Precision', bt.precision, bc.precision);
    add('阴性预测值 NPV', bt.npv, bc.npv);
    add('F1 分数', bt.f1, bc.f1);
    add('平衡准确率 Balanced Accuracy', bt.balancedAcc, bc.balancedAcc);
    add('Youden J 指数', bt.youdenJ, bc.youdenJ);
    add('马修斯相关系数 MCC', bt.mcc, bc.mcc);
    add('假正率 FPR', bt.fpr, bc.fpr);
    add('假负率 FNR', bt.fnr, bc.fnr);

    out.push(['真正例 TP（时间列为毫秒）', Math.round(mm.tp), res.metrics.matrix.tp]);
    out.push(['假正例 FP（时间列为毫秒）', Math.round(mm.fp), res.metrics.matrix.fp]);
    out.push(['真负例 TN（时间列为毫秒）', Math.round(mm.tn), res.metrics.matrix.tn]);
    out.push(['假负例 FN（时间列为毫秒）', Math.round(mm.fn), res.metrics.matrix.fn]);

    if (res.latency) {
      out.push(['平均响应延迟(秒)', fix(res.latency.meanLatencySec), '']);
      out.push(['响应延迟中位数(秒)', fix(res.latency.medianLatencySec), '']);
      out.push(['已检出的疲劳区间数', res.latency.detectedCount, '']);
      out.push(['漏检的疲劳区间数', res.latency.missedCount, '']);
    }

    const csv = '\ufeff' + out.map((r) => r.map(csvCell).join(',')).join('\r\n');
    downloadFile(timestampName('视频评测指标汇总', 'csv'), csv, 'text/csv;charset=utf-8');
    toastOk('已导出指标汇总 CSV');
  }

  _saveAnnot() {
    if (!this.annotation.intervals.length) {
      toastWarn('尚无标注可导出');
      return;
    }
    const data = {
      video: this.videoMeta ? { name: this.videoMeta.name, duration: this.videoMeta.duration } : null,
      createdAt: new Date().toISOString(),
      labelScheme: { normal: '正常/清醒', fatigue: '疲劳（轻度及以上）', ignore: '不计入评估' },
      note: '标签来自人工区间标注（正常 / 疲劳 / 忽略）。',
      intervals: this.annotation.toJSON(),
    };
    downloadFile(timestampName('人工标注', 'json'), JSON.stringify(data, null, 2), 'application/json');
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

      const data = JSON.parse(await file.text());
      const raw = Array.isArray(data) ? data : data.intervals;
      if (!Array.isArray(raw)) {
        toastError('标注文件格式不正确', '缺少 intervals 数组');
        return;
      }

      this.annotation = IntervalAnnotation.fromJSON(raw);
      this._paintAnnot();

      if (data.video && this.videoMeta && data.video.name !== this.videoMeta.name) {
        toastWarn('标注与当前视频可能不匹配', `标注来自「${data.video.name}」`);
      } else {
        toastOk('标注已导入', `${this.annotation.intervals.length} 个区间`);
      }
    } catch (err) {
      toastError('导入失败', String((err && err.message) || err));
    }
  }
}

function getCfg(path) {
  let cur = CONFIG;
  for (const k of path.split('.')) cur = cur[k];
  return cur;
}

function setCfg(path, val) {
  const arr = path.split('.');
  const last = arr.pop();
  let cur = CONFIG;
  for (let i = 0; i < arr.length; i++) cur = cur[arr[i]];
  cur[last] = val;
}

function makeStat(val, label, color) {
  return el('div.stat-item', {}, [
    el('div.n', { text: String(val), style: color ? { color } : null }),
    el('div.l', { text: label }),
  ]);
}

function makeCell(text, bg, color) {
  return el('td', {
    text,
    style: { textAlign: 'center', background: bg, color, fontWeight: '700' },
  });
}
