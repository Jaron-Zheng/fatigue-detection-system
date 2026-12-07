#!/usr/bin/env node
// 浏览器最小桩，必须在动态 import 前挂上
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

if (typeof globalThis.performance === 'undefined') globalThis.performance = { now: () => Date.now() };
if (typeof globalThis.navigator === 'undefined') globalThis.navigator = { userAgent: 'NodeRegressionTest/1.0' };
if (typeof globalThis.document === 'undefined') {
  globalThis.document = {
    createElement: () => ({ click: () => {}, href: '', download: '' }),
    body: { appendChild: () => {}, removeChild: () => {} },
  };
}
if (typeof globalThis.URL === 'undefined') {
  globalThis.URL = { createObjectURL: () => 'blob:test', revokeObjectURL: () => {} };
}
// alarm.js 会查 'speechSynthesis' in window
if (typeof globalThis.window === 'undefined') globalThis.window = globalThis;

const curDir = path.dirname(fileURLToPath(import.meta.url));
const jsRoot = path.resolve(curDir, '../web/js');
const imp = (rel) => import(pathToFileURL(path.join(jsRoot, rel)).href);

const { CONFIG, loadUserConfig, resetConfig, MIN_CAPTURE_FPS, PERCLOS_MU_LO, PERCLOS_MU_HI } = await imp('config.js');
const { SimulatedDriver } = await imp('core/sim-driver.js');
const { IndicatorEngine } = await imp('core/indicators.js');
const { FusionEngine, advanceTrend, assessUnreliable } = await imp('core/fusion.js');
const { FeatureExtractor } = await imp('core/features.js');
const { pushHistory, loadHistory, clearHistory, summaryToEntry, MAX_HISTORY, HISTORY_KEY } =
  await imp('core/history.js');
const { SessionRecorder, csvCell } = await imp('core/recorder.js');
const { replaySession, parseSessionCsv } = await imp('core/analysis.js');
const { SAMPLE_COLUMNS, findColumn, parseLevelCell } = await imp('core/csv-schema.js');
const { computeMetrics, computeRocPr } = await imp('core/evaluation.js');
const { TimeWindow, EventWindow, TimeWeightedWindow } = await imp('util/ring-buffer.js');
const { AlarmSystem } = await imp('core/alarm.js');
const { SessionStateMachine, SessionState, SessionEvent } = await imp('core/session-state-machine.js');
const { RenderLoop } = await imp('core/render-loop.js');
const { clamp, membership, membershipTwoSided, normalizeAngle, fmtDuration, matrixToEuler, Ema } =
  await imp('util/math.js');

let pass = 0;
let fail = 0;

function ok(cond, msg) {
  if (cond) {
    pass++;
    console.log(`  [OK] ${msg}`);
  } else {
    fail++;
    console.error(`  [FAIL] ${msg}`);
  }
}

const near = (a, b, tol, msg) => ok(Math.abs(a - b) <= tol, `${msg} (期望 ~${b}, 实际 ${a})`);

console.log('\n[regression-test] start\n');

console.log('[1] csvCell 转义');
ok(csvCell(-3.86) === '-3.86', '负数值原样输出，不加引号前缀');
ok(csvCell(42.5) === '42.5', '正数值原样输出');
ok(csvCell('=HYPERLINK("evil")') === '"\'=HYPERLINK(""evil"")"', '以 = 开头的文本触发公式注入转义');
ok(csvCell(null) === '', 'null 输出空串');
ok(csvCell(undefined) === '', 'undefined 输出空串');

checkConfigMerge();
const { rec, calib } = runSimChain();

console.log('\n[3] unreliable 无效数据门控');
{
  const eng = new FusionEngine();
  const r = eng.evaluate(
    mkInd({
      perclos: 0.5,
      maxClosureMs: 3000,
      blinkRate: 20,
      avgBlinkMs: 150,
      dataValid: false,
      facePresent: false,
      faceLostRatio: 0.95,
    }),
    calib
  );
  ok(r.unreliable === true, 'faceLostRatio > 0.5 时标记 unreliable=true');
}

checkCsvRoundTrip(rec, calib);
checkSemanticVeto();
checkNoFace(calib);
checkTrendAdvice(calib);

console.log('\n[7] 评测指标计算');
{
  const out = computeMetrics(
    [
      { truth: 'fatigue', pred: 'moderate', weightMs: 1000 },
      { truth: 'normal', pred: 'awake', weightMs: 1000 },
      { truth: 'normal', pred: 'mild', weightMs: 500 },
      { truth: 'ignore', pred: 'awake', weightMs: 200 },
    ],
    'mild'
  );
  ok(out.counts.evaluated === 3, `有效评估 3 对 (实际 ${out.counts.evaluated})`);
  ok(out.counts.ignored === 1, `忽略 1 对 (实际 ${out.counts.ignored})`);
  ok(out.matrix.tp === 1 && out.matrix.fp === 1, 'TP=1 且 FP=1');
}

checkWindows();
checkAlarmBasic();
checkMathAndPort();
checkRecorderCap(calib);
checkStateMachine();
checkAlarmLifecycle();
await checkRenderLoop();
checkReliabilityGate();
checkReplaySync();
checkMiscCases();
checkHistoryStore();
checkSingleSourceBounds();

console.log(`\n[regression-test] ${pass} passed, ${fail} failed\n`);
process.exit(fail > 0 ? 1 : 0);

