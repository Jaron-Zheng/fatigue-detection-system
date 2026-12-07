import { CONFIG } from '../config.js';

const MAX_FILE_BYTES = 1024 * 1024 * 1024;

export class VideoFileSource {
  constructor(videoEl) {
    this.video = videoEl;
    this.url = null;
    this.file = null;
    this.ready = false;
  }

  get duration() {
    if (Number.isFinite(this.video.duration) && this.video.duration > 0) return this.video.duration;
    if (Number.isFinite(this._duration) && this._duration > 0) return this._duration;
    return 0;
  }

  get aspect() {
    const w = this.video.videoWidth || CONFIG.capture.width;
    const h = this.video.videoHeight || CONFIG.capture.height;
    return w / h;
  }

  async load(file) {
    if (!file || typeof file.size !== 'number' || typeof file.name !== 'string') {
      throw new Error('请选择一个本地视频文件。');
    }
    if (file.size <= 0) throw new Error('所选视频为空，请重新选择文件。');
    if (file.size > MAX_FILE_BYTES) {
      throw new Error('视频超过 1GB 安全限制。请裁剪为较短片段后再进行离线评测。');
    }
    if (file.type && !file.type.startsWith('video/')) {
      throw new Error('请选择视频文件。建议使用 MP4（H.264）格式。');
    }

    this.release();
    this.file = file;
    this.url = URL.createObjectURL(file);

    const v = this.video;
    v.srcObject = null;
    v.src = this.url;
    v.muted = true;
    v.playsInline = true;
    v.loop = false;

    await new Promise((resolve, reject) => {
      const tm = setTimeout(() => reject(new Error('视频加载超时，可能是格式不受支持（建议 MP4/H.264）')), 20000);
      const ok = () => {
        clearTimeout(tm);
        resolve(undefined);
      };
      const fail = () => {
        clearTimeout(tm);
        reject(new Error('无法解码该视频文件，请改用 MP4（H.264）格式'));
      };
      if (v.readyState >= 2) {
        ok();
      } else {
        v.addEventListener('loadeddata', ok, { once: true });
        v.addEventListener('error', fail, { once: true });
      }
    });

    if (!Number.isFinite(v.duration) || v.duration <= 0) {
      await new Promise((done) => {
        v.addEventListener('durationchange', () => done(undefined), { once: true });
        setTimeout(done, 1200);
      });
    }
    this._duration = await this._probeDuration();
    this.ready = true;

    return {
      name: file.name,
      sizeBytes: file.size,
      duration: this._duration,
      width: v.videoWidth,
      height: v.videoHeight,
      durationProbed: !Number.isFinite(v.duration) || v.duration <= 0,
    };
  }

  seekTo(sec) {
    const v = this.video;
    return new Promise((resolve) => {
      let finished = false;
      function done() {
        if (finished) return;
        finished = true;
        v.removeEventListener('seeked', done);
        resolve(undefined);
      }

      if (Math.abs(v.currentTime - sec) < 1e-4) {
        // 后台 tab 里 rAF 可能停掉，挂个兜底超时免得评测卡死
        requestAnimationFrame(() => requestAnimationFrame(done));
        setTimeout(done, 200);
        return;
      }
      v.addEventListener('seeked', done);
      v.currentTime = sec;
      setTimeout(done, 800);
    });
  }

  release() {
    if (this.video) {
      this.video.pause();
      this.video.removeAttribute('src');
      this.video.load();
    }
    if (this.url) {
      URL.revokeObjectURL(this.url);
      this.url = null;
    }
    this.ready = false;
    this.file = null;
    this._duration = 0;
  }

  // 流式录的 WebM 经常 duration=Infinity，seek 到极大值逼浏览器钳到末尾读真实时长
  async _probeDuration() {
    const v = this.video;
    if (Number.isFinite(v.duration) && v.duration > 0) return v.duration;

    return new Promise((resolve) => {
      let finished = false;
      function finish(secs) {
        if (finished) return;
        finished = true;
        v.removeEventListener('seeked', onSeek);
        try {
          v.currentTime = 0;
        } catch {
          // ignore
        }
        resolve(Number.isFinite(secs) && secs > 0 ? secs : 0);
      }

      const onSeek = () => finish(v.currentTime);
      v.addEventListener('seeked', onSeek);
      try {
        v.currentTime = 1e7;
      } catch {
        finish(0);
        return;
      }
      setTimeout(() => finish(Number.isFinite(v.duration) ? v.duration : v.currentTime), 3000);
    });
  }
}

export class IntervalAnnotation {
  constructor() {
    this.intervals = [];
  }

  add(start, end, label) {
    const lo = Math.max(0, Math.min(start, end));
    const hi = Math.max(start, end);
    if (hi - lo < 0.2) return { error: '区间过短（至少 0.2 秒）' };
    if (!['normal', 'fatigue', 'ignore'].includes(label)) return { error: '未知标签：' + label };

    // 新区间覆盖旧区间重叠部分
    const next = [];
    for (let i = 0; i < this.intervals.length; i++) {
      const seg = this.intervals[i];
      if (hi <= seg.start || lo >= seg.end) {
        next.push(seg);
      } else {
        if (seg.start < lo) next.push({ ...seg, end: lo });
        if (seg.end > hi) next.push({ ...seg, start: hi });
      }
    }
    next.push({ start: lo, end: hi, label });
    next.sort((a, b) => a.start - b.start);
    this.intervals = next;
    return { ok: true };
  }

  labelAt(tSec) {
    for (let i = 0; i < this.intervals.length; i++) {
      const seg = this.intervals[i];
      if (tSec >= seg.start && tSec < seg.end) return seg.label;
    }
    return null;
  }

  remove(index) {
    if (index >= 0 && index < this.intervals.length) this.intervals.splice(index, 1);
  }

  clear() {
    this.intervals.length = 0;
  }

  get coverage() {
    let sum = 0;
    for (const seg of this.intervals) sum += seg.end - seg.start;
    return sum;
  }

  toJSON() {
    return this.intervals.map((seg) => ({
      start: Number(seg.start.toFixed(2)),
      end: Number(seg.end.toFixed(2)),
      label: seg.label,
    }));
  }

  static fromJSON(arr) {
    const res = new IntervalAnnotation();
    for (const seg of arr || []) res.add(seg.start, seg.end, seg.label);
    return res;
  }
}
