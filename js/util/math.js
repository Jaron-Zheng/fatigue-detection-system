export const RAD2DEG = 180 / Math.PI;
export const DEG2RAD = Math.PI / 180;

export function clamp(x, min, max) {
  if (x < min) return min;
  if (x > max) return max;
  return x;
}

export const lerp = (from, to, t) => from + (to - from) * t;

// landmark 是归一化坐标，x 要乘回宽高比不然测出来是扁的
export function dist2(p, q, aspect = 1) {
  return Math.hypot((p.x - q.x) * aspect, p.y - q.y);
}

export const dist3 = (p, q) => Math.hypot(p.x - q.x, p.y - q.y, (p.z || 0) - (q.z || 0));

export function mean(values) {
  if (!values.length) return 0;
  let s = 0;
  for (const v of values) s += v;
  return s / values.length;
}

export function stdev(values, knownMean = null) {
  if (values.length < 2) return 0;
  const avg = knownMean === null ? mean(values) : knownMean;
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    const d = values[i] - avg;
    sum += d * d;
  }
  return Math.sqrt(sum / (values.length - 1));
}

export function percentile(values, q) {
  if (!values.length) return 0;
  const arr = Float64Array.from(values).sort();
  const idx = (arr.length - 1) * clamp(q, 0, 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return arr[lo];
  return lerp(arr[lo], arr[hi], idx - lo);
}

export const median = (values) => percentile(values, 0.5);

export function membership(x, lo, hi) {
  if (!Number.isFinite(x)) return 0;
  if (hi === lo) return x >= hi ? 1 : 0;
  return clamp((x - lo) / (hi - lo), 0, 1);
}

export function membershipS(x, lo, hi) {
  if (!Number.isFinite(x)) return 0;
  if (hi === lo) return x >= hi ? 1 : 0;
  if (x <= lo) return 0;
  if (x >= hi) return 1;
  const t = (x - lo) / (hi - lo);
  const k = 6;
  const s = 1 / (1 + Math.exp(-k * (t - 0.5)));
  // 把 sigmoid 两头残余截掉，重新拉满到 [0, 1]
  const s0 = 1 / (1 + Math.exp(k * 0.5));
  const s1 = 1 / (1 + Math.exp(-k * 0.5));
  return clamp((s - s0) / (s1 - s0), 0, 1);
}

export function membershipTwoSided(x, okLo, okHi, limitLo, limitHi) {
  if (!Number.isFinite(x)) return 0;
  if (x >= okLo && x <= okHi) return 0;
  if (x > okHi) return membership(x, okHi, limitHi);
  return membership(-x, -okLo, -limitLo);
}

export class Ema {
  constructor(alpha = 0.12, start = null) {
    this.alpha = alpha;
    this.value = start;
  }

  push(x) {
    if (!Number.isFinite(x)) return this.value;
    if (this.value === null) {
      this.value = x;
      return x;
    }
    this.value += this.alpha * (x - this.value);
    return this.value;
  }

  reset(start = null) {
    this.value = start;
  }
}

export class MedianFilter {
  constructor(len = 5) {
    this.size = len;
    this.buf = [];
  }

  push(x) {
    if (!Number.isFinite(x)) return this.buf.length ? median(this.buf) : NaN;
    this.buf.push(x);
    if (this.buf.length > this.size) this.buf.shift();
    return median(this.buf);
  }

  reset() {
    this.buf.length = 0;
  }
}

// 4x4 列主序，按 Rz(roll)*Ry(yaw)*Rx(pitch) 拆，跟 OpenCV 对齐
export function matrixToEuler(mat) {
  const m00 = mat[0], m10 = mat[1], m20 = mat[2];
  const m11 = mat[5], m21 = mat[6];
  const m12 = mat[9], m22 = mat[10];
  const cy = Math.hypot(m00, m10);
  let rx, ry, rz;
  if (cy > 1e-6) {
    rx = Math.atan2(m21, m22);
    ry = Math.atan2(-m20, cy);
    rz = Math.atan2(m10, m00);
  } else {
    // 接近万向锁，roll 解不出来直接置 0
    rx = Math.atan2(-m12, m11);
    ry = Math.atan2(-m20, cy);
    rz = 0;
  }
  return { pitch: rx * RAD2DEG, yaw: ry * RAD2DEG, roll: rz * RAD2DEG };
}

export function normalizeAngle(angle) {
  let a = angle % 360;
  if (a > 180) a -= 360;
  else if (a <= -180) a += 360;
  return a;
}

export const fmt = (num, digits = 2, fallback = '--') => (Number.isFinite(num) ? num.toFixed(digits) : fallback);

export function fmtDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '--';
  const sec = Math.floor(ms / 1000);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return h > 0 ? `${pad2(h)}:${pad2(m)}:${pad2(s)}` : `${pad2(m)}:${pad2(s)}`;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}