function checkConfigMerge() {
  console.log('\n[1.1] 本地配置安全合并与边界钳制');
  const p0 = CONFIG.window.perclosSec;
  const a0 = CONFIG.fusion.emaAlpha;

  loadUserConfig({
    getItem: () => '{"window":{"perclosSec":"not-a-number"},"fusion":{"emaAlpha":0.2},"__proto__":{"polluted":true}}',
  });
  ok(CONFIG.window.perclosSec === p0, '类型不对的配置项会被忽略');
  ok(CONFIG.fusion.emaAlpha === 0.2, '合法配置项能正常覆盖');
  ok({}.polluted === undefined, '__proto__ 不会污染原型链');

  resetConfig();
  ok(CONFIG.fusion.emaAlpha === a0, 'resetConfig 后恢复初始值');

  loadUserConfig({
    getItem: () =>
      JSON.stringify({
        calibration: { durationSec: -999, minSamples: 999999 },
        window: { maxSampleGapMs: 0 },
        fusion: { weights: { perclos: 5 }, emaAlpha: 0.05 },
        alarm: { byLevel: { mild: { cooldownMs: -1, beep: { freq: 99999, gain: 2 } } } },
      }),
  });
  ok(CONFIG.calibration.durationSec === 2, 'durationSec=-999 收口到下界 2');
  ok(CONFIG.calibration.minSamples === 1000, 'minSamples=999999 收口到上界 1000');
  ok(CONFIG.window.maxSampleGapMs === 50, 'maxSampleGapMs=0 收口到下界 50');
  ok(CONFIG.fusion.weights.perclos === 1, 'weights.perclos=5 收口到上界 1');
  ok(CONFIG.fusion.emaAlpha === 0.05, '合法区间内的 emaAlpha=0.05 保持原值');
  ok(CONFIG.alarm.byLevel.mild.cooldownMs === 0, '通配路径 cooldownMs=-1 收口到 0');
  ok(CONFIG.alarm.byLevel.mild.beep.freq === 4000, '嵌套通配路径 beep.freq=99999 收口到 4000');
  ok(CONFIG.alarm.byLevel.mild.beep.gain === 1, '嵌套通配路径 beep.gain=2 收口到 1');

  resetConfig();
}

function runSimChain() {
  console.log('\n[2] 模拟主链路 (SimDriver -> Indicators -> Fusion -> Recorder)');
  const drv = new SimulatedDriver();
  const indEng = new IndicatorEngine();
  const fusEng = new FusionEngine();
  const recorder = new SessionRecorder();
  const cal = SimulatedDriver.calibration();

  const ranks = ['awake', 'mild', 'moderate', 'severe'];
  recorder.begin(cal, { simulated: true });

  let peak = 0;
  let topLv = 'awake';
  const blinks = [];

  for (let t = 1000; t < 91000; t += 33) {
    const feat = drv.frame(t);
    const ind = indEng.update(feat, cal, goodQual());
    const fus = fusEng.evaluate(ind, cal);
    recorder.sample(ind, fus, feat);

    if (fus.score !== null && fus.score > peak) peak = fus.score;
    if (fus.level && ranks.indexOf(fus.level) > ranks.indexOf(topLv)) topLv = fus.level;

    indEng.drainNewEvents().forEach((e) => {
      if (e.type === 'blink' && e.durationMs) blinks.push(e.durationMs);
    });
  }

  recorder.end();
  const lastInd = indEng.update(drv.frame(91000), cal, goodQual());
  const lastFus = fusEng.evaluate(lastInd, cal);
  const sum = recorder.summary(lastInd, lastFus, null);

  ok(peak >= 30, `模拟 90s 最高分不低于 30 (实际 ${peak.toFixed(1)})`);
  ok(['mild', 'moderate', 'severe'].includes(topLv), `最高等级至少达到 mild (实际 ${topLv})`);
  ok(recorder.samples.length >= 50, `采集样本不少于 50 条 (实际 ${recorder.samples.length})`);
  ok(sum && !sum.insufficient && sum.sampleCount === recorder.samples.length, '模拟会话 summary 有效且样本数对齐');

  const longBlinks = blinks.filter((ms) => ms > 500);
  ok(longBlinks.length === 0, `眨眼时长都在 500ms 以内 (超长 ${longBlinks.length} 条)`);

  return { rec: recorder, calib: cal };
}

function checkCsvRoundTrip(recorder, cal) {
  console.log('\n[4] CSV 导出与离线重算往返');
  const txt = recorder.toCSV();
  ok(txt.startsWith('\ufeff'), '导出的 CSV 带 UTF-8 BOM');

  const hdr = txt
    .split('\r\n')[0]
    .replace(/^\ufeff/, '')
    .split(',');
  ok(hdr[0] === '时间(毫秒)', '首列为中文时间表头');
  ok(findColumn(hdr, SAMPLE_COLUMNS[0]) >= 0, 'findColumn 能匹配中文表头');

  const parsed = parseSessionCsv(txt);
  ok(!parsed.error, `CSV 解析无报错 (${parsed.error || 'ok'})`);
  ok(parsed.samples.length === recorder.samples.length, `往返样本数量一致 (${parsed.samples.length})`);

  if (parsed.samples.length > 0) {
    const lv1 = parsed.samples[0].level;
    const lv0 = recorder.samples[0].level;
    ok(parseLevelCell(lv1) === lv0 || lv1 === lv0, '首行等级字段还原一致');
  }

  const rep = replaySession(parsed.samples);
  ok(rep.valid, '离线重算返回 valid');
  ok(rep.sampleCount === parsed.samples.length, '重算样本数与解析结果一致');

  // 专门塞负 pitch，确认不会被公式防护误加单引号
  const pCol = findColumn(
    hdr,
    SAMPLE_COLUMNS.find((c) => c.key === 'pitch')
  );
  ok(pCol >= 0, `CSV 表头包含 pitch 列 (列号 ${pCol})`);

  const neg = new SessionRecorder();
  neg.begin(cal, null);
  neg.sample(
    mkInd({ perclos: 0.02, blinkRate: 15, avgBlinkMs: 120 }),
    { score: 12.5, raw: 10.1, level: 'awake' },
    { ear: 0.3, mar: 0.08, pitch: -3.86, yaw: 0.5, roll: -1.25 }
  );

  const negCsv = neg.toCSV();
  const cell = negCsv.split('\r\n')[1].split(',')[pCol];
  ok(cell === '-3.86', `负 pitch 导出为 '-3.86' (实际 '${cell}')`);
  ok(cell.startsWith('-') && !cell.startsWith("'"), `负 pitch 没被加 "'" 前缀 (实际 '${cell}')`);

  const pNeg = parseSessionCsv(negCsv);
  ok(
    !pNeg.error && pNeg.samples.length === 1,
    `负 pitch 样本 CSV 解析正常 (${pNeg.error || `${pNeg.samples.length} 条`})`
  );
  ok(pNeg.samples[0]?.pitch === -3.86, `解析后 pitch 仍为数值 -3.86 (实际 ${pNeg.samples[0]?.pitch})`);
}

