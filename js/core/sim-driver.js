// 虚拟驾驶员信号发生器，没摄像头时演示和回归测试都靠它

function unitClamp(v) {
  if (v < 0) return 0;
  if (v > 1) return 1;
  return v;
}

const PHASES = [
  {
    name: '清醒',
    until: 25000,
    blinkPerMin: 15,
    blinkMs: [90, 150],
    yawnPerMin: 0,
    longClosureChance: 0,
    longClosureMs: [0, 0],
    nodPerMin: 0,
    headSway: 2.5,
  },
  {
    name: '轻度疲劳',
    until: 62000,
    blinkPerMin: 26,
    blinkMs: [160, 280],
    yawnPerMin: 3.5,
    longClosureChance: 0.35,
    longClosureMs: [560, 950],
    nodPerMin: 2.6,
    headSway: 4.5,
  },
  {
    name: '中度疲劳',
    until: 102000,
    blinkPerMin: 24,
    blinkMs: [250, 430],
    yawnPerMin: 3.5,
    longClosureChance: 0.5,
    longClosureMs: [700, 1400],
    nodPerMin: 4.0,
    headSway: 7,
  },
  {
    name: '重度疲劳',
    until: 147000,
    blinkPerMin: 22,
    blinkMs: [340, 540],
    yawnPerMin: 2.5,
    longClosureChance: 0.7,
    longClosureMs: [2000, 3400],
    nodPerMin: 7.0,
    headSway: 12,
  },
];

const CYCLE_MS = PHASES[PHASES.length - 1].until;
const START_OFFSETS = { awake: 0, mild: 25000, moderate: 62000, severe: 102000 };

const EAR_OPEN = 0.3;
const EAR_CLOSED = 0.055;
const MAR_CLOSED = 0.06;
const MAR_YAWN = 0.85;

export class SimulatedDriver {
  constructor() {
    this.reset();
  }

  setStartStage(stage) {
    this.startOffsetMs = START_OFFSETS[stage] ?? 0;
  }

  // 按总周期取余，定位当前 elapsed 落在哪一段
  currentPhase(elapsed) {
    const modT = elapsed % CYCLE_MS;
    for (const phase of PHASES) {
      if (modT < phase.until) return { p: phase, t: modT };
    }
    return { p: PHASES[PHASES.length - 1], t: modT };
  }

