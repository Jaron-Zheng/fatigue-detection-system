import { $, el, clear, setText } from '../util/dom.js';
import { fmtDuration } from '../util/math.js';
import { CONFIG } from '../config.js';
import { SENSITIVITY_PARAMS, runSensitivity, runAblation, replaySession, parseSessionCsv } from '../core/analysis.js';
import { downloadFile, timestampName, csvCell } from '../core/recorder.js';
import { toastOk, toastWarn, toastError } from './toast.js';

const lvNames = { awake: '清醒', mild: '轻度', moderate: '中度', severe: '重度' };
const lvCls = { awake: 'badge-ok', mild: 'badge-warn', moderate: 'badge-caution', severe: 'badge-danger' };

export class AnalysisPanel {
  constructor(getSamples) {
    this.getSamples = getSamples;
    this.lastResult = null;
    this.lastKind = null;
    this.replaySamples = null;
    this._initSelect();
    this._bindEvents();
  }

  _initSelect() {
    const sel = $('#selSensParam');
    if (!sel) return;
    clear(sel);
    Object.entries(SENSITIVITY_PARAMS).forEach(([k, d]) => {
      sel.appendChild(el('option', { value: k, text: `${d.label}${d.unit ? '（' + d.unit + '）' : ''}` }));
    });
    this._syncDesc();
  }

  _syncDesc() {
    const sel = $('#selSensParam');
    const def = SENSITIVITY_PARAMS[sel ? sel.value : null];
    setText($('#sensDesc'), def ? def.desc : '');
  }

  _bindEvents() {
    const sel = $('#selSensParam');
    if (sel) sel.addEventListener('change', () => this._syncDesc());

    const bSens = $('#btnRunSens');
    if (bSens) bSens.addEventListener('click', () => this.runSensitivity());
    const bAbl = $('#btnRunAblation');
    if (bAbl) bAbl.addEventListener('click', () => this.runAblation());
    const bExp = $('#btnExportAnalysis');
    if (bExp) bExp.addEventListener('click', () => this.exportResult());

    const bPick = $('#btnPickReplay');
    const inp = $('#fileReplay');
    if (bPick && inp) {
      bPick.addEventListener('click', () => inp.click());
      inp.addEventListener('change', async () => {
        await this._handleReplay(inp.files && inp.files[0]);
        // 清空 value，防止重复选同一个文件不触发 change
        inp.value = '';
      });
    }
  }

  _pickSamples() {
    if (this.replaySamples && this.replaySamples.length > 1) return this.replaySamples;
    return this.getSamples();
  }

  runSensitivity() {
    const data = this._pickSamples();
    const key = $('#selSensParam').value;
    // 跑完消融会覆盖说明栏，切回敏感性分析时写回当前参数说明
    this._syncDesc();
    const res = runSensitivity(data, key);
    if (res.error) {
      toastWarn('无法运行分析', res.error);
      return;
    }
    this.lastResult = res;
    this.lastKind = 'sensitivity';
    this._drawSens(res);
    toastOk('敏感性分析完成', `${res.label}：扫描 ${res.rows.length} 个候选值`);
  }