function checkSemanticVeto() {
  console.log('\n[5] 语义否决（防止姿态引起的假闭眼）');
  const cal = {
    earBaseline: 0.3,
    earCloseThresh: 0.22,
    earOpenThresh: 0.24,
    marOpenThresh: 0.4,
    pitch0: 0,
    yaw0: 0,
    roll0: 0,
    blinkScoreBaseline: 0.05,
  };

  const eng = new IndicatorEngine();
  let hits = 0;
  let closed = false;
  for (let ts = 2000; ts < 13000; ts += 33) {
    const init = ts < 2200;
    const out = eng.update(
      {
        ok: true,
        ts,
        ear: init ? 0.1 : 0.18,
        mar: 0.06,
        pitch: 23,
        yaw: 0,
        roll: 0,
        pitchVel: 0,
        blinkScore: init ? 0.85 : 0.25,
        jawOpen: 0.02,
        scale: 0.22,
      },
      cal,
      goodQual()
    );
    if (out.eyeState === 'closed') closed = true;
    for (const e of eng.drainNewEvents()) {
      if (e.type === 'microsleep' || e.type === 'critical_closure') hits++;
    }
  }
  ok(closed, '初始阶段正常进入过闭眼态');
  ok(hits === 0, `语义否决拦住了 microsleep/critical_closure (触发 ${hits} 次)`);

  // geo=1 且 sem≈0.38（<0.40）时依然不能判闭眼或计入 PERCLOS
  const eng2 = new IndicatorEngine();
  let closed2 = false;
  let perclos = 0;
  for (let ts = 1000; ts < 3000; ts += 40) {
    const out = eng2.update(
      {
        ok: true,
        ts,
        ear: 0.1,
        mar: 0.06,
        pitch: 18,
        yaw: 0,
        roll: 0,
        pitchVel: 0,
        blinkScore: 0.3806,
        jawOpen: 0.02,
        scale: 0.22,
      },
      cal,
      goodQual()
    );
    if (out.eyeState === 'closed') closed2 = true;
    perclos = out.perclos;
  }
  ok(!closed2, '边界测试：sem=0.38 (<0.40) 时即使几何闭眼满值也不进闭眼态');
  ok(perclos === 0, `边界测试：被否决的帧不计入 PERCLOS (实际 ${perclos})`);
}

function checkNoFace(cal) {
  console.log('\n[6] 无人脸场景报告');
  const r = new SessionRecorder();
  const fEng = new FusionEngine();
  const iEng = new IndicatorEngine();

  r.begin(cal, null);
  let ts = 1000;
  while (ts < 93000) {
    const f = { ok: false, ts };
    const ind = iEng.update(f, cal);
    r.sample(ind, fEng.evaluate(ind, cal), f);
    ts += 500;
  }
  r.end();

  const lastInd = iEng.update({ ok: false, ts: 93000 }, cal);
  const sum = r.summary(lastInd, fEng.evaluate(lastInd, cal), null);
  const tips = sum.advice || [];

  ok(sum.insufficient === true, '全程无人脸时 insufficient=true');
  ok(
    tips.some((s) => s.includes('不足以') || s.includes('没测') || s.includes('看不到')),
    '无人脸建议明确提示数据不足'
  );
  ok(!tips.some((s) => s.includes('状态良好')), '无人脸不会误报"状态良好"');
}

function checkTrendAdvice(cal) {
  console.log('\n[6b] 会话趋势与建议量化');

  const buildSum = (scores, percs, calOver = null) => {
    const r = new SessionRecorder();
    r.begin(calOver || cal, { simulated: true });
    let lastI = null;
    let lastF = null;
    const peak = Math.max(...scores);

    for (let i = 0; i < scores.length; i++) {
      const ts = 1000 + i * 500;
      const ind = mkInd({ ts, sessionMs: ts, perclos: percs[i] });
      const fus = {
        score: scores[i],
        raw: scores[i],
        level: 'awake',
        levelDurations: { awake: scores.length * 500 },
        peakScore: peak,
      };
      r.sample(ind, fus, { ear: 0.3, mar: 0.1, pitch: 0, yaw: 0, roll: 0 });
      lastI = ind;
      lastF = fus;
    }
    r.end();
    lastI.sessionMs = scores.length * 500;
    return r.summary(lastI, lastF, null);
  };

  const w = buildSum(
    Array.from({ length: 40 }, (_, i) => (i < 20 ? 10 : 30)),
    Array.from({ length: 40 }, (_, i) => (i < 20 ? 0.05 : 0.3))
  );
  ok(w.trend?.direction === 'worsening', `恶化曲线识别为 worsening (实际 ${w.trend?.direction})`);
  ok(
    w.advice.some((s) => s.includes('加重趋势')),
    '恶化建议包含"加重趋势"'
  );
  ok(
    w.advice.some((s) => /\d+\.\d+%/.test(s)),
    '建议里带上 PERCLOS 百分比数值'
  );

  const b = buildSum(
    Array.from({ length: 40 }, (_, i) => (i < 20 ? 35 : 12)),
    Array.from({ length: 40 }, (_, i) => (i < 20 ? 0.32 : 0.06))
  );
  ok(b.trend?.direction === 'recovering', `好转曲线识别为 recovering (实际 ${b.trend?.direction})`);

  const flat = buildSum(new Array(40).fill(20), new Array(40).fill(0.1));
  ok(flat.trend?.direction === 'stable', '平稳曲线识别为 stable');

  const tiny = buildSum(new Array(5).fill(20), new Array(5).fill(0.1));
  ok(tiny.trend === null, '样本不足时 trend 为 null');

  const fb = buildSum(new Array(40).fill(10), new Array(40).fill(0.05), { ...cal, quality: 0, qualityLabel: '未校准' });
  ok(
    fb.advice.some((s) => s.includes('通用阈值')),
    '未校准回退时建议提及通用阈值'
  );

  const r = new SessionRecorder();
  r.begin(cal, { simulated: true });
  const sInd = mkInd({ sessionMs: 21000, perclos: 0.1 });
  const sFus = {
    score: 55,
    raw: 55,
    level: 'moderate',
    levelDurations: { awake: 5000, mild: 3000, moderate: 8000, severe: 0 },
    peakScore: 55,
  };
  r.sample(sInd, sFus, { ear: 0.3 });
  r.end();
  const sRep = r.summary(sInd, sFus, null);
  ok(
    sRep.advice.some((s) => s.includes('累计') && s.includes('%')),
    '等级驻留建议给出累计占比'
  );
}