  /** 生成指定时刻的合成特征帧，字段对齐 FeatureExtractor.extract */
  frame(ts) {
    if (this.t0 === null) {
      this.t0 = ts - (this.startOffsetMs || 0);
      this.nextBlinkAt = ts + 800;
    }

    const elapsed = ts - this.t0;
    const hit = this.currentPhase(elapsed);
    const phase = hit.p;
    this.phaseName = phase.name;
    this.phaseElapsed = hit.t;

    const rand = this._rng;

    if (ts >= this.nextBlinkAt) {
      const isLong = rand() < phase.longClosureChance;
      const rangeMs = isLong ? phase.longClosureMs : phase.blinkMs;
      this.blinkDur = rangeMs[0] + rand() * (rangeMs[1] - rangeMs[0]);
      this.blinkUntil = ts + this.blinkDur;
      const baseGap = 60000 / Math.max(0.5, phase.blinkPerMin);
      this.nextBlinkAt = ts + this.blinkDur + baseGap * (0.65 + rand() * 0.7);
    }
    const eyeShut = ts < this.blinkUntil;

    if (phase.yawnPerMin > 0 && ts >= this.nextYawnAt) {
      const yawnDur = 2400 + rand() * 1600;
      this.yawnStart = ts;
      this.yawnDur = yawnDur;
      this.yawnUntil = ts + yawnDur;
      this.nextYawnAt = ts + yawnDur + (60000 / phase.yawnPerMin) * (0.7 + rand() * 0.6);
    }
    const isYawn = ts < this.yawnUntil;

    if (phase.nodPerMin > 0 && ts >= this.nextNodAt) {
      this.nodUntil = ts + 620;
      this.nodPhase = ts;
      this.nextNodAt = ts + 620 + (60000 / phase.nodPerMin) * (0.6 + rand() * 0.8);
    }
    const isNod = ts < this.nodUntil;

    // 用半周期余弦做眼皮开合的缓入缓出
    let ear = EAR_OPEN;
    if (eyeShut) {
      const durSafe = Math.max(1, this.blinkDur);
      const frac = 1 - (this.blinkUntil - ts) / durSafe;
      const ramp = Math.min(0.28, 120 / durSafe);
      let env = 1;
      if (frac < ramp) env = frac / ramp;
      else if (frac > 1 - ramp) env = (1 - frac) / ramp;
      env = 0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, Math.max(0, env)));
      ear = EAR_OPEN + (EAR_CLOSED - EAR_OPEN) * env;
    }
    ear += (rand() - 0.5) * 0.006;

    let mar = MAR_CLOSED + Math.sin(elapsed / 900) * 0.012;
    if (isYawn && this.yawnDur > 0) {
      // 指数压到 0.55 让张嘴波峰更平宽，贴近真实打哈欠
      const prog = unitClamp((ts - this.yawnStart) / this.yawnDur);
      mar = MAR_CLOSED + (MAR_YAWN - MAR_CLOSED) * Math.sin(Math.PI * prog) ** 0.55;
    }
    mar += (rand() - 0.5) * 0.004;

    const swayAmp = phase.headSway;
    let pitch = Math.sin(elapsed / 2600) * swayAmp * 0.5;
    const yaw = Math.sin(elapsed / 3700 + 1.2) * swayAmp;
    const roll = Math.sin(elapsed / 4300 + 0.5) * swayAmp * 0.35;
    if (isNod) {
      const prog = (ts - this.nodPhase) / 620;
      pitch += Math.sin(Math.PI * Math.min(1, prog)) * 22;
    }
    if (phase.name === '重度疲劳') pitch += 8 + Math.sin(elapsed / 1800) * 4;

    const prevPitch = this._prevPitch;
    const prevTs = this._prevTs;
    let pitchVel = 0;
    if (prevPitch !== undefined && prevTs !== undefined && ts > prevTs) {
      pitchVel = ((pitch - prevPitch) * 1000) / (ts - prevTs);
    }
    this._prevPitch = pitch;
    this._prevTs = ts;

    const blinkVal = unitClamp((EAR_OPEN - ear) / (EAR_OPEN - EAR_CLOSED)) * 0.95 + 0.03;
    const jawVal = unitClamp((mar - MAR_CLOSED) / (MAR_YAWN - MAR_CLOSED)) * 0.95;

    return {
      ok: true,
      ts,
      simulated: true,
      phase: phase.name,
      landmarks: null,
      ear,
      earL: ear,
      earR: ear,
      earRaw: { l: ear, r: ear },
      mar,
      pitch,
      yaw,
      roll,
      pitchVel,
      poseSource: 'simulated',
      scale: 0.22,
      gaze: { h: 0, v: 0 },
      blend: { eyeBlinkLeft: blinkVal, eyeBlinkRight: blinkVal, jawOpen: jawVal },
      blinkScore: blinkVal,
      squintScore: 0,
      browDown: 0,
      jawOpen: jawVal,
    };
  }

  reset() {
    this.t0 = null;
    this.startOffsetMs = 0;
    this.nextBlinkAt = 0;
    this.blinkUntil = 0;
    this.blinkDur = 0;
    this.nextYawnAt = 2500;
    this.yawnUntil = 0;
    this.yawnStart = 0;
    this.yawnDur = 0;
    this.nextNodAt = 4000;
    this.nodUntil = 0;
    this.nodPhase = 0;
    this.phaseName = '清醒';
    this.cycles = 0;
    // 写死种子，保证回放和单测波形一致
    this._rng = createRng(20250730);
  }

  static calibration() {
    return {
      ok: true,
      simulated: true,
      quality: 1,
      qualityLabel: '模拟',
      sampleCount: 0,
      earBaseline: EAR_OPEN,
      earStdev: 0.004,
      earCloseThresh: EAR_OPEN * 0.72,
      earOpenThresh: EAR_OPEN * 0.8,
      marBaseline: MAR_CLOSED,
      marOpenThresh: MAR_CLOSED + 0.35,
      pitch0: 0,
      yaw0: 0,
      roll0: 0,
      scaleBaseline: 0.22,
      blinkScoreBaseline: 0.05,
      calibratedAt: new Date().toISOString(),
    };
  }
}

// Mulberry32 轻量伪随机，够确定性回放用
function createRng(seed) {
  let state = seed >>> 0;
  return function () {
    state = (state + 0x6d2b79f5) >>> 0;
    let tmp = Math.imul(state ^ (state >>> 15), state | 1);
    tmp ^= tmp + Math.imul(tmp ^ (tmp >>> 7), tmp | 61);
    return ((tmp ^ (tmp >>> 14)) >>> 0) / 4294967296;
  };
}
