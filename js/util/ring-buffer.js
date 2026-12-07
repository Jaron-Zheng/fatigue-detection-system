// 固定长度环形数组，每帧写入避免 shift 带来抖动和 GC
export class TimeWindow {
  constructor(windowMs, maxHz = 60) {
    this.windowMs = windowMs;
    this.capacity = calcCap(windowMs, maxHz);
    this.ts = new Float64Array(this.capacity);
    this.val = new Float64Array(this.capacity);
    this.head = 0;
    this.size = 0;
  }

  // 改窗口时长；新容量更大时原地扩容，旧样本尽量留着
  setWindow(windowMs, maxHz = 60) {
    if (windowMs === this.windowMs) return;
    const cap = calcCap(windowMs, maxHz);
    this.windowMs = windowMs;
    if (cap > this.capacity) {
      const tsBuf = new Float64Array(cap);
      const valBuf = new Float64Array(cap);
      let count = 0;
      this.forEach((t, v) => {
        tsBuf[count] = t;
        valBuf[count] = v;
        count++;
      });
      this.ts = tsBuf;
      this.val = valBuf;
      this.capacity = cap;
      this.head = count % cap;
      this.size = count;
    }
    if (this.size > 0) {
      const tail = (this.head - 1 + this.capacity) % this.capacity;
      this._evict(this.ts[tail]);
    }
  }

  // 写一条时间戳采样，顺手清掉滑出左边界的旧点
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
    if (this.size === 0) return NaN;
    let acc = 0;
    const cap = this.capacity;
    const base = this.head - this.size + cap;
    for (let i = 0; i < this.size; i++) {
      acc += this.val[(base + i) % cap];
    }
    return acc / this.size;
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

/**
 * 离散事件滑窗
 * 用来算眨眼、哈欠、点头的每分钟频次和平均载荷
 */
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

  // 刚开始观测还不满一个完整窗口，先按已有时长折算每分钟次数
  ratePerMinute(now, observedMs) {
    const n = this.count(now);
    const span = Math.min(this.windowMs, Math.max(1, observedMs));
    return (n * 60000) / span;
  }

  meanPayload(now = performance.now()) {
    this._evict(now);
    let acc = 0;
    let n = 0;
    for (const item of this.items) {
      const val = item.payload;
      if (Number.isFinite(val)) {
        acc += val;
        n++;
      }
    }
    return n > 0 ? acc / n : NaN;
  }

  clear() {
    this.items.length = 0;
  }
}

/** 按真实 dt 加权的布尔滑窗，帧率抖动时 PERCLOS 也不跑偏 */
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

  // 推进一帧布尔值，用 [lastTs, ts] 时长累加前一个状态
  push(ts, state) {
    if (this.lastTs !== null) {
      const dt = ts - this.lastTs;
      if (dt > this.maxGapMs) {
        // 中间空档太久，不能假定人一直闭着眼，直接断开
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

  // 丢脸或暂停调用，未收口那段丢掉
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

  // 当前窗口里 true 占有效观测总时长的比例（0~1）
  ratio(now = this.lastTs) {
    const minTs = (now ?? 0) - this.windowMs;
    let total = 0;
    let onMs = 0;
    for (let i = 0; i < this.intervals.length; i++) {
      const seg = this.intervals[i];
      const dt = Math.max(0, seg.end - Math.max(seg.start, minTs));
      total += dt;
      if (seg.state) onMs += dt;
    }
    return total > 0 ? onMs / total : 0;
  }

  observedMs(now = this.lastTs) {
    const minTs = (now ?? 0) - this.windowMs;
    let total = 0;
    for (let i = 0; i < this.intervals.length; i++) {
      const seg = this.intervals[i];
      total += Math.max(0, seg.end - Math.max(seg.start, minTs));
    }
    return total;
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

// 额外多留 32 槽缓冲，防止瞬时帧率高于 maxHz 时提前覆盖
function calcCap(ms, hz) {
  return Math.max(64, Math.ceil((ms / 1000) * hz) + 32);
}
