// 离线评测指标计算：混淆矩阵、ROC/PR 曲线、单 PERCLOS 基线与首次检出延迟
export const POSITIVE_FROM = {
  mild: ['mild', 'moderate', 'severe'],
  moderate: ['moderate', 'severe'],
  severe: ['severe'],
};

export const pct = (x, digits = 1) => (Number.isFinite(x) ? (x * 100).toFixed(digits) + '%' : '--');
export const num = (x, digits = 3) => (Number.isFinite(x) ? x.toFixed(digits) : '--');

// 同时按样本数和时长累计混淆矩阵
export function computeMetrics(pairs, positiveFrom = 'mild') {
  const posKeys = POSITIVE_FROM[positiveFrom] || POSITIVE_FROM.mild;
  const countMatrix = { tp: 0, fp: 0, tn: 0, fn: 0 };
  const timeMatrix = { tp: 0, fp: 0, tn: 0, fn: 0 };
  let ignored = 0;
  let unlabeled = 0;

  for (const cur of pairs) {
    if (cur.truth === 'ignore') {
      ignored++;
      continue;
    }
    if (cur.truth !== 'normal' && cur.truth !== 'fatigue') {
      unlabeled++;
      continue;
    }
    const isPos = cur.truth === 'fatigue';
    const predPos = posKeys.includes(cur.pred);
    const weightMs = Number.isFinite(cur.weightMs) ? cur.weightMs : 0;

    if (isPos) {
      if (predPos) {
        countMatrix.tp++;
        timeMatrix.tp += weightMs;
      } else {
        countMatrix.fn++;
        timeMatrix.fn += weightMs;
      }
    } else if (predPos) {
      countMatrix.fp++;
      timeMatrix.fp += weightMs;
    } else {
      countMatrix.tn++;
      timeMatrix.tn += weightMs;
    }
  }

  return {
    matrix: countMatrix,
    matrixTimeMs: timeMatrix,
    counts: {
      evaluated: countMatrix.tp + countMatrix.fp + countMatrix.tn + countMatrix.fn,
      ignored,
      unlabeled,
      total: pairs.length,
    },
    byCount: calcStats(countMatrix),
    byTime: calcStats(timeMatrix),
    positiveFrom,
  };
}

/**
 * 分别以轻/中/重度作为正类起点重算时间加权指标
 * 给报告页的阈值对比表用
 */
export function sweepPositiveThreshold(pairs) {
  const labelMap = { mild: '轻度及以上', moderate: '中度及以上', severe: '仅重度' };
  return ['mild', 'moderate', 'severe'].map((lvl) => {
    const metrics = computeMetrics(pairs, lvl);
    return {
      positiveFrom: lvl,
      label: labelMap[lvl],
      ...metrics.byTime,
      matrix: metrics.matrixTimeMs,
    };
  });
}

// 扫 0~100 阈值算 ROC/AUC 与 PR/AP
export function computeRocPr(points, opts = {}) {
  const step = opts.step ?? 1;
  const valid = [];
  let posCount = 0;
  for (let idx = 0; idx < points.length; idx++) {
    const pt = points[idx];
    if (pt.truth === 'normal' || pt.truth === 'fatigue') {
      valid.push(pt);
      if (pt.truth === 'fatigue') posCount++;
    }
  }
  const negCount = valid.length - posCount;

  // 只有单一类别时 TPR/FPR 无定义，直接标 usable=false
  if (posCount === 0 || negCount === 0) {
    return { roc: [], pr: [], auc: NaN, ap: NaN, positives: posCount, negatives: negCount, usable: false };
  }

  const thresholds = [];
  for (let c = 100; c > 0; c -= step) thresholds.push(c);
  thresholds.push(0); // 防止 step 除不尽 100 漏掉 0 端点

  const roc = [];
  const pr = [];
  for (const cut of thresholds) {
    let tp = 0;
    let fp = 0;
    for (const pt of valid) {
      if (pt.score < cut) continue;
      if (pt.truth === 'fatigue') tp++;
      else fp++;
    }
    const tpr = tp / posCount;
    const fpr = fp / negCount;
    // 最高阈值把所有样本都判负时，按惯例把 precision 置为 1 收口 PR 曲线左端
    const precision = tp + fp > 0 ? tp / (tp + fp) : 1;
    roc.push({ threshold: cut, tpr, fpr });
    pr.push({ threshold: cut, tpr, precision });
  }

  roc.sort((a, b) => a.fpr - b.fpr || a.tpr - b.tpr);
  let auc = 0;
  for (let i = 1; i < roc.length; i++) {
    auc += ((roc[i].fpr - roc[i - 1].fpr) * (roc[i].tpr + roc[i - 1].tpr)) / 2;
  }

  pr.sort((a, b) => a.tpr - b.tpr);
  let ap = 0;
  for (let i = 1; i < pr.length; i++) {
    ap += (pr[i].tpr - pr[i - 1].tpr) * pr[i].precision;
  }

  return { roc, pr, auc, ap, positives: posCount, negatives: negCount, usable: true };
}

// 单特征 PERCLOS 阈值基线，拿来和多特征融合结果做对照
export function computeBaseline(points, thresholds = [0.05, 0.08, 0.1, 0.12, 0.15]) {
  return thresholds.map((cut) => {
    const pairs = points.map((pt) => {
      const pred = Number(pt.perclosReady) === 0 ? 'awake' : pt.perclos >= cut ? 'mild' : 'awake';
      return { truth: pt.truth, pred, weightMs: 1 };
    });
    const metrics = computeMetrics(pairs, 'mild');
    return { threshold: cut, byCount: metrics.byCount, matrix: metrics.matrix };
  });
}

