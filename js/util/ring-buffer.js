// 定长环形缓冲，高频推数据不用 shift 免得老触发 GC
export class TimeWindow {
  constructor(windowMs, maxHz = 60) {
    this.windowMs = windowMs;
    this.capacity = calcCap(windowMs, maxHz);
    this.ts = new Float64Array(this.capacity);
    this.val = new Float64Array(this.capacity);
    this.head = 0;
    this.size = 0;
  }

  setWindow(windowMs, maxHz = 60) {
    if (windowMs === this.windowMs) return;
    const cap = calcCap(windowMs, maxHz);
    this.windowMs = windowMs;
    if (cap > this.capacity) {
      const tsBuf = new Float64Array(cap);
      const valBuf = new Float64Array(cap);
      let cnt = 0;
      this.forEach((t, v) => {
        tsBuf[cnt] = t;
        valBuf[cnt] = v;
        cnt++;
      });
      this.ts = tsBuf;
      this.val = valBuf;
      this.capacity = cap;
      this.head = cnt % cap;
      this.size = cnt;
    }
    if (this.size > 0) {
      const tail = (this.head - 1 + this.capacity) % this.capacity;
      this._evict(this.ts[tail]);
    }
  }

  push(ts, val) {
    this.ts[this.head] = ts;
    this.val[this.head] = val;
    this.head = (this.head + 1) % this.capacity;
    if (this.size < this.capacity) this.size++;
    this._evict(ts);
  }

  _evict(now) {
    const minTs = now - this.windowMs;
    while (this.size > 0) {
      const idx = (this.head - this.size + this.capacity) % this.capacity;
      if (this.ts[idx] >= minTs) break;
      this.size--;
    }
  }

  forEach(fn) {
    for (let i = 0; i < this.size; i++) {
      const idx = (this.head - this.size + i + this.capacity) % this.capacity;
      fn(this.ts[idx], this.val[idx], i);
    }
  }

  mean() {
    if (!this.size) return NaN;
    let sum = 0;
    for (let i = 0; i < this.size; i++) {
      const idx = (this.head - this.size + i + this.capacity) % this.capacity;
      sum += this.val[idx];
    }
    return sum / this.size;
  }

  ratio(predicate) {
    if (!this.size) return NaN;
    let hit = 0;
    this.forEach((t, v) => {
      if (predicate(v, t)) hit++;
    });
    return hit / this.size;
  }

  span() {
    if (this.size < 2) return 0;
    const first = (this.head - this.size + this.capacity) % this.capacity;
    const last = (this.head - 1 + this.capacity) % this.capacity;
    return this.ts[last] - this.ts[first];
  }

  toArray() {
    const out = new Array(this.size);
    this.forEach((t, v, i) => {
      out[i] = { t, v };
    });
    return out;
  }

  latest() {
    if (!this.size) return null;
    const idx = (this.head - 1 + this.capacity) % this.capacity;
    return { t: this.ts[idx], v: this.val[idx] };
  }

  clear() {
    this.head = 0;
    this.size = 0;
  }
}

export class EventWindow {
  constructor(windowMs) {
    this.windowMs = windowMs;
    this.items = [];
  }

  setWindow(ms) {
    this.windowMs = ms;
  }

  push(ts, payload = null) {
    this.items.push({ ts, payload });
    this._evict(ts);
  }

  _evict(now) {
    const minTs = now - this.windowMs;
    let n = 0;
    while (n < this.items.length && this.items[n].ts < minTs) n++;
    if (n > 0) this.items.splice(0, n);
  }

  count(now = performance.now()) {
    this._evict(now);
    return this.items.length;
  }

  // 启动初期还不满一个窗口，按实际观测时长折算成次/分
  ratePerMinute(now, observedMs) {
    const cnt = this.count(now);
    const base = Math.min(this.windowMs, Math.max(1, observedMs));
    return (cnt * 60000) / base;
  }

  meanPayload(now = performance.now()) {
    this._evict(now);
    let sum = 0;
    let cnt = 0;
    for (let i = 0; i < this.items.length; i++) {
      const v = this.items[i].payload;
      if (Number.isFinite(v)) {
        sum += v;
        cnt++;
      }
    }
    return cnt ? sum / cnt : NaN;
  }

  clear() {
    this.items.length = 0;
  }
}

export class TimeWeightedWindow {
  constructor(windowMs, maxGapMs = 400) {
    this.windowMs = windowMs;
    this.maxGapMs = maxGapMs;
    /** @type {{start:number,end:number,state:boolean}[]} */
    this.intervals = [];
    this.lastTs = null;
    this.lastState = false;
    this.validSampleCount = 0;
    this.validSampleTimes = [];
  }

  setWindow(windowMs) {
    this.windowMs = windowMs;
  }

  push(ts, state) {
    if (this.lastTs !== null) {
      const dt = ts - this.lastTs;
      if (dt > this.maxGapMs) {
        // 断档太长，中间状态未知，千万别顺延成闭眼
        this.lastTs = null;
      } else if (dt > 0) {
        this.intervals.push({ start: this.lastTs, end: ts, state: this.lastState });
      }
    }
    this.lastTs = ts;
    this.lastState = state;
    this.validSampleTimes.push(ts);
    this._trim(ts);
  }

  // 丢脸或暂停时打断，未闭合的那段直接作废
  interrupt() {
    this.lastTs = null;
  }

  _trim(now) {
    const minTs = now - this.windowMs;
    let i = 0;
    while (i < this.intervals.length && this.intervals[i].end <= minTs) i++;
    if (i > 0) this.intervals.splice(0, i);
    let j = 0;
    while (j < this.validSampleTimes.length && this.validSampleTimes[j] < minTs) j++;
    if (j > 0) this.validSampleTimes.splice(0, j);
  }

  ratio(now = this.lastTs) {
    const minTs = (now ?? 0) - this.windowMs;
    let tot = 0;
    let hit = 0;
    for (const seg of this.intervals) {
      const dt = Math.max(0, seg.end - Math.max(seg.start, minTs));
      tot += dt;
      if (seg.state) hit += dt;
    }
    return tot > 0 ? hit / tot : 0;
  }

  observedMs(now = this.lastTs) {
    const minTs = (now ?? 0) - this.windowMs;
    let tot = 0;
    for (const seg of this.intervals) {
      tot += Math.max(0, seg.end - Math.max(seg.start, minTs));
    }
    return tot;
  }

  get sampleCount() {
    return this.validSampleTimes.length;
  }

  clear() {
    this.intervals.length = 0;
    this.validSampleTimes.length = 0;
    this.lastTs = null;
    this.lastState = false;
  }
}

function calcCap(ms, hz) {
  return Math.max(64, Math.ceil((ms / 1000) * hz) + 32);
}