  _drawSens(res) {
    const tbl = $('#sensTable');
    clear(tbl);
    tbl.appendChild(
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: `${res.label}${res.unit ? ' (' + res.unit + ')' : ''}` }),
          el('th', { text: '会话结论', style: { textAlign: 'center' } }),
          el('th', { text: '平均指数', style: { textAlign: 'right' } }),
          el('th', { text: '峰值指数', style: { textAlign: 'right' } }),
          el('th', { text: '疲劳时间占比', style: { textAlign: 'right' } }),
          el('th', { text: '重度占比', style: { textAlign: 'right' } }),
          el('th', {
            text: '兜底占比',
            style: { textAlign: 'right' },
            title: '危险闭眼安全兜底规则生效的时间占比。该值高说明结论主要由兜底规则决定，此时其他参数的影响会被掩盖',
          }),
          el('th', { text: '等级跃迁', style: { textAlign: 'right' } }),
        ]),
      ])
    );

    const tb = el('tbody');
    for (let i = 0; i < res.rows.length; i++) {
      const r = res.rows[i];
      const txt = Number.isInteger(r.value) ? String(r.value) : r.value.toFixed(3).replace(/0+$/, '');
      tb.appendChild(
        el('tr', { style: r.isCurrent ? { background: 'var(--accent-soft)', fontWeight: '600' } : null }, [
          el('td', { text: r.isCurrent ? `${txt}（当前）` : txt }),
          el('td', { style: { textAlign: 'center' } }, [
            el('span.badge', { class: lvCls[r.worstLevel] || '', text: lvNames[r.worstLevel] || r.worstLevel }),
          ]),
          el('td', { style: { textAlign: 'right' }, text: r.avgScore.toFixed(1) }),
          el('td', { style: { textAlign: 'right' }, text: r.peakScore.toFixed(0) }),
          el('td', { style: { textAlign: 'right' }, text: (r.fatigueRatio * 100).toFixed(1) + '%' }),
          el('td', { style: { textAlign: 'right' }, text: (r.ratios.severe * 100).toFixed(1) + '%' }),
          el('td', {
            style: { textAlign: 'right', color: r.overrideRatio > 0.3 ? 'var(--caution)' : 'var(--text-tertiary)' },
            text: (r.overrideRatio * 100).toFixed(1) + '%',
          }),
          el('td', { style: { textAlign: 'right' }, text: String(r.alarms) }),
        ])
      );
    }
    tbl.appendChild(tb);

    const box = $('#sensConclusion');
    clear(box);
    const lines = [];
    if (res.type === 'monotonic') {
      const dir = res.slope < 0 ? '下降' : '上升';
      lines.push(
        `该参数为单调权衡型：取值每增加 1${res.unit ? res.unit : ''}，疲劳时间占比约${dir} ` +
          `${Math.abs(res.slope).toFixed(2)} 个百分点。它不存在"稳定平台区"，` +
          `也没有客观最优值——取低值预警更早但虚警更多，取高值更稳但可能漏报。` +
          `当前默认值 ${fmtNum(res.current)}${res.unit || ''}，默认取向偏向提前预警。`
      );
    } else if (res.plateau) {
      const hit = res.current >= res.plateau.from && res.current <= res.plateau.to;
      lines.push(
        `稳定平台区约为 ${fmtNum(res.plateau.from)} – ${fmtNum(res.plateau.to)}（共 ${res.plateau.count} 个候选值结论一致），` +
          `当前默认值 ${fmtNum(res.current)} ${hit ? '落在该区间内，说明结论对参数扰动不敏感' : '未落在该区间内，建议复核默认值'}。`
      );
    } else {
      lines.push('未识别出明显的稳定平台区：结论对该参数较敏感，调整时建议结合实际场景验证。');
    }

    const avgOvr = res.rows.reduce((s, r) => s + r.overrideRatio, 0) / res.rows.length;
    if (avgOvr > 0.25) {
      lines.push(
        `本次会话中安全兜底规则平均生效 ${(avgOvr * 100).toFixed(0)}% 的时间（存在多次危险闭眼），` +
          `分数在这些时段被直接钳制，因此该参数的影响被部分掩盖。` +
          `若要单独考察此参数，建议改用一段不含危险闭眼（持续闭眼均短于 ${(CONFIG.event.criticalClosureMs / 1000).toFixed(1)}s）的会话数据。`
      );
    }

    const head = res.rows[0];
    const tail = res.rows[res.rows.length - 1];
    lines.push(
      `取值下界 ${fmtNum(head.value)} 时疲劳占比 ${(head.fatigueRatio * 100).toFixed(1)}%、结论「${lvNames[head.worstLevel]}」；` +
        `上界 ${fmtNum(tail.value)} 时疲劳占比 ${(tail.fatigueRatio * 100).toFixed(1)}%、结论「${lvNames[tail.worstLevel]}」。`
    );
    lines.forEach((t) => box.appendChild(el('div.advice-item', { text: t })));
  }

  runAblation() {
    const res = runAblation(this._pickSamples());
    if (res.error) {
      toastWarn('无法运行消融实验', res.error);
      return;
    }
    this.lastResult = res;
    this.lastKind = 'ablation';

    const tbl = $('#sensTable');
    clear(tbl);
    tbl.appendChild(
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: '移除的指标' }),
          el('th', { text: '原权重', style: { textAlign: 'right' } }),
          el('th', { text: '平均指数', style: { textAlign: 'right' } }),
          el('th', { text: 'Δ平均', style: { textAlign: 'right' } }),
          el('th', { text: '峰值', style: { textAlign: 'right' } }),
          el('th', { text: '疲劳占比', style: { textAlign: 'right' } }),
          el('th', { text: '结论', style: { textAlign: 'center' } }),
        ]),
      ])
    );

    const tb = el('tbody');
    tb.appendChild(
      el('tr', { style: { background: 'var(--accent-soft)', fontWeight: '600' } }, [
        el('td', { text: '（完整模型，基线）' }),
        el('td', { style: { textAlign: 'right' }, text: '—' }),
        el('td', { style: { textAlign: 'right' }, text: res.base.avgScore.toFixed(1) }),
        el('td', { style: { textAlign: 'right' }, text: '—' }),
        el('td', { style: { textAlign: 'right' }, text: res.base.peakScore.toFixed(0) }),
        el('td', { style: { textAlign: 'right' }, text: ((1 - res.base.ratios.awake) * 100).toFixed(1) + '%' }),
        el('td', { style: { textAlign: 'center' } }, [
          el('span.badge', { class: lvCls[res.base.worstLevel] || '', text: lvNames[res.base.worstLevel] }),
        ]),
      ])
    );
    for (const r of res.rows) {
      const d = r.deltaAvg;
      tb.appendChild(
        el('tr', {}, [
          el('td', { text: r.label }),
          el('td', { style: { textAlign: 'right' }, text: r.weight.toFixed(2) }),
          el('td', { style: { textAlign: 'right' }, text: r.avgScore.toFixed(1) }),
          el('td', {
            style: { textAlign: 'right', color: d < -1 ? 'var(--danger)' : 'var(--text-secondary)' },
            text: (d >= 0 ? '+' : '') + d.toFixed(1),
          }),
          el('td', { style: { textAlign: 'right' }, text: r.peakScore.toFixed(0) }),
          el('td', { style: { textAlign: 'right' }, text: (r.fatigueRatio * 100).toFixed(1) + '%' }),
          el('td', { style: { textAlign: 'center' } }, [
            el('span.badge', { class: lvCls[r.worstLevel] || '', text: lvNames[r.worstLevel] }),
          ]),
        ])
      );
    }
    tbl.appendChild(tb);

    const box = $('#sensConclusion');
    clear(box);
    const top = res.rows[0];
    const bottom = res.rows[res.rows.length - 1];
    const zeros = res.rows.filter((x) => Math.abs(x.deltaAvg) < 0.05);

    box.appendChild(
      el('div.advice-item', {
        text:
          `扣除「${top.label}」后平均指数下降最多（${top.deltaAvg.toFixed(1)} 分），` +
          `说明它在本次会话中贡献最大；扣除「${bottom.label}」影响最小（${bottom.deltaAvg.toFixed(1)} 分）。`,
      })
    );
    if (zeros.length) {
      box.appendChild(
        el('div.advice-item', {
          text:
            `以下指标在本次会话中贡献为零：${zeros.map((x) => x.label).join('、')}。` +
            `这通常说明该行为在本段数据里没有出现（例如驾驶员全程没有打哈欠），` +
            `而不是指标本身无效——不能据此删除该指标。`,
        })
      );
    }
    box.appendChild(
      el('div.advice-item', {
        text:
          '方法说明：消融采用"扣除贡献"语义，分母保持完整权重之和，因此 Δ 必然为负或零。' +
          '若改用"权重置零后重新归一化"，权重会被重新分配给其他指标，可能出现移除某项后分数反而升高的反直觉结果。' +
          '消融结论依赖具体会话内容，建议在多种典型场景下分别对比。',
      })
    );
    setText($('#sensDesc'), '权重消融实验：逐项扣除某指标的贡献，观察会话结论如何变化。');
    toastOk('消融实验完成', `已对 ${res.rows.length} 个指标逐项评估`);
  }

  // 导入失败必须清掉旧的 replaySamples，否则后续分析会偷偷拿上一份文件算
  _failReplay(title, detail, line) {
    toastError(title, detail);
    setText($('#replayInfo'), line);
    this.replaySamples = null;
    const tag = $('#replayBadge');
    if (tag) {
      setText(tag, '未导入');
      tag.className = 'badge';
    }
  }

  async _handleReplay(file) {
    if (!file) return;
    try {
      if (file.size <= 0) throw new Error('所选 CSV 文件为空。');
      if (file.size > 32 * 1024 * 1024) {
        throw new Error('CSV 超过 32MB 安全限制。请导入由本系统导出的单次会话文件。');
      }
      if (file.type && !['text/csv', 'application/csv', 'text/plain'].includes(file.type) && !/\.csv$/i.test(file.name)) {
        throw new Error('请选择 CSV 格式的会话文件。');
      }
      const parsed = parseSessionCsv(await file.text());
      if (parsed.error) {
        this._failReplay('CSV 解析失败', parsed.error, '解析失败：' + parsed.error);
        return;
      }
      const res = replaySession(parsed.samples, {});
      if (!res.valid) {
        this._failReplay('无法复现该文件', res.reason || '样本不足，至少需要 2 个采样点', '复现失败：' + (res.reason || '样本不足'));
        return;
      }
      this.replaySamples = parsed.samples;

      setText(
        $('#replayInfo'),
        `${file.name} · ${parsed.samples.length} 个采样点 · ${parsed.columns} 列${parsed.skipped ? ` · 跳过 ${parsed.skipped} 行无效数据` : ''}`
      );
      const tag = $('#replayBadge');
      if (tag) {
        setText(tag, '已导入并复现');
        tag.className = 'badge badge-ok';
      }

      const box = $('#replayResult');
      clear(box);
      box.appendChild(
        el('div.stat-big', {}, [
          makeStat(fmtDuration(parsed.samples[parsed.samples.length - 1].t), '会话时长'),
          makeStat(res.avgScore.toFixed(1), '平均疲劳指数'),
          makeStat(res.peakScore.toFixed(0), '峰值疲劳指数'),
          makeStat(lvNames[res.worstLevel] || res.worstLevel, '重算结论'),
        ])
      );
      box.appendChild(
        el('div.advice-item', {
          style: { marginTop: '14px' },
          text:
            `离线重算使用与实时检测完全相同的融合算法：清醒 ${(res.ratios.awake * 100).toFixed(1)}%、` +
            `轻度 ${(res.ratios.mild * 100).toFixed(1)}%、中度 ${(res.ratios.moderate * 100).toFixed(1)}%、` +
            `重度 ${(res.ratios.severe * 100).toFixed(1)}%，等级跃迁 ${res.alarms} 次。` +
            `后续的敏感性分析与消融实验将基于这份导入数据运行。`,
        })
      );
      toastOk('已导入并复现', `${parsed.samples.length} 个采样点，结论：${lvNames[res.worstLevel]}`);
    } catch (err) {
      toastError('读取文件失败', String((err && err.message) || err));
    }
  }

  exportResult() {
    if (!this.lastResult) {
      toastWarn('暂无可导出的结果', '请先运行敏感性分析或消融实验');
      return;
    }
    const res = this.lastResult;
    let rows;
    let fname;
    if (this.lastKind === 'sensitivity') {
      rows = [
        ['参数名', '取值', '是否当前默认值(1=是)', '会话结论', '平均疲劳指数', '峰值疲劳指数', '疲劳时间占比', '重度时间占比', '等级跃迁次数'],
      ];
      for (const r of res.rows) {
        rows.push([
          res.label || res.param,
          r.value,
          r.isCurrent ? 1 : 0,
          lvNames[r.worstLevel] || r.worstLevel,
          Number(r.avgScore.toFixed(2)),
          Number(r.peakScore.toFixed(2)),
          Number(r.fatigueRatio.toFixed(4)),
          Number(r.ratios.severe.toFixed(4)),
          r.alarms,
        ]);
      }
      fname = timestampName(`敏感性分析_${res.label || res.param}`, 'csv');
    } else {
      rows = [
        ['被扣除的指标', '原权重', '平均疲劳指数', '平均指数变化量', '峰值疲劳指数', '疲劳时间占比', '疲劳占比变化量', '会话结论'],
        [
          '完整模型(基线)',
          '',
          Number(res.base.avgScore.toFixed(2)),
          0,
          Number(res.base.peakScore.toFixed(2)),
          Number((1 - res.base.ratios.awake).toFixed(4)),
          0,
          lvNames[res.base.worstLevel] || res.base.worstLevel,
        ],
      ];
      for (const r of res.rows) {
        rows.push([
          r.label || r.key,
          r.weight,
          Number(r.avgScore.toFixed(2)),
          Number(r.deltaAvg.toFixed(2)),
          Number(r.peakScore.toFixed(2)),
          Number(r.fatigueRatio.toFixed(4)),
          Number(r.deltaFatigueRatio.toFixed(4)),
          lvNames[r.worstLevel] || r.worstLevel,
        ]);
      }
      fname = timestampName('权重消融实验', 'csv');
    }
    const csv = '\ufeff' + rows.map((line) => line.map(csvCell).join(',')).join('\r\n');
    downloadFile(fname, csv, 'text/csv;charset=utf-8');
    toastOk('已导出分析结果', fname);
  }
}

function makeStat(val, label) {
  return el('div.stat-item', {}, [el('div.n', { text: String(val) }), el('div.l', { text: label })]);
}

function fmtNum(v) {
  return Number.isInteger(v) ? String(v) : String(Number(v.toFixed(4)));
}