// 算每个标注疲劳段到首次命中的延迟
export function computeLatency(series, positiveFrom = 'mild') {
  const posKeys = POSITIVE_FROM[positiveFrom] || POSITIVE_FROM.mild;
  const items = [];

  let i = 0;
  while (i < series.length) {
    // 只在 fatigue 上升沿起算新区间，跳过同一段里的后续帧
    if (series[i].truth !== 'fatigue' || (i > 0 && series[i - 1].truth === 'fatigue')) {
      i++;
      continue;
    }
    const startSec = series[i].tSec;
    let j = i;
    while (j < series.length && series[j].truth === 'fatigue') j++;
    const endSec = series[j - 1].tSec;
    let firstHit = null;
    for (let k = i; k < j; k++) {
      if (posKeys.includes(series[k].pred)) {
        firstHit = series[k].tSec;
        break;
      }
    }
    items.push({
      onsetSec: startSec,
      intervalEndSec: endSec,
      intervalLenSec: endSec - startSec,
      detectedSec: firstHit,
      latencySec: firstHit === null ? null : firstHit - startSec,
      missed: firstHit === null,
    });
    i = j;
  }

  const latencies = [];
  let missed = 0;
  let sum = 0;
  for (const ev of items) {
    if (ev.missed) {
      missed++;
    } else {
      latencies.push(ev.latencySec);
      sum += ev.latencySec;
    }
  }
  const sorted = [...latencies].sort((a, b) => a - b);

  return {
    events: items,
    detectedCount: latencies.length,
    missedCount: missed,
    meanLatencySec: latencies.length ? sum / latencies.length : NaN,
    medianLatencySec: sorted.length ? sorted[Math.floor(sorted.length / 2)] : NaN,
    maxLatencySec: sorted.length ? sorted[sorted.length - 1] : NaN,
  };
}

// 把混淆矩阵和延迟拼成几句报告页能直接贴的中文结论
export function summarize(metrics, latency) {
  const stat = metrics.byTime;
  const mat = metrics.matrixTimeMs;
  const lines = [];
  const durSec = (mat.tp + mat.fp + mat.tn + mat.fn) / 1000;

  lines.push(
    `共评估 ${durSec.toFixed(1)} 秒有效标注数据（${metrics.counts.evaluated} 个采样点）。` +
      `按时间加权计算：准确率 ${pct(stat.accuracy)}，灵敏度 ${pct(stat.sensitivity)}，特异度 ${pct(stat.specificity)}。`
  );
  lines.push(
    `平衡准确率 ${pct(stat.balancedAcc)}，Youden's J = ${num(stat.youdenJ)}，MCC = ${num(stat.mcc)}。` +
      `后两项对类别不平衡不敏感，比单纯的准确率更能反映真实判别能力。`
  );

  if (Number.isFinite(stat.fnr)) {
    const note =
      stat.fnr > stat.fpr
        ? '漏报高于误报，对安全相关系统而言更需要关注，可考虑下调等级分界或提高眼部指标权重。'
        : '误报高于漏报，说明系统偏保守；在疲劳检测场景中这一取向可以接受，但过高会导致使用者忽略报警。';
    lines.push(`漏报率 ${pct(stat.fnr)}、误报率 ${pct(stat.fpr)}。` + note);
  }

  if (latency && latency.detectedCount) {
    lines.push(
      `在 ${latency.events.length} 个人工标注的疲劳区间中，系统检出 ${latency.detectedCount} 个、漏检 ${latency.missedCount} 个；` +
        `平均响应延迟 ${latency.meanLatencySec.toFixed(1)} 秒，中位数 ${latency.medianLatencySec.toFixed(1)} 秒，最大 ${latency.maxLatencySec.toFixed(1)} 秒。` +
        `延迟主要来自 PERCLOS 的滑动窗口累积，属方法固有特性。`
    );
  }

  lines.push('说明：评测结果基于当前视频的人工标注区间计算，仅反映该样本条件下的表现。');
  return lines;
}

// 零分母统一给 NaN
function calcStats({ tp, fp, tn, fn }) {
  const total = tp + fp + tn + fn;
  const div = (a, b) => (b > 0 ? a / b : NaN);

  const accuracy = div(tp + tn, total);
  const sensitivity = div(tp, tp + fn);
  const specificity = div(tn, tn + fp);
  const precision = div(tp, tp + fp);
  const npv = div(tn, tn + fn);
  const fpr = div(fp, fp + tn);
  const fnr = div(fn, fn + tp);

  const f1 =
    Number.isFinite(precision) && Number.isFinite(sensitivity) && precision + sensitivity > 0
      ? (2 * precision * sensitivity) / (precision + sensitivity)
      : NaN;

  const hasPair = Number.isFinite(sensitivity) && Number.isFinite(specificity);
  const balancedAcc = hasPair ? (sensitivity + specificity) / 2 : NaN;
  const youdenJ = hasPair ? sensitivity + specificity - 1 : NaN;

  const denom = Math.sqrt((tp + fp) * (tp + fn) * (tn + fp) * (tn + fn));
  const mcc = denom > 0 ? (tp * tn - fp * fn) / denom : NaN;

  return {
    total,
    accuracy,
    sensitivity,
    specificity,
    precision,
    npv,
    f1,
    balancedAcc,
    fpr,
    fnr,
    youdenJ,
    mcc,
  };
}