function checkWindows() {
  console.log('\n[8] TimeWindow 滑动窗口');
  const w = new TimeWindow(1000, 60);
  w.push(0, 1);
  w.push(500, 3);
  w.push(1500, 5);
  ok(w.size === 2, `过期点被驱逐 (size=${w.size})`);
  near(w.mean(), 4, 1e-9, '窗口均值正确');
  near(
    w.ratio((v) => v > 4),
    0.5,
    1e-9,
    '条件占比计算正确'
  );

  const wrap = new TimeWindow(1000, 2);
  for (let ts = 0; ts < 2000; ts += 10) wrap.push(ts, ts);
  const top = wrap.latest();
  ok(top && top.t === 1990 && top.v === 1990, '环形回绕后 latest() 准确');

  let sorted = true;
  let prev = -Infinity;
  wrap.forEach((ts) => {
    if (ts < prev) sorted = false;
    prev = ts;
  });
  ok(sorted, '回绕后遍历顺序依然升序');
  ok(wrap.span() <= 1000, `回绕后时间跨度不超窗口长度 (span=${wrap.span()})`);

  const shrunk = new TimeWindow(5000, 60);
  for (let ts = 0; ts <= 4000; ts += 1000) shrunk.push(ts, 1);
  shrunk.setWindow(2000);
  ok(shrunk.size === 3, `缩短窗口后立刻驱逐旧样本 (size=${shrunk.size})`);

  const grown = new TimeWindow(1000, 2);
  for (let ts = 0; ts <= 900; ts += 100) grown.push(ts, ts);
  const seq0 = grown
    .toArray()
    .map((p) => p.t)
    .join(',');
  grown.setWindow(60000, 60);
  const seq1 = grown
    .toArray()
    .map((p) => p.t)
    .join(',');
  ok(seq0 === seq1, '扩大窗口后原有数据无丢失');

  console.log('\n[9] TimeWeightedWindow 时间加权');
  const feed = (tw, a, b) => {
    for (let ts = 0; ts <= 1000; ts += a) tw.push(ts, false);
    for (let ts = 1000; ts <= 2000; ts += b) tw.push(ts, true);
  };

  const dense = new TimeWeightedWindow(30000, 400);
  feed(dense, 100, 100);
  near(dense.ratio(), 0.5, 0.02, '按区间时长加权计算占比（含末尾段）');

  const sparse = new TimeWeightedWindow(30000, 400);
  feed(sparse, 250, 250);
  const e1 = Math.abs(dense.ratio() - 0.5);
  const e2 = Math.abs(sparse.ratio() - 0.5);
  ok(e1 <= e2 + 1e-9, `加密采样误差更小或持平 (密 ${e1.toFixed(4)} ≤ 疏 ${e2.toFixed(4)})`);

  const gap = new TimeWeightedWindow(30000, 400);
  gap.push(0, true);
  gap.push(200, true);
  gap.push(5000, false);
  gap.push(5200, false);
  near(gap.ratio(), 0.5, 1e-9, '超长断档区间被丢弃，不假设闭眼延续');
  near(gap.observedMs(), 400, 1e-9, '断档后仅统计有效观测时长（200+200ms）');

  const iw = new TimeWeightedWindow(30000, 400);
  iw.push(0, true);
  iw.interrupt();
  iw.push(100, false);
  iw.push(200, false);
  near(iw.ratio(), 0, 1e-9, 'interrupt 之前的未闭合闭眼段不计入');
  ok(iw.observedMs() > 0, 'interrupt 后新的睁眼段正常计入观测时长');

  iw.push(300, true);
  iw.push(500, true);
  near(iw.ratio(), 0.5, 1e-9, 'interrupt 之后继续推数据占比正确');

  console.log('\n[10] EventWindow 事件频率');
  const ew = new EventWindow(60000);
  ew.push(1000, 120);
  ew.push(2000, 200);
  ew.push(3000, null);
  ok(ew.count(30000) === 3, '窗口内事件数正确');
  near(ew.meanPayload(30000), 160, 1e-9, '均值自动跳过非数值 payload');

  ew.push(70000, 150);
  ok(ew.count(70000) === 1, '超过 60s 的旧事件已出窗');

  const sw = new EventWindow(60000);
  sw.push(0);
  sw.push(15000);
  near(sw.ratePerMinute(30000, 30000), 4, 1e-9, '不足一分钟按实际观测时长换算每分钟频率');
}

function checkAlarmBasic() {
  console.log('\n[11] AlarmSystem 基础报警策略');
  const alm = new AlarmSystem();
  const cd = CONFIG.alarm.byLevel.mild.cooldownMs;

  ok(alm.update('awake', 0) === null, '清醒态不报警');

  const r1 = alm.update('mild', 1000);
  ok(r1 && r1.type === 'alarm', '首次进入 mild 立刻报警');

  const r2 = alm.update('mild', 1000 + cd - 1);
  ok(r2 && r2.suppressed === true, '冷却期内同级重复返回 suppressed 记录');
  ok(alm.fireCount === 1, '被抑制的报警不计入 fireCount');

  ok(alm.update('mild', 1000 + cd + 1) !== null, '冷却期过后可以再次报警');

  const up = alm.update('severe', 1000 + cd + 2);
  ok(up && up.escalated === true, '等级升高绕过冷却直接报警');
  ok(up.level === 'danger', '重度疲劳对应 danger 级别');

  alm.reset();
  ok(alm.fireCount === 0, 'reset 清零报警计数');
}

