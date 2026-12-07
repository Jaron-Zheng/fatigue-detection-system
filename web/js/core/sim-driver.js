// 模拟驾驶员，无摄像头演示和单测用

function unitClamp(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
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

const EAR_OPEN = 0.30;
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

  currentPhase(elapsed) {
    const t = elapsed % CYCLE_MS;
    for (let i = 0; i < PHASES.length; i++) {
      if (t < PHASES[i].until) return { p: PHASES[i], t };
    }
    return { p: PHASES[PHASES.length - 1], t };
  }

  frame(ts) {
    if (this.t0 === null) {
      this.t0 = ts - (this.startOffsetMs || 0);
      this.nextBlinkAt = ts + 800;
    }

    const dt = ts - this.t0;
    const cur = this.currentPhase(dt);
    const ph = cur.p;
    this.phaseName = ph.name;
    this.phaseElapsed = cur.t;

    const rnd = this._rng;

    if (ts >= this.nextBlinkAt) {
      const isLong = rnd() < ph.longClosureChance;
      const span = isLong ? ph.longClosureMs : ph.blinkMs;
      this.blinkDur = span[0] + rnd() * (span[1] - span[0]);
      this.blinkUntil = ts + this.blinkDur;
      const gap = 60000 / Math.max(0.5, ph.blinkPerMin);
      this.nextBlinkAt = ts + this.blinkDur + gap * (0.65 + rnd() * 0.7);
    }
    const closed = ts < this.blinkUntil;

    if (ph.yawnPerMin > 0 && ts >= this.nextYawnAt) {
      const len = 2400 + rnd() * 1600;
      this.yawnStart = ts;
      this.yawnDur = len;
      this.yawnUntil = ts + len;
      this.nextYawnAt = ts + len + (60000 / ph.yawnPerMin) * (0.7 + rnd() * 0.6);
    }
    const yawnOn = ts < this.yawnUntil;

    if (ph.nodPerMin > 0 && ts >= this.nextNodAt) {
      this.nodUntil = ts + 620;
      this.nodPhase = ts;
      this.nextNodAt = ts + 620 + (60000 / ph.nodPerMin) * (0.6 + rnd() * 0.8);
    }
    const nodOn = ts < this.nodUntil;

    // 余弦缓入缓出，模拟眼皮开合
    let ear = EAR_OPEN;
    if (closed) {
      const u = 1 - (this.blinkUntil - ts) / Math.max(1, this.blinkDur);
      const edge = Math.min(0.28, 120 / Math.max(1, this.blinkDur));
      let k = 1;
      if (u < edge) k = u / edge;
      else if (u > 1 - edge) k = (1 - u) / edge;
      k = 0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, Math.max(0, k)));
      ear = EAR_OPEN + (EAR_CLOSED - EAR_OPEN) * k;
    }
    ear += (rnd() - 0.5) * 0.006;

    let mar = MAR_CLOSED + Math.sin(dt / 900) * 0.012;
    if (yawnOn && this.yawnDur > 0) {
      const u = unitClamp((ts - this.yawnStart) / this.yawnDur);
      mar = MAR_CLOSED + (MAR_YAWN - MAR_CLOSED) * Math.sin(Math.PI * u) ** 0.55;
    }
    mar += (rnd() - 0.5) * 0.004;

    const sway = ph.headSway;
    let pitch = Math.sin(dt / 2600) * sway * 0.5;
    const yaw = Math.sin(dt / 3700 + 1.2) * sway;
    const roll = Math.sin(dt / 4300 + 0.5) * sway * 0.35;
    if (nodOn) {
      const u = (ts - this.nodPhase) / 620;
      pitch += Math.sin(Math.PI * Math.min(1, u)) * 22;
    }
    if (ph.name === '重度疲劳') pitch += 8 + Math.sin(dt / 1800) * 4;

    const prevP = this._prevPitch;
    const prevT = this._prevTs;
    let pitchVel = 0;
    if (prevP !== undefined && prevT !== undefined && ts > prevT) {
      pitchVel = ((pitch - prevP) * 1000) / (ts - prevT);
    }
    this._prevPitch = pitch;
    this._prevTs = ts;

    const bs = unitClamp((EAR_OPEN - ear) / (EAR_OPEN - EAR_CLOSED)) * 0.95 + 0.03;
    const jaw = unitClamp((mar - MAR_CLOSED) / (MAR_YAWN - MAR_CLOSED)) * 0.95;

    return {
      ok: true,
      ts,
      simulated: true,
      phase: ph.name,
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
      blend: { eyeBlinkLeft: bs, eyeBlinkRight: bs, jawOpen: jaw },
      blinkScore: bs,
      squintScore: 0,
      browDown: 0,
      jawOpen: jaw,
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
    // 固定种子，回放和单测结果可复现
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

function createRng(seed) {
  let s = seed >>> 0;
  return function () {
    s = (s + 0x6d2b79f5) >>> 0;
    let x = Math.imul(s ^ (s >>> 15), s | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}
