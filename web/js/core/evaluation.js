export const POSITIVE_FROM = {
  mild: ['mild', 'moderate', 'severe'],
  moderate: ['moderate', 'severe'],
  severe: ['severe'],
};

export const pct = (x, digits = 1) => (Number.isFinite(x) ? (x * 100).toFixed(digits) + '%' : '--');
export const num = (x, digits = 3) => (Number.isFinite(x) ? x.toFixed(digits) : '--');

// 按帧数和时长两套口径统计 TP/FP/TN/FN 混淆矩阵
export function computeMetrics(pairs, positiveFrom = 'mild') {
  const posList = POSITIVE_FROM[positiveFrom] || POSITIVE_FROM.mild;
  const m = { tp: 0, fp: 0, tn: 0, fn: 0 };
  const mt = { tp: 0, fp: 0, tn: 0, fn: 0 };
  let skip = 0;
  let noLbl = 0;

  for (let i = 0; i < pairs.length; i++) {
    const p = pairs[i];
    if (p.truth === 'ignore') {
      skip++;
      continue;
    }
    if (p.truth !== 'normal' && p.truth !== 'fatigue') {
      noLbl++;
      continue;
    }
    const y = p.truth === 'fatigue';
    const yhat = posList.includes(p.pred);
    const w = Number.isFinite(p.weightMs) ? p.weightMs : 0;

    if (y && yhat) {
      m.tp++;
      mt.tp += w;
    } else if (!y && yhat) {
      m.fp++;
      mt.fp += w;
    } else if (!y && !yhat) {
      m.tn++;
      mt.tn += w;
    } else {
      m.fn++;
      mt.fn += w;
    }
  }

  return {
    matrix: m,
    matrixTimeMs: mt,
    counts: { evaluated: m.tp + m.fp + m.tn + m.fn, ignored: skip, unlabeled: noLbl, total: pairs.length },
    byCount: calcStats(m),
    byTime: calcStats(mt),
    positiveFrom,
  };
}

export function sweepPositiveThreshold(pairs) {
  const labels = { mild: '轻度及以上', moderate: '中度及以上', severe: '仅重度' };
  const ret = [];
  for (const lv of ['mild', 'moderate', 'severe']) {
    const res = computeMetrics(pairs, lv);
    ret.push({
      positiveFrom: lv,
      label: labels[lv],
      ...res.byTime,
      matrix: res.matrixTimeMs,
    });
  }
  return ret;
}

// 扫描 0~100 分阈值算 ROC(AUC) 和 PR(AP)
export function computeRocPr(points, opts = {}) {
  const step = opts.step ?? 1;
  const arr = [];
  let posCnt = 0;
  for (const p of points) {
    if (p.truth === 'normal' || p.truth === 'fatigue') {
      arr.push(p);
      if (p.truth === 'fatigue') posCnt++;
    }
  }
  const negCnt = arr.length - posCnt;

  if (posCnt === 0 || negCnt === 0) {
    return { roc: [], pr: [], auc: NaN, ap: NaN, positives: posCnt, negatives: negCnt, usable: false };
  }

  const cuts = [];
  for (let c = 100; c > 0; c -= step) cuts.push(c);
  cuts.push(0); // step 不一定整除 100，补齐 0 端点

  const roc = [];
  const pr = [];
  cuts.forEach((th) => {
    let tp = 0;
    let fp = 0;
    for (let i = 0; i < arr.length; i++) {
      if (arr[i].score >= th) {
        if (arr[i].truth === 'fatigue') tp++;
        else fp++;
      }
    }
    const tpr = tp / posCnt;
    const fpr = fp / negCnt;
    const prec = tp + fp > 0 ? tp / (tp + fp) : 1;
    roc.push({ threshold: th, tpr, fpr });
    pr.push({ threshold: th, tpr, precision: prec });
  });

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

  return { roc, pr, auc, ap, positives: posCnt, negatives: negCnt, usable: true };
}

export function computeBaseline(points, thresholds = [0.05, 0.08, 0.10, 0.12, 0.15]) {
  return thresholds.map((th) => {
    const tmp = points.map((p) => ({
      truth: p.truth,
      pred: Number(p.perclosReady) === 0 ? 'awake' : p.perclos >= th ? 'mild' : 'awake',
      weightMs: 1,
    }));
    const res = computeMetrics(tmp, 'mild');
    return { threshold: th, byCount: res.byCount, matrix: res.matrix };
  });
}

