// 本地视频文件解码封装与时间区间标注管理，供视频离线评测使用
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
    const width = this.video.videoWidth || CONFIG.capture.width;
    const height = this.video.videoHeight || CONFIG.capture.height;
    return width / height;
  }

  /**
   * 校验并挂载本地视频文件
   * 等首帧可读后再探测准确时长
   */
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

    const video = this.video;
    video.srcObject = null;
    video.src = this.url;
    video.muted = true;
    video.playsInline = true;
    video.loop = false;

    await new Promise((resolve, reject) => {
      const timeoutId = setTimeout(
        () => reject(new Error('视频加载超时，可能是格式不受支持（建议 MP4/H.264）')),
        20000
      );
      const onOk = () => {
        clearTimeout(timeoutId);
        resolve(undefined);
      };
      const onErr = () => {
        clearTimeout(timeoutId);
        reject(new Error('无法解码该视频文件，请改用 MP4（H.264）格式'));
      };
      if (video.readyState < 2) {
        video.addEventListener('loadeddata', onOk, { once: true });
        video.addEventListener('error', onErr, { once: true });
      } else {
        onOk();
      }
    });

    if (!Number.isFinite(video.duration) || video.duration <= 0) {
      await new Promise((done) => {
        video.addEventListener('durationchange', () => done(undefined), { once: true });
        setTimeout(done, 1200);
      });
    }
    this._duration = await this._probeDuration();
    this.ready = true;
    const probed = !Number.isFinite(video.duration) || video.duration <= 0;

    return {
      name: file.name,
      sizeBytes: file.size,
      duration: this._duration,
      width: video.videoWidth,
      height: video.videoHeight,
      durationProbed: probed,
    };
  }

  // 跳到目标秒数等 seeked，带超时兜底防止坏关键帧把评测卡死
  seekTo(sec) {
    const video = this.video;
    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        video.removeEventListener('seeked', finish);
        resolve(undefined);
      };

      if (Math.abs(video.currentTime - sec) < 1e-4) {
        // 后台标签页 rAF 会被暂停，补个定时器兜底防卡死
        requestAnimationFrame(() => requestAnimationFrame(finish));
        setTimeout(finish, 200);
        return;
      }
      video.addEventListener('seeked', finish);
      video.currentTime = sec;
      setTimeout(finish, 800);
    });
  }

  // 停播、解绑 src 并收回 Blob URL，别让大视频一直占内存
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

  // 流式录制的 WebM 常见 duration=Infinity，先 seek 到很大值让浏览器落到末尾再读时长
  async _probeDuration() {
    const vid = this.video;
    if (Number.isFinite(vid.duration) && vid.duration > 0) return vid.duration;

    return new Promise((resolve) => {
      let settled = false;
      function settle(val) {
        if (settled) return;
        settled = true;
        vid.removeEventListener('seeked', handleSeek);
        try {
          vid.currentTime = 0;
        } catch {
          // 复位失败直接略过
        }
        resolve(Number.isFinite(val) && val > 0 ? val : 0);
      }

      const handleSeek = () => settle(vid.currentTime);
      vid.addEventListener('seeked', handleSeek);
      try {
        vid.currentTime = 1e7;
      } catch {
        settle(0);
        return;
      }
      setTimeout(() => settle(Number.isFinite(vid.duration) ? vid.duration : vid.currentTime), 3000);
    });
  }
}

export class IntervalAnnotation {
  constructor() {
    this.intervals = [];
  }

  /** 新增标注区间，重叠到的旧区间会自动裁剪覆盖 */
  add(start, end, label) {
    const rangeStart = Math.max(0, Math.min(start, end));
    const rangeEnd = Math.max(start, end);
    if (rangeEnd - rangeStart < 0.2) return { error: '区间过短（至少 0.2 秒）' };
    if (label !== 'normal' && label !== 'fatigue' && label !== 'ignore') return { error: '未知标签：' + label };

    // 新标注压过旧区间时把重叠段裁掉
    const kept = [];
    for (const cur of this.intervals) {
      if (rangeEnd <= cur.start || rangeStart >= cur.end) {
        kept.push(cur);
      } else {
        if (cur.start < rangeStart) kept.push({ ...cur, end: rangeStart });
        if (cur.end > rangeEnd) kept.push({ ...cur, start: rangeEnd });
      }
    }
    kept.push({ start: rangeStart, end: rangeEnd, label });
    kept.sort((a, b) => a.start - b.start);
    this.intervals = kept;
    return { ok: true };
  }

  // 左闭右开 [start, end) 查这一刻的人工标签
  labelAt(tSec) {
    for (const cur of this.intervals) {
      if (tSec >= cur.start && tSec < cur.end) return cur.label;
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
    let acc = 0;
    for (let i = 0; i < this.intervals.length; i++) {
      acc += this.intervals[i].end - this.intervals[i].start;
    }
    return acc;
  }

  toJSON() {
    return this.intervals.map((cur) => ({
      start: Number(cur.start.toFixed(2)),
      end: Number(cur.end.toFixed(2)),
      label: cur.label,
    }));
  }

  static fromJSON(arr) {
    const annotation = new IntervalAnnotation();
    const list = arr || [];
    for (let i = 0; i < list.length; i++) {
      const cur = list[i];
      annotation.add(cur.start, cur.end, cur.label);
    }
    return annotation;
  }
}