function checkMathAndPort() {
  console.log('\n[12] 数值与工具函数');
  near(normalizeAngle(190), -170, 1e-9, 'normalizeAngle(190) = -170');
  near(normalizeAngle(-190), 170, 1e-9, 'normalizeAngle(-190) = 170');
  near(normalizeAngle(180), 180, 1e-9, 'normalizeAngle(180) 落在右闭边界 180');

  ok(membership(NaN, 0, 1) === 0, 'membership(NaN) 返回 0');
  ok(membership(5, 5, 5) === 1, '上下界相等时 v>=hi 返回 1');
  near(membership(0.5, 0, 1), 0.5, 1e-9, 'membership 线性中点为 0.5');

  ok(membershipTwoSided(15, 12, 22, 4, 45) === 0, '双侧隶属：正常区间内为 0');
  ok(membershipTwoSided(45, 12, 22, 4, 45) === 1, '双侧隶属：到达硬上限为 1');

  ok(fmtDuration(-5) === '--', 'fmtDuration 负数显示 --');
  ok(fmtDuration(95000) === '01:35', 'fmtDuration 95s 显示 01:35');
  ok(fmtDuration(3661000) === '01:01:01', 'fmtDuration 超过 1 小时带小时位');

  const ema = new Ema(0.5, null);
  ema.push(NaN);
  ok(ema.value === null, 'Ema 收到 NaN 保持原状');

  const e0 = matrixToEuler([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  ok(Math.abs(e0.pitch) < 1e-6 && Math.abs(e0.yaw) < 1e-6 && Math.abs(e0.roll) < 1e-6, '单位矩阵对应零欧拉角');

  const e90 = matrixToEuler([0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1]);
  ok(Math.abs(e90.yaw - 90) < 1e-6, `绕 Y 轴 90° 矩阵解出 yaw≈90 (实际 ${e90.yaw.toFixed(3)})`);

  ok(clamp(5, 0, 1) === 1 && clamp(-1, 0, 1) === 0, 'clamp 上下界截断正确');

  console.log('\n[13] 服务端非法端口校验');
  const srv = path.resolve(curDir, '../server/server.js');
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', NO_OPEN: '1' };

  ['abc', '99999'].forEach((bad) => {
    let code = 0;
    let errTxt = '';
    try {
      execFileSync(process.execPath, [srv, '--port', bad, '--no-open'], { env, timeout: 15000 });
    } catch (err) {
      code = err.status ?? -1;
      errTxt = String(err.stderr || '');
    }
    ok(code === 1, `--port ${bad} 退出码为 1`);
    ok(errTxt.includes('端口必须是 1 到 65535 的整数'), `--port ${bad} 打印合法端口范围提示`);
  });
}

function checkRecorderCap(cal) {
  console.log('\n[14] SessionRecorder 容量控制');
  // 假时钟固定采样时间轴，免得循环耗时扰乱首条样本时间戳
  const rawNow = performance.now.bind(performance);
  let fakeTs = 0;
  performance.now = () => fakeTs;

  try {
    const r = new SessionRecorder();
    r.begin(cal, null);
    const lim = CONFIG.record.maxSamples;
    const step = CONFIG.record.sampleIntervalMs;
    const total = lim + 200;

    for (let i = 0; i < total; i++) {
      const ts = 1000 + i * step;
      fakeTs = ts;
      r.sample(
        mkInd({ ts, sessionMs: ts }),
        { score: 0, raw: 0, level: 'awake' },
        { ear: 0.3, mar: 0.1, pitch: 0, yaw: 0, roll: 0 }
      );
    }

    ok(r.samples.length <= lim + 64, `样本数不超过容量缓冲 (${r.samples.length} ≤ ${lim + 64})`);
    ok(r.samples.length > lim - 200, '批量清理不会多删太多数据');

    const drop = total - r.samples.length;
    ok(r.samples[0].t === 1000 + drop * step, `留下的是最新一批样本 (已清理 ${drop} 条, 首条 t=${r.samples[0].t})`);

    for (let i = 0; i < 30; i++) r.addEvent({ type: 'blink', ts: i, level: 'info', message: 'x' });
    ok(r.events.length <= CONFIG.record.maxEvents, '事件队列受 maxEvents 限制');
  } finally {
    performance.now = rawNow;
  }
}

function checkStateMachine() {
  console.log('\n[15] 会话状态机');
  const calArg = { calibration: { earBaseline: 0.3 } };

  {
    const sm = new SessionStateMachine();
    ok(sm.state === SessionState.IDLE, '初始为 IDLE');
    ok(sm.send(SessionEvent.START), 'idle → start → booting');
    ok(sm.state === SessionState.BOOTING, '进入 BOOTING');
    ok(sm.send(SessionEvent.BEGIN_CALIBRATION), 'booting → beginCalibration → calibrating');
    ok(sm.send(SessionEvent.CALIBRATION_DONE, calArg), 'calibrating → calibrationDone → running');
    ok(sm.send(SessionEvent.PAUSE), 'running → pause → paused');
    ok(sm.send(SessionEvent.RESUME), 'paused → resume → running');
    ok(sm.send(SessionEvent.RECALIBRATE), 'running → recalibrate → calibrating');
    ok(sm.send(SessionEvent.BEGIN_RUNNING, calArg), 'calibrating → beginRunning（跳过校准）→ running');
    ok(sm.send(SessionEvent.FINISH), 'running → finish → report');
    ok(sm.send(SessionEvent.START), 'report → start → booting（再来一轮）');
    ok(sm.send(SessionEvent.FAIL), 'booting → fail → error');
    ok(sm.send(SessionEvent.START), 'error → start → booting（失败重试）');
    ok(sm.send(SessionEvent.CANCEL), 'booting → cancel → idle');
  }

  {
    const sm = new SessionStateMachine();
    sm.send(SessionEvent.START);
    sm.send(SessionEvent.BEGIN_RUNNING, { simulated: true });
    ok(sm.state === SessionState.RUNNING, '演示模式直接由 booting 进 running');
    ok(sm.send(SessionEvent.SIM_ENTER, { simulated: true }), 'running 下允许 simEnter 自迁移');
    ok(sm.state === SessionState.RUNNING, 'simEnter 后仍在 RUNNING');
    ok(sm.send(SessionEvent.SIM_EXIT), 'running → simExit → idle');
    ok(sm.state === SessionState.IDLE, '退出演示模式回到 IDLE');
  }

  {
    const runSeq = (steps) => {
      const m = new SessionStateMachine();
      for (const [ev, data] of steps) ok(m.send(ev, data), `前置迁移 ${ev} 成功`);
      return m;
    };

    let sm = new SessionStateMachine();
    ok(!sm.send(SessionEvent.PAUSE), 'IDLE 不允许 pause');
    ok(!sm.send(SessionEvent.FINISH), 'IDLE 不允许 finish');
    ok(sm.state === SessionState.IDLE, '被拒绝后状态不变');

    sm.send(SessionEvent.START);
    sm.send(SessionEvent.BEGIN_RUNNING, calArg);
    ok(!sm.send(SessionEvent.START), 'RUNNING 不允许重复 start');
    ok(!sm.send(SessionEvent.BEGIN_CALIBRATION), 'RUNNING 不允许 beginCalibration');

    sm = new SessionStateMachine();
    sm.send(SessionEvent.START);
    ok(!sm.send(SessionEvent.PAUSE), 'BOOTING 不允许 pause');
    sm.send(SessionEvent.BEGIN_CALIBRATION);
    ok(!sm.send(SessionEvent.PAUSE), 'CALIBRATING 不允许 pause');
    ok(!sm.send(SessionEvent.RESUME), 'CALIBRATING 不允许 resume');

    sm = runSeq([[SessionEvent.START], [SessionEvent.BEGIN_RUNNING, calArg], [SessionEvent.FINISH]]);
    ok(!sm.send(SessionEvent.PAUSE), 'REPORT 不允许 pause');
    ok(!sm.send(SessionEvent.RESUME), 'REPORT 不允许 resume');
  }

  {
    const sm = new SessionStateMachine();
    sm.send(SessionEvent.START);
    sm.send(SessionEvent.BEGIN_CALIBRATION);
    ok(!sm.send(SessionEvent.CALIBRATION_DONE), '缺少校准结果时拒绝 calibrationDone');
    ok(!sm.can(SessionEvent.BEGIN_RUNNING), 'can() 同步反映守卫不通过');
    ok(sm.state === SessionState.CALIBRATING, '守卫拒绝后停留在 CALIBRATING');
    ok(sm.send(SessionEvent.CALIBRATION_DONE, calArg), '带上校准结果后顺利迁移');
  }

  {
    const sm = new SessionStateMachine();
    const log = [];
    const off = sm.onChange((a, b, ev) => log.push(`${a}>${b}:${ev}`));
    sm.send(SessionEvent.START);
    sm.send(SessionEvent.PAUSE);
    ok(log.length === 1 && log[0] === 'idle>booting:start', 'onChange 只通知合法迁移');
    off();
    sm.send(SessionEvent.BEGIN_CALIBRATION);
    ok(log.length === 1, '取消订阅后不再收到通知');
    ok(sm.history.length === 2, 'history 完整保留每次成功迁移');
  }
}

function checkAlarmLifecycle() {
  console.log('\n[15b] 报警计数与恢复闭环');
  const alm = new AlarmSystem();
  const t0 = 10000;

  let ev = alm.update('awake', t0);
  ok(ev === null, '初始清醒无报警事件');

  ev = alm.update('mild', t0 + 1000);
  ok(ev && ev.type === 'alarm' && !ev.suppressed, '首次 mild 立即触发');
  ok(ev.count === 1, `首次 mild 计数为 1 (实际 ${ev?.count})`);
  ok(!ev.escalating, '清醒切到 mild 不算加重');

  const cd = CONFIG.alarm.byLevel.mild.cooldownMs;
  ev = alm.update('mild', t0 + 1000 + cd - 1);
  ok(ev && ev.suppressed === true, '冷却期内重复 mild 被抑制');
  ok(alm.fireCountByLevel.mild === 1, '抑制记录不增加 mild 计数');

  ev = alm.update('moderate', t0 + 5000);
  ok(ev && ev.type === 'alarm' && !ev.suppressed, '升到 moderate 立刻触发');
  ok(ev.escalated === true, '跨级升级标记 escalated=true');
  ok(ev.escalating === true, '跨级升级标记 escalating=true');
  ok(ev.count === 1, 'moderate 首次计数为 1');

  ev = alm.update('awake', t0 + 5100);
  ok(ev === null, '清醒驻留未满时不发恢复事件');
  ev = alm.update('severe', t0 + 5300);
  ok(ev && ev.type === 'alarm', '恢复计时中途切到 severe 照常报警');

  ev = alm.update('awake', t0 + 5600);
  ok(ev === null, '再次回落从新边沿开始计时');
  ev = alm.update('awake', t0 + 6900);
  ok(ev && ev.type === 'recovery', '持续清醒满 1.2s 后发出 recovery 事件');
  ok(ev.durationMs >= 500, `恢复事件附带疲劳段时长 (实际 ${ev?.durationMs})`);
  ok(String(ev.message).includes('恢复'), '恢复事件文案含"恢复"');

  ev = alm.update('mild', t0 + 9000);
  ok(ev && ev.count === 2, '新疲劳段 mild 累计计数为 2');
  ok(alm.activeSince === t0 + 9000, '新疲劳段起点已更新');

  alm.reset();
  ok(alm.fireCountByLevel.mild === 0 && alm.activeSince === null, 'reset 清空分等级计数与段落起点');
}

async function checkRenderLoop() {
  console.log('\n[16] RenderLoop 主循环调度');
  let n = 0;
  const loop = new RenderLoop({
    onFrame: () => {
      n++;
    },
    targetFps: () => 60,
  });

  ok(!loop.running, '新建循环默认未启动');
  loop.start();
  loop.start();
  ok(loop.running, 'start 后处于运行态');

  await sleep(220);
  ok(n >= 4, `60fps 下 220ms 至少跑 4 帧 (实际 ${n})`);

  loop.stop();
  ok(!loop.running, 'stop 后停止运行');

  const snap = n;
  await sleep(120);
  ok(n === snap, 'stop 后不再触发回调');

  let errs = 0;
  let n2 = 0;
  const loop2 = new RenderLoop({
    onFrame: () => {
      n2++;
      if (n2 === 1) throw new Error('boom');
    },
    targetFps: () => 60,
    onError: () => {
      errs++;
    },
  });
  loop2.start();
  await sleep(200);
  loop2.stop();
  ok(errs >= 1 && n2 >= 2, `单帧异常被捕获且循环继续 (errors=${errs}, frames=${n2})`);
}

function checkReliabilityGate() {
  console.log('\n[17] 可靠性门控（中途离座与画面质量）');
  ok(
    assessUnreliable({ facePresent: false, faceLostMs: 4000, faceLostRatio: 0.1 }).unreliable === true,
    '连续丢脸超过阈值立刻判不可靠（先稳定追踪再离座的场景）'
  );
  ok(
    assessUnreliable({ facePresent: false, faceLostMs: 1000, faceLostRatio: 0.1 }).unreliable === false,
    '短暂丢脸（转头或遮挡）仍保持可信'
  );
  ok(
    assessUnreliable({ facePresent: false, faceLostMs: 1000, faceLostRatio: 0.95 }).unreliable === true,
    '累计丢脸比超过 0.5 兜底判不可靠'
  );
  ok(
    assessUnreliable({ facePresent: true, dataValid: false, qualityBadMs: 2000 }).unreliable === true,
    '画质连续不达标超过 1500ms 判不可靠'
  );
  ok(
    assessUnreliable({ facePresent: true, dataValid: false, qualityBadMs: 500 }).unreliable === false,
    '短暂画质波动保持可信'
  );
  ok(assessUnreliable({ facePresent: true, dataValid: true }).reason === null, '正常帧 reason 为 null');

  const eng = new FusionEngine();
  const base = mkInd({
    ts: 500,
    perclos: 0.02,
    maxClosureMs: 200,
    blinkRate: 15,
    avgBlinkMs: 150,
    headDevRatio: 0.02,
    observedMs: 500,
    faceLostMs: 0,
    faceLostRatio: 0,
    qualityBadMs: 0,
  });
  eng.evaluate(base, null);
  const out = eng.evaluate({ ...base, ts: 4500, facePresent: false, faceLostMs: 3500, observedMs: 500 }, null);
  ok(
    out.unreliable === true && out.unreliableReason === '未检测到有效人脸',
    '中途丢脸 3.5s 时 fusion.evaluate 即时判不可靠'
  );
}

function checkReplaySync() {
  console.log('\n[18] 趋势加速器与在线/离线分数一致性');
  const st = advanceTrend(0, 100, 0);
  near(st.trendEma, CONFIG.fusion.trendAlpha * 100, 1e-9, '趋势 EMA 按 CONFIG.fusion.trendAlpha 更新');
  ok(
    st.boost === CONFIG.fusion.trendMaxBoost,
    `正趋势加成封顶于 CONFIG.fusion.trendMaxBoost=${CONFIG.fusion.trendMaxBoost}`
  );

  const seq = Array.from({ length: 30 }, (_, i) => {
    const p = i < 10 ? 0.0 : i < 20 ? 0.9 : 0.2;
    return {
      t: i * 500,
      perclos: p,
      perclosReady: true,
      maxClosureMs: p > 0.5 ? 2000 : 200,
      currentClosureMs: 0,
      blinkRate: 15,
      avgBlinkMs: 150,
      yawnRate: p > 0.5 ? 3 : 0,
      nodRate: 0,
      headDevRatio: 0.02,
      facePresent: 1,
      dataValid: 1,
      level: 'awake',
      score: 0,
      raw: 0,
      closure: 0,
      ear: 0.3,
      mar: 0.1,
      pitch: 0,
      yaw: 0,
      roll: 0,
    };
  });

  const eng = new FusionEngine();
  const live = seq.map(
    (row) =>
      eng.evaluate(
        mkInd({
          ts: row.t,
          perclos: row.perclos,
          maxClosureMs: row.maxClosureMs,
          blinkRate: row.blinkRate,
          avgBlinkMs: row.avgBlinkMs,
          yawnRate: row.yawnRate,
          headDevRatio: 0.02,
          observedMs: row.t,
          faceLostMs: 0,
          faceLostRatio: 0,
          qualityBadMs: 0,
        }),
        null
      ).score
  );

  const rep = replaySession(seq, {});
  ok(rep.valid && rep.curve.length === seq.length, '离线重算覆盖全部点');

  let diff = 0;
  for (let i = 0; i < seq.length; i++) {
    diff = Math.max(diff, Math.abs(rep.curve[i].v - live[i]));
  }
  ok(diff < 0.02, `离线与在线分数逐点一致 (最大偏差 ${diff.toFixed(4)})`);

  const gapSeq = Array.from({ length: 100 }, (_, i) => {
    const off = i >= 20 && i < 80;
    return {
      t: i * 500,
      perclos: off ? 0 : 0.05,
      perclosReady: true,
      maxClosureMs: 200,
      currentClosureMs: 0,
      blinkRate: 15,
      avgBlinkMs: 150,
      yawnRate: 0,
      nodRate: 0,
      headDevRatio: 0.02,
      facePresent: off ? 0 : 1,
      dataValid: off ? 0 : 1,
      level: 'awake',
      score: 0,
      raw: 0,
      closure: 0,
      ear: off ? null : 0.3,
      mar: 0.1,
      pitch: 0,
      yaw: 0,
      roll: 0,
    };
  });

  const gRep = replaySession(gapSeq, {});
  ok(gRep.unreliableMs >= 26000, `离座段计入 unreliableMs (实际 ${gRep.unreliableMs})`);
  const durSum = Object.values(gRep.durations).reduce((a, b) => a + b, 0);
  ok(durSum <= 25000, `有效等级时长不含离座段 (实际 ${durSum}ms ≤ 25000ms)`);
}

function checkMiscCases() {
  console.log('\n[19] ROC 端点、观测时钟、蜂鸣保护、滤波器复位与演示档位');

  // step=3 不能整除 100，仍要补 threshold=0 端点
  const roc = computeRocPr(
    [
      { truth: 'fatigue', score: 90 },
      { truth: 'fatigue', score: 60 },
      { truth: 'normal', score: 30 },
      { truth: 'normal', score: 10 },
    ],
    { step: 3 }
  );
  ok(roc.usable && roc.roc.some((p) => p.threshold === 0), 'step 不整除 100 时 ROC 仍含 threshold=0 端点');
  ok(Math.abs(roc.auc - 1) < 1e-9, '完全线性可分时 AUC=1');

  const drv = new SimulatedDriver();
  const ind = new IndicatorEngine();
  const cal = SimulatedDriver.calibration();
  for (let t = 0; t < 3000; t += 33) ind.update(drv.frame(t), cal, goodQual());
  const acc0 = ind.observeAccumMs;
  ok(acc0 > 0, '正常追踪帧会累计有效观测时长');

  for (let t = 3000; t < 5000; t += 33) ind.update({ ok: false, ts: t }, cal, goodQual());
  ok(ind.observeAccumMs === acc0, '人脸丢失期间有效观测时钟停走');

  ind.update(drv.frame(5000), cal, goodQual());
  ok(ind.observeAccumMs > acc0, '人脸找回后观测时钟恢复累计');

  // gain=0 直接跳过，不然 WebAudio exponentialRampToValueAtTime 会抛 RangeError
  const alm = new AlarmSystem();
  let oscCnt = 0;
  alm.ctx = {
    currentTime: 0,
    createOscillator: () => {
      oscCnt++;
      return {
        type: '',
        frequency: { setValueAtTime() {}, linearRampToValueAtTime() {} },
        connect() {},
        start() {},
        stop() {},
      };
    },
    createGain: () => ({ gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }),
  };
  alm.masterGain = { gain: { value: 1 }, connect() {} };
  alm.muted = false;
  alm.beep({ gain: 0 });
  ok(oscCnt === 0, 'gain=0 时直接静音跳过，不创建 Oscillator');
  alm.beep({ gain: 0.25 });
  ok(oscCnt === 1, '正常 gain 值正常发声');

  const ext = new FeatureExtractor();
  ext.fEarL.push(0.31);
  ext.fEarR.push(0.3);
  ext.extract(null, 1000, 1.5);
  ok(ext.fEarL.buf.length === 0 && ext.fEarR.buf.length === 0, '丢脸时清空 EAR 中值滤波缓冲');

  const sim = new SimulatedDriver();
  sim.setStartStage('severe');
  ok(sim.startOffsetMs === 102000, "setStartStage('severe') 跳到对应偏移 102000ms");
}

function checkHistoryStore() {
  console.log('\n[20] 会话历史存储');
  const mkSum = (i) => ({
    endedAt: new Date(1700000000000 + i * 1000).toISOString(),
    durationMs: 60000 + i,
    worstLevel: 'mild',
    worstLevelLabel: '轻度疲劳',
    finalLevelLabel: '清醒',
    avgScore: 12.34,
    peakScore: 45.67,
    coverage: 0.912,
    insufficient: false,
    measuredMs: 55000,
    unreliableMs: 5000,
    levelDurations: { awake: 40000, mild: 15000, moderate: 0, severe: 0 },
    counts: { blink: 100 },
    engine: { delegate: i % 2 ? '模拟' : 'GPU' },
  });

  const st = mkStore();
  for (let i = 0; i < 12; i++) pushHistory(summaryToEntry(mkSum(i)), st);

  const list = loadHistory(st);
  ok(list.length === MAX_HISTORY, `超过上限时自动截断 (${list.length} ≤ ${MAX_HISTORY})`);
  ok(list[0].endedAt === summaryToEntry(mkSum(11)).endedAt, '最新记录排在最前面');
  ok(list[0].avgScore === 12.3 && list[0].peakScore === 45.7, '展示分数保留一位小数四舍五入');
  ok(list[0].simulated === true && loadHistory(st)[1].simulated === false, '演示模式标记区分准确');
  ok(
    list.every((x) => x.levelDurations && x.counts.blink === 100),
    '关键摘要字段保留完整'
  );

  st.setItem(HISTORY_KEY, '{"broken json');
  ok(loadHistory(st).length === 0, '损坏的 JSON 自动清空返回空数组');

  st.setItem(HISTORY_KEY, '[{"no":1},null,{"endedAt":"2026-01-01T00:00:00.000Z"}]');
  ok(loadHistory(st).length === 1, '结构残缺的条目会被过滤掉');

  clearHistory(st);
  ok(loadHistory(st).length === 0, 'clearHistory 后为空');
}

function checkSingleSourceBounds() {
  console.log('\n[21] 边界常量单源一致性');
  resetConfig();

  loadUserConfig({ getItem: () => JSON.stringify({ capture: { targetFps: 3 } }), removeItem() {} });
  ok(CONFIG.capture.targetFps === MIN_CAPTURE_FPS, `targetFps=3 收口到下限 ${MIN_CAPTURE_FPS}`);

  loadUserConfig({ getItem: () => JSON.stringify({ capture: { targetFps: 60 } }), removeItem() {} });
  ok(CONFIG.capture.targetFps === 60, '合法 targetFps=60 保持不变');
  resetConfig();

  ok(PERCLOS_MU_LO === 0.06 && PERCLOS_MU_HI === 0.32, 'PERCLOS 上下界常量默认为 0.06 / 0.32');

  const lo = FusionEngine.memberships({ perclos: PERCLOS_MU_LO, perclosReady: true }, {});
  const hi = FusionEngine.memberships({ perclos: PERCLOS_MU_HI, perclosReady: true }, {});
  const mid = FusionEngine.memberships({ perclos: (PERCLOS_MU_LO + PERCLOS_MU_HI) / 2, perclosReady: true }, {});
  const unready = FusionEngine.memberships({ perclos: 0.5, perclosReady: false }, {});

  ok(lo.perclos === 0 && hi.perclos === 1, 'PERCLOS 上下界隶属度分别为 0 和 1');
  ok(Math.abs(mid.perclos - 0.5) < 1e-9, 'PERCLOS 中点隶属度为 0.5');
  ok(unready.perclos === 0, 'perclosReady=false 时隶属度归零');

  const fSrc = fs.readFileSync(new URL('../web/js/core/fusion.js', import.meta.url), 'utf8');
  const aSrc = fs.readFileSync(new URL('../web/js/core/analysis.js', import.meta.url), 'utf8');

  ok(fSrc.includes('PERCLOS_MU_LO') && fSrc.includes('PERCLOS_MU_HI'), 'fusion.js 引用公共 PERCLOS 边界常量');
  ok(
    aSrc.includes('PERCLOS_MU_LO') && aSrc.includes('PERCLOS_MU_HI'),
    'analysis.js 与 fusion.js 共用同一套 PERCLOS 边界常量'
  );

  // analysis.js 敏感性扫描列表里有 0.06，这里只卡隶属度和默认边界写法
  const badRe = [/membership\([^)]*0\.06/, /\?\?\s*0\.06\b/, /=>\s*0\.06\b/, /=\s*0\.32\s*;/];
  ok(!badRe.some((re) => re.test(fSrc)), 'fusion.js 无硬编码 PERCLOS 边界');
  ok(!badRe.some((re) => re.test(aSrc)), 'analysis.js 无硬编码 PERCLOS 边界');
}

function goodQual() {
  return {
    face: { valid: true, reasons: [], label: '良好' },
    lighting: { valid: true, label: '良好' },
  };
}

function mkInd(patch = {}) {
  return {
    ts: 1000,
    sessionMs: 1000,
    perclos: 0,
    perclosReady: true,
    dataValid: true,
    facePresent: true,
    closure: 0,
    maxClosureMs: 0,
    currentClosureMs: 0,
    blinkRate: 0,
    avgBlinkMs: 100,
    yawnRate: 0,
    nodRate: 0,
    headDevRatio: 0,
    ...patch,
  };
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function mkStore() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  };
}