// 统计每段真实疲劳区间从开始到首次检出的响应延迟
export function computeLatency(series, positiveFrom = 'mild') {
  const posList = POSITIVE_FROM[positiveFrom] || POSITIVE_FROM.mild;
  const evts = [];

  let i = 0;
  while (i < series.length) {
    if (series[i].truth !== 'fatigue' || (i > 0 && series[i - 1].truth === 'fatigue')) {
      i++;
      continue;
    }
    const t0 = series[i].tSec;
    let j = i;
    while (j < series.length && series[j].truth === 'fatigue') j++;
    const tEnd = series[j - 1].tSec;
    let hit = null;
    for (let k = i; k < j; k++) {
      if (posList.includes(series[k].pred)) {
        hit = series[k].tSec;
        break;
      }
    }
    evts.push({
      onsetSec: t0,
      intervalEndSec: tEnd,
      intervalLenSec: tEnd - t0,
      detectedSec: hit,
      latencySec: hit === null ? null : hit - t0,
      missed: hit === null,
    });
    i = j;
  }

  const lags = [];
  let missCnt = 0;
  for (let idx = 0; idx < evts.length; idx++) {
    if (evts[idx].missed) missCnt++;
    else lags.push(evts[idx].latencySec);
  }
  const sorted = [...lags].sort((a, b) => a - b);
  let lagSum = 0;
  for (const x of lags) lagSum += x;

  return {
    events: evts,
    detectedCount: lags.length,
    missedCount: missCnt,
    meanLatencySec: lags.length ? lagSum / lags.length : NaN,
    medianLatencySec: sorted.length ? sorted[Math.floor(sorted.length / 2)] : NaN,
    maxLatencySec: sorted.length ? sorted[sorted.length - 1] : NaN,
  };
}

export function summarize(metrics, latency) {
  const bt = metrics.byTime;
  const mt = metrics.matrixTimeMs;
  const out = [];
  const sec = (mt.tp + mt.fp + mt.tn + mt.fn) / 1000;

  out.push(
    `共评估 ${sec.toFixed(1)} 秒有效标注数据（${metrics.counts.evaluated} 个采样点）。` +
      `按时间加权计算：准确率 ${pct(bt.accuracy)}，灵敏度 ${pct(bt.sensitivity)}，特异度 ${pct(bt.specificity)}。`
  );
  out.push(
    `平衡准确率 ${pct(bt.balancedAcc)}，Youden's J = ${num(bt.youdenJ)}，MCC = ${num(bt.mcc)}。` +
      `后两项对类别不平衡不敏感，比单纯的准确率更能反映真实判别能力。`
  );

  if (Number.isFinite(bt.fnr)) {
    const tail =
      bt.fnr > bt.fpr
        ? '漏报高于误报，对安全相关系统而言更需要关注，可考虑下调等级分界或提高眼部指标权重。'
        : '误报高于漏报，说明系统偏保守；在疲劳检测场景中这一取向可以接受，但过高会导致使用者忽略报警。';
    out.push(`漏报率 ${pct(bt.fnr)}、误报率 ${pct(bt.fpr)}。` + tail);
  }

  if (latency && latency.detectedCount) {
    out.push(
      `在 ${latency.events.length} 个人工标注的疲劳区间中，系统检出 ${latency.detectedCount} 个、漏检 ${latency.missedCount} 个；` +
        `平均响应延迟 ${latency.meanLatencySec.toFixed(1)} 秒，中位数 ${latency.medianLatencySec.toFixed(1)} 秒，最大 ${latency.maxLatencySec.toFixed(1)} 秒。` +
        `延迟主要来自 PERCLOS 的滑动窗口累积，属方法固有特性。`
    );
  }

  out.push('说明：评测结果基于当前视频的人工标注区间计算，仅反映该样本条件下的表现。');
  return out;
}

// 分母为 0 一律返回 NaN
function calcStats({ tp, fp, tn, fn }) {
  const total = tp + fp + tn + fn;
  function div(a, b) {
    return b > 0 ? a / b : NaN;
  }

  const accuracy = div(tp + tn, total);
  const sensitivity = div(tp, tp + fn);
  const specificity = div(tn, tn + fp);
  const precision = div(tp, tp + fp);
  const npv = div(tn, tn + fn);
  const fpr = div(fp, fp + tn);
  const fnr = div(fn, fn + tp);

  let f1 = NaN;
  if (Number.isFinite(precision) && Number.isFinite(sensitivity) && precision + sensitivity > 0) {
    f1 = (2 * precision * sensitivity) / (precision + sensitivity);
  }

  const bothOk = Number.isFinite(sensitivity) && Number.isFinite(specificity);
  const balancedAcc = bothOk ? (sensitivity + specificity) / 2 : NaN;
  const youdenJ = bothOk ? sensitivity + specificity - 1 : NaN;

  const den = Math.sqrt((tp + fp) * (tp + fn) * (tn + fp) * (tn + fn));
  const mcc = den > 0 ? (tp * tn - fp * fn) / den : NaN;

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
