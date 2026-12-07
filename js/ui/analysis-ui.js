// 报告页离线分析面板：参数敏感性、权重消融与 CSV 离线复现
import { $, el, clear, setText } from '../util/dom.js';
import { fmtDuration } from '../util/math.js';
import { CONFIG } from '../config.js';
import { SENSITIVITY_PARAMS, runSensitivity, runAblation, replaySession, parseSessionCsv } from '../core/analysis.js';
import { downloadFile, timestampName, csvCell } from '../core/recorder.js';
import { toastOk, toastWarn, toastError } from './toast.js';

const levelNames = { awake: '清醒', mild: '轻度', moderate: '中度', severe: '重度' };
const levelBadgeCls = { awake: 'badge-ok', mild: 'badge-warn', moderate: 'badge-caution', severe: 'badge-danger' };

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
    const picker = $('#selSensParam');
    if (!picker) return;
    clear(picker);
    for (const [key, item] of Object.entries(SENSITIVITY_PARAMS)) {
      const unitTxt = item.unit ? '（' + item.unit + '）' : '';
      picker.appendChild(el('option', { value: key, text: `${item.label}${unitTxt}` }));
    }
    this._syncDesc();
  }

  _syncDesc() {
    const picker = $('#selSensParam');
    const meta = picker ? SENSITIVITY_PARAMS[picker.value] : undefined;
    setText($('#sensDesc'), meta ? meta.desc : '');
  }

  _bindEvents() {
    const picker = $('#selSensParam');
    if (picker) picker.addEventListener('change', () => this._syncDesc());

    const sensBtn = $('#btnRunSens');
    if (sensBtn) sensBtn.addEventListener('click', () => this.runSensitivity());
    const ablationBtn = $('#btnRunAblation');
    if (ablationBtn) ablationBtn.addEventListener('click', () => this.runAblation());
    const exportBtn = $('#btnExportAnalysis');
    if (exportBtn) exportBtn.addEventListener('click', () => this.exportResult());

    const pickBtn = $('#btnPickReplay');
    const fileEl = $('#fileReplay');
    if (pickBtn && fileEl) {
      pickBtn.addEventListener('click', () => fileEl.click());
      fileEl.addEventListener('change', async () => {
        await this._handleReplay(fileEl.files && fileEl.files[0]);
        // 不清 value 的话，下次再选同名文件浏览器不会派发 change
        fileEl.value = '';
      });
    }
  }

  // 优先用刚导入的离线 CSV 样本，没导入过再退回当前实时会话样本
  _pickSamples() {
    const hasReplay = this.replaySamples && this.replaySamples.length > 1;
    return hasReplay ? this.replaySamples : this.getSamples();
  }

  runSensitivity() {
    const samples = this._pickSamples();
    const paramKey = $('#selSensParam').value;
    // 消融实验会改写上面的说明文字，这里顺手还原成当前参数的介绍
    this._syncDesc();
    const out = runSensitivity(samples, paramKey);
    if (out.error) {
      toastWarn('无法运行分析', out.error);
      return;
    }
    this.lastResult = out;
    this.lastKind = 'sensitivity';
    this._drawSens(out);
    toastOk('敏感性分析完成', `${out.label}：扫描 ${out.rows.length} 个候选值`);
  }

  _drawSens(res) {
    const table = $('#sensTable');
    clear(table);
    table.appendChild(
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

    const tbody = el('tbody');
    for (const row of res.rows) {
      // 顺手清掉小数末尾无意义的 0，如 0.100 -> 0.1
      const valStr = Number.isInteger(row.value) ? String(row.value) : row.value.toFixed(3).replace(/0+$/, '');
      tbody.appendChild(
        el('tr', { style: row.isCurrent ? { background: 'var(--accent-soft)', fontWeight: '600' } : null }, [
          el('td', { text: row.isCurrent ? `${valStr}（当前）` : valStr }),
          el('td', { style: { textAlign: 'center' } }, [
            el('span.badge', {
              class: levelBadgeCls[row.worstLevel] || '',
              text: levelNames[row.worstLevel] || row.worstLevel,
            }),
          ]),
          el('td', { style: { textAlign: 'right' }, text: row.avgScore.toFixed(1) }),
          el('td', { style: { textAlign: 'right' }, text: row.peakScore.toFixed(0) }),
          el('td', { style: { textAlign: 'right' }, text: (row.fatigueRatio * 100).toFixed(1) + '%' }),
          el('td', { style: { textAlign: 'right' }, text: (row.ratios.severe * 100).toFixed(1) + '%' }),
          el('td', {
            style: { textAlign: 'right', color: row.overrideRatio > 0.3 ? 'var(--caution)' : 'var(--text-tertiary)' },
            text: (row.overrideRatio * 100).toFixed(1) + '%',
          }),
          el('td', { style: { textAlign: 'right' }, text: String(row.alarms) }),
        ])
      );
    }
    table.appendChild(tbody);

    const wrap = $('#sensConclusion');
    clear(wrap);
    const notes = [];
    if (res.type === 'monotonic') {
      const dir = res.slope < 0 ? '下降' : '上升';
      notes.push(
        `该参数为单调权衡型：取值每增加 1${res.unit || ''}，疲劳时间占比约${dir} ` +
          `${Math.abs(res.slope).toFixed(2)} 个百分点。它不存在“稳定平台区”，` +
          `也没有客观最优值：取低值预警更早但虚警更多，取高值更稳但可能漏报。` +
          `当前默认值 ${fmtNum(res.current)}${res.unit || ''}，默认取向偏向提前预警。`
      );
    } else if (res.plateau) {
      const inRange = res.current >= res.plateau.from && res.current <= res.plateau.to;
      notes.push(
        `稳定平台区约为 ${fmtNum(res.plateau.from)} – ${fmtNum(res.plateau.to)}（共 ${res.plateau.count} 个候选值结论一致），` +
          `当前默认值 ${fmtNum(res.current)} ${inRange ? '落在该区间内，说明结论对参数扰动不敏感' : '未落在该区间内，建议复核默认值'}。`
      );
    } else {
      notes.push('未识别出明显的稳定平台区：结论对该参数较敏感，调整时建议结合实际场景验证。');
    }

    let overrideSum = 0;
    for (let i = 0; i < res.rows.length; i++) overrideSum += res.rows[i].overrideRatio;
    const overrideMean = overrideSum / res.rows.length;
    if (overrideMean > 0.25) {
      notes.push(
        `本次会话中安全兜底规则平均生效 ${(overrideMean * 100).toFixed(0)}% 的时间（存在多次危险闭眼），` +
          `分数在这些时段被直接钳制，因此该参数的影响被部分掩盖。` +
          `若要单独考察此参数，建议改用一段不含危险闭眼（持续闭眼均短于 ${(CONFIG.event.criticalClosureMs / 1000).toFixed(1)}s）的会话数据。`
      );
    }

    const first = res.rows[0];
    const last = res.rows[res.rows.length - 1];
    notes.push(
      `取值下界 ${fmtNum(first.value)} 时疲劳占比 ${(first.fatigueRatio * 100).toFixed(1)}%、结论“${levelNames[first.worstLevel]}”；` +
        `上界 ${fmtNum(last.value)} 时疲劳占比 ${(last.fatigueRatio * 100).toFixed(1)}%、结论“${levelNames[last.worstLevel]}”。`
    );
    for (const note of notes) wrap.appendChild(el('div.advice-item', { text: note }));
  }

  // 按“扣除贡献”口径跑权重消融，看每项拿掉后掉多少分
  runAblation() {
    const res = runAblation(this._pickSamples());
    if (res.error) {
      toastWarn('无法运行消融实验', res.error);
      return;
    }
    this.lastResult = res;
    this.lastKind = 'ablation';

    const table = $('#sensTable');
    clear(table);
    table.appendChild(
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

    const tbody = el('tbody');
    const baseRatio = ((1 - res.base.ratios.awake) * 100).toFixed(1) + '%';
    tbody.appendChild(
      el('tr', { style: { background: 'var(--accent-soft)', fontWeight: '600' } }, [
        el('td', { text: '（完整模型，基线）' }),
        el('td', { style: { textAlign: 'right' }, text: '—' }),
        el('td', { style: { textAlign: 'right' }, text: res.base.avgScore.toFixed(1) }),
        el('td', { style: { textAlign: 'right' }, text: '—' }),
        el('td', { style: { textAlign: 'right' }, text: res.base.peakScore.toFixed(0) }),
        el('td', { style: { textAlign: 'right' }, text: baseRatio }),
        el('td', { style: { textAlign: 'center' } }, [
          el('span.badge', {
            class: levelBadgeCls[res.base.worstLevel] || '',
            text: levelNames[res.base.worstLevel],
          }),
        ]),
      ])
    );
    for (let i = 0; i < res.rows.length; i++) {
      const row = res.rows[i];
      const delta = row.deltaAvg;
      tbody.appendChild(
        el('tr', {}, [
          el('td', { text: row.label }),
          el('td', { style: { textAlign: 'right' }, text: row.weight.toFixed(2) }),
          el('td', { style: { textAlign: 'right' }, text: row.avgScore.toFixed(1) }),
          el('td', {
            style: { textAlign: 'right', color: delta < -1 ? 'var(--danger)' : 'var(--text-secondary)' },
            text: (delta >= 0 ? '+' : '') + delta.toFixed(1),
          }),
          el('td', { style: { textAlign: 'right' }, text: row.peakScore.toFixed(0) }),
          el('td', { style: { textAlign: 'right' }, text: (row.fatigueRatio * 100).toFixed(1) + '%' }),
          el('td', { style: { textAlign: 'center' } }, [
            el('span.badge', { class: levelBadgeCls[row.worstLevel] || '', text: levelNames[row.worstLevel] }),
          ]),
        ])
      );
    }
    table.appendChild(tbody);

    const wrap = $('#sensConclusion');
    clear(wrap);
    const first = res.rows[0];
    const last = res.rows[res.rows.length - 1];
    const idle = res.rows.filter((item) => Math.abs(item.deltaAvg) < 0.05);

    wrap.appendChild(
      el('div.advice-item', {
        text:
          `扣除“${first.label}”后平均指数下降最多（${first.deltaAvg.toFixed(1)} 分），` +
          `说明它在本次会话中贡献最大；扣除“${last.label}”影响最小（${last.deltaAvg.toFixed(1)} 分）。`,
      })
    );
    if (idle.length) {
      wrap.appendChild(
        el('div.advice-item', {
          text:
            `以下指标在本次会话中贡献为零：${idle.map((item) => item.label).join('、')}。` +
            `这通常说明该行为在本段数据里没有出现（例如驾驶员全程没有打哈欠），` +
            `而不是指标本身无效，不能据此删除该指标。`,
        })
      );
    }
    wrap.appendChild(
      el('div.advice-item', {
        text:
          '方法说明：消融采用“扣除贡献”语义，分母保持完整权重之和，因此 Δ 必然为负或零。' +
          '若改用“权重置零后重新归一化”，权重会被重新分配给其他指标，可能出现移除某项后分数反而升高的反直觉结果。' +
          '消融结论依赖具体会话内容，建议在多种典型场景下分别对比。',
      })
    );
    setText($('#sensDesc'), '权重消融实验：逐项扣除某指标的贡献，观察会话结论如何变化。');
    toastOk('消融实验完成', `已对 ${res.rows.length} 个指标逐项评估`);
  }

  // 导入出错时得把旧的 replaySamples 清掉，免得后面点分析还在用上次那份数据
  _failReplay(title, detail, line) {
    toastError(title, detail);
    setText($('#replayInfo'), line);
    this.replaySamples = null;
    const badge = $('#replayBadge');
    if (badge) {
      setText(badge, '未导入');
      badge.className = 'badge';
    }
  }

  async _handleReplay(file) {
    if (!file) return;
    try {
      if (file.size <= 0) throw new Error('所选 CSV 文件为空。');
      if (file.size > 32 * 1024 * 1024) {
        throw new Error('CSV 超过 32MB 安全限制。请导入由本系统导出的单次会话文件。');
      }
      const okMime = ['text/csv', 'application/csv', 'text/plain'].includes(file.type);
      if (file.type && !okMime && !/\.csv$/i.test(file.name)) {
        throw new Error('请选择 CSV 格式的会话文件。');
      }
      const csv = parseSessionCsv(await file.text());
      if (csv.error) {
        this._failReplay('CSV 解析失败', csv.error, '解析失败：' + csv.error);
        return;
      }
      const out = replaySession(csv.samples, {});
      if (!out.valid) {
        this._failReplay(
          '无法复现该文件',
          out.reason || '样本不足，至少需要 2 个采样点',
          '复现失败：' + (out.reason || '样本不足')
        );
        return;
      }
      this.replaySamples = csv.samples;

      const skipTxt = csv.skipped ? ` · 跳过 ${csv.skipped} 行无效数据` : '';
      setText($('#replayInfo'), `${file.name} · ${csv.samples.length} 个采样点 · ${csv.columns} 列${skipTxt}`);
      const badge = $('#replayBadge');
      if (badge) {
        setText(badge, '已导入并复现');
        badge.className = 'badge badge-ok';
      }

      const wrap = $('#replayResult');
      clear(wrap);
      const lastSample = csv.samples[csv.samples.length - 1];
      wrap.appendChild(
        el('div.stat-big', {}, [
          makeStat(fmtDuration(lastSample.t), '会话时长'),
          makeStat(out.avgScore.toFixed(1), '平均疲劳指数'),
          makeStat(out.peakScore.toFixed(0), '峰值疲劳指数'),
          makeStat(levelNames[out.worstLevel] || out.worstLevel, '重算结论'),
        ])
      );
      wrap.appendChild(
        el('div.advice-item', {
          style: { marginTop: '14px' },
          text:
            `离线重算使用与实时检测完全相同的融合算法：清醒 ${(out.ratios.awake * 100).toFixed(1)}%、` +
            `轻度 ${(out.ratios.mild * 100).toFixed(1)}%、中度 ${(out.ratios.moderate * 100).toFixed(1)}%、` +
            `重度 ${(out.ratios.severe * 100).toFixed(1)}%，等级跃迁 ${out.alarms} 次。` +
            `后续的敏感性分析与消融实验将基于这份导入数据运行。`,
        })
      );
      toastOk('已导入并复现', `${csv.samples.length} 个采样点，结论：${levelNames[out.worstLevel]}`);
    } catch (err) {
      toastError('读取文件失败', String((err && err.message) || err));
    }
  }

  // 把最近一次敏感性或消融结果存成带 BOM 的 CSV
  exportResult() {
    if (!this.lastResult) {
      toastWarn('暂无可导出的结果', '请先运行敏感性分析或消融实验');
      return;
    }
    const cur = this.lastResult;
    let rows;
    let fileName;
    if (this.lastKind === 'sensitivity') {
      rows = [
        [
          '参数名',
          '取值',
          '是否当前默认值(1=是)',
          '会话结论',
          '平均疲劳指数',
          '峰值疲劳指数',
          '疲劳时间占比',
          '重度时间占比',
          '等级跃迁次数',
        ],
      ];
      cur.rows.forEach((row) => {
        rows.push([
          cur.label || cur.param,
          row.value,
          row.isCurrent ? 1 : 0,
          levelNames[row.worstLevel] || row.worstLevel,
          Number(row.avgScore.toFixed(2)),
          Number(row.peakScore.toFixed(2)),
          Number(row.fatigueRatio.toFixed(4)),
          Number(row.ratios.severe.toFixed(4)),
          row.alarms,
        ]);
      });
      fileName = timestampName(`敏感性分析_${cur.label || cur.param}`, 'csv');
    } else {
      rows = [
        [
          '被扣除的指标',
          '原权重',
          '平均疲劳指数',
          '平均指数变化量',
          '峰值疲劳指数',
          '疲劳时间占比',
          '疲劳占比变化量',
          '会话结论',
        ],
        [
          '完整模型(基线)',
          '',
          Number(cur.base.avgScore.toFixed(2)),
          0,
          Number(cur.base.peakScore.toFixed(2)),
          Number((1 - cur.base.ratios.awake).toFixed(4)),
          0,
          levelNames[cur.base.worstLevel] || cur.base.worstLevel,
        ],
      ];
      cur.rows.forEach((row) => {
        rows.push([
          row.label || row.key,
          row.weight,
          Number(row.avgScore.toFixed(2)),
          Number(row.deltaAvg.toFixed(2)),
          Number(row.peakScore.toFixed(2)),
          Number(row.fatigueRatio.toFixed(4)),
          Number(row.deltaFatigueRatio.toFixed(4)),
          levelNames[row.worstLevel] || row.worstLevel,
        ]);
      });
      fileName = timestampName('权重消融实验', 'csv');
    }
    const csv = '\ufeff' + rows.map((line) => line.map(csvCell).join(',')).join('\r\n');
    downloadFile(fileName, csv, 'text/csv;charset=utf-8');
    toastOk('已导出分析结果', fileName);
  }
}

function makeStat(num, label) {
  return el('div.stat-item', {}, [el('div.n', { text: String(num) }), el('div.l', { text: label })]);
}

function fmtNum(n) {
  if (Number.isInteger(n)) return String(n);
  return String(Number(n.toFixed(4)));
}
