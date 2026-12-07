// FaceLandmarker 推理封装和摄像头采集

import { CONFIG } from '../config.js';

// 拿 import.meta.url 拼绝对地址，防止动态 import 跟 fetch 基准路径不一致
const VENDOR_ROOT = new URL('../../vendor', import.meta.url).href;
const BUNDLE_URL = `${VENDOR_ROOT}/tasks-vision/vision_bundle.mjs`;
const WASM_DIR = `${VENDOR_ROOT}/tasks-vision/wasm`;
const MODEL_URL = `${VENDOR_ROOT}/models/face_landmarker.task`;

const REPO_REF = 'Jaron-Zheng/fatigue-detection-system@gh-pages';
const CDN_MIRRORS = [
  `https://gcore.jsdelivr.net/gh/${REPO_REF}/vendor/models/face_landmarker.task`,
  `https://fastly.jsdelivr.net/gh/${REPO_REF}/vendor/models/face_landmarker.task`,
  `https://cdn.jsdelivr.net/gh/${REPO_REF}/vendor/models/face_landmarker.task`,
];
const PER_MIRROR_TIMEOUT_MS = 20000;

// 回环或局域网地址算本地环境，不走 CDN 竞速
export function isLocalEnv() {
  const host = location.hostname;
  if (host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0') return true;
  return /^192\.168\./.test(host) || /^10\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host);
}

export class FaceEngine {
  constructor() {
    this.landmarker = null;
    this.ready = false;
    this.delegate = null;
    this.lastVideoTime = -1;
    this.initError = null;
    this._vision = null;
    this.stats = { infer: 0, totalMs: 0, lastMs: 0, dropped: 0, errors: 0 };
    this.consecutiveFailures = 0;
    this._modelBuffer = null;
    this._fallingBack = null;
    // VIDEO 模式 ts 只能往上涨，跨会话别重置
    this.lastTimestamp = -1;
  }

  /**
   * 依次载入运行时、WASM 和模型并创建 FaceLandmarker
   * GPU 路径拉不起来时自动退回 CPU
   */
  async init(onProgress = undefined) {
    const emit = (...args) => {
      if (onProgress) onProgress(...args);
    };

    try {
      emit('正在载入推理运行时…', 5, { step: 'runtime' });
      const visionPkg = await raceTimeout(import(BUNDLE_URL), 30000, '加载推理运行时');
      const { FaceLandmarker, FilesetResolver } = visionPkg;
      emit('推理运行时已就绪', 10, { step: 'runtime', status: 'done' });

      emit('正在初始化 WebAssembly…', 20, { step: 'wasm' });
      const fileset = await raceTimeout(FilesetResolver.forVisionTasks(WASM_DIR), 30000, '初始化 WebAssembly');
      this._vision = { FaceLandmarker, fileset };
      emit('WebAssembly 已就绪', 30, { step: 'wasm', status: 'done' });

      emit('正在下载人脸关键点模型…', 35, { step: 'model' });
      let modelBuf = null;
      try {
        modelBuf = await fetchModelBytes((info) => {
          if (info.phase === 'downloading') {
            const pct = 35 + Math.round((info.pct / 100) * 45);
            const gotMb = (info.received / 1048576).toFixed(1);
            const allMb = (info.total / 1048576).toFixed(1);
            emit(`正在下载模型… ${gotMb} / ${allMb} MB（${info.mirror}）`, pct, {
              step: 'model',
              status: 'active',
              detail: `${info.pct}%`,
            });
          } else if (info.phase === 'verifying') {
            const allMb = info.total > 0 ? (info.total / 1048576).toFixed(1) : '';
            emit(`正在校验模型完整性…${allMb ? `（${allMb} MB）` : ''}`, 82, {
              step: 'model',
              status: 'active',
              detail: '校验中',
            });
          } else if (info.phase === 'downloaded') {
            emit('模型下载完成', 85, { step: 'model', status: 'done', detail: info.mirror });
          }
        });
      } catch (modelErr) {
        // 哈希对不上直接中断，坏文件不能继续用
        if (/integrity mismatch/.test(String(modelErr && modelErr.message))) {
          throw new Error(
            '模型文件完整性校验失败（web/vendor/models/face_landmarker.task 与 inventory.json 记录的 SHA-256 不一致）。' +
              '文件可能损坏或被篡改，请运行 node tools/fetch-vendor.js 重新下载后重试。',
            { cause: modelErr }
          );
        }
        console.warn('[FaceEngine] model mirrors failed, fallback to modelAssetPath:', modelErr.message);
      }

      this._modelBuffer = modelBuf;
      emit('正在加载推理引擎…', 88, { step: 'infer' });

      const wanted = CONFIG.capture.delegate === 'CPU' ? 'CPU' : 'GPU';
      try {
        this.landmarker = await raceTimeout(this._create(wanted), 60000, '创建推理引擎（GPU）');
        this.delegate = wanted;
      } catch (gpuErr) {
        // 部分核显/虚拟机 WebGL2 上下文初始化会失败，静默降到 CPU
        console.warn('[FaceEngine] GPU delegate unavailable, fallback to CPU:', gpuErr);
        emit('GPU 不可用，回退 CPU 推理…', 92, { step: 'infer', status: 'active', detail: 'CPU' });
        this.landmarker = await raceTimeout(this._create('CPU'), 60000, '创建推理引擎（CPU）');
        this.delegate = 'CPU';
      }

      this.consecutiveFailures = 0;
      emit('推理引擎就绪', 100, { step: 'infer', status: 'done' });
      this.ready = true;
      return true;
    } catch (err) {
      this.initError = err;
      this.ready = false;
      console.error('[FaceEngine] init failed:', err);
      throw new Error(this._friendlyError(err), { cause: err });
    }
  }

  /** 单帧关键点推理；默认跳过重复帧，离线定步长评测传 skipDedup */
  detect(video, tsMs, skipDedup = false) {
    if (!this.ready || !this.landmarker || video.readyState < 2) return null;
    if (!skipDedup && video.currentTime === this.lastVideoTime) {
      this.stats.dropped++;
      return null;
    }
    this.lastVideoTime = video.currentTime;

    // 强制单调递增，避免 rAF 时间戳抖动或回退导致 MediaPipe 直接抛错
    const stamp = tsMs > this.lastTimestamp ? Math.round(tsMs) : this.lastTimestamp + 1;
    this.lastTimestamp = stamp;

    const startedAt = performance.now();
    let result;
    try {
      result = this.landmarker.detectForVideo(video, stamp);
    } catch (err) {
      this.consecutiveFailures = (this.consecutiveFailures || 0) + 1;
      this.stats.errors = (this.stats.errors || 0) + 1;
      // 连续失败只打前 3 次和每 50 次，防止每帧刷屏拖慢主线程
      if (this.consecutiveFailures <= 3 || this.consecutiveFailures % 50 === 0) {
        console.warn(
          '[FaceEngine] detectForVideo failed, skipping frame (count ' + this.consecutiveFailures + '):',
          err
        );
      }
      return null;
    }

    this.consecutiveFailures = 0;
    const elapsedMs = performance.now() - startedAt;
    this.stats.infer++;
    this.stats.totalMs += elapsedMs;
    this.stats.lastMs = elapsedMs;
    return result;
  }

  // 跑着跑着 GPU 连续报错时切回 CPU，并发进来复用同一个 Promise
  async fallbackToCpu() {
    if (this.delegate === 'CPU' || !this._vision) return false;
    if (this._fallingBack) return this._fallingBack;

    this._fallingBack = (async () => {
      try {
        const nextLandmarker = await this._create('CPU');
        try {
          if (this.landmarker) this.landmarker.close();
        } catch {
          // 旧实例关失败不管
        }
        this.landmarker = nextLandmarker;
        this.delegate = 'CPU';
        this.consecutiveFailures = 0;
        this.lastVideoTime = -1;
        console.warn('[FaceEngine] repeated GPU errors, switched to CPU delegate');
        return true;
      } catch (err) {
        console.error('[FaceEngine] runtime CPU fallback failed:', err);
        return false;
      } finally {
        this._fallingBack = null;
      }
    })();
    return this._fallingBack;
  }

  // 离线视频评测复用同一 landmarker，先把时间戳基准往后跳一段避免撞车
  reserveTimestampBase(gapMs = 2000) {
    return Math.max(0, this.lastTimestamp + gapMs);
  }

  resetStats() {
    this.stats = { infer: 0, totalMs: 0, lastMs: 0, dropped: 0, errors: 0 };
    this.consecutiveFailures = 0;
    this.lastVideoTime = -1;
  }

  close() {
    try {
      if (this.landmarker) this.landmarker.close();
    } catch {
      // 忽略关闭异常
    }
    this.landmarker = null;
    this.ready = false;
  }

  get avgInferMs() {
    return this.stats.infer ? this.stats.totalMs / this.stats.infer : 0;
  }

  _create(delegate) {
    const { FaceLandmarker, fileset } = this._vision;
    // 拷贝一份 buffer，后面回退 CPU 还要复用
    const baseOptions = this._modelBuffer
      ? { modelAssetBuffer: this._modelBuffer.slice(), delegate }
      : { modelAssetPath: MODEL_URL, delegate };

    return FaceLandmarker.createFromOptions(fileset, {
      baseOptions,
      runningMode: 'VIDEO',
      numFaces: 1,
      outputFaceBlendshapes: true,
      outputFacialTransformationMatrixes: true,
      minFaceDetectionConfidence: 0.5,
      minFacePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });
  }

  _friendlyError(err) {
    const message = String((err && err.message) || err);
    if (/fetch|network|Failed to load|404/i.test(message)) {
      return '推理资源加载失败。请确认 web/vendor 下的模型与 wasm 文件完整（可运行 node tools/fetch-vendor.js 重新下载）。';
    }
    if (/WebAssembly|wasm/i.test(message)) {
      return '当前浏览器的 WebAssembly 支持异常，建议使用最新版 Chrome 或 Edge。';
    }
    return '推理引擎初始化失败：' + message;
  }
}

export class CameraSource {
  constructor(videoEl) {
    this.video = videoEl;
    this.stream = null;
    this.deviceId = null;
    this.onTrackLost = null;
    this._boundTrackEnded = null;
    this._startSeq = 0;
  }

  /**
   * 申请摄像头流并等首帧可读
   * 返回实际拿到的分辨率和设备标签
   */
  async start(deviceId = null) {
    if (!CameraSource.supported) {
      if (!window.isSecureContext) {
        throw new Error(
          '当前页面不是安全上下文（需 https:// 或 http://localhost），浏览器禁止访问摄像头。请改用 https 地址或本地 127.0.0.1 访问。'
        );
      }
      throw new Error(
        '当前浏览器不支持摄像头采集（navigator.mediaDevices 不可用）。请使用最新版 Chrome / Edge / Safari。'
      );
    }

    this.stop();
    const seq = ++this._startSeq;
    // 连点切换摄像头时，早先那个还没返回的新流要立刻停轨释放
    const isStale = (curStream) => {
      if (seq === this._startSeq) return false;
      if (curStream) curStream.getTracks().forEach((t) => t.stop());
      return true;
    };

    let stream = null;
    try {
      stream = await this._getUserMedia(this._constraints(deviceId));
    } catch (err) {
      if (err && err.message === 'CAMERA_PERMISSION_TIMEOUT') {
        throw new Error('等待摄像头授权超时（15 秒无响应）。请在浏览器弹窗中点击“允许”，然后重新开始检测。', {
          cause: err,
        });
      }
      const errName = err && err.name;
      if (
        errName === 'OverconstrainedError' ||
        errName === 'ConstraintNotSatisfiedError' ||
        errName === 'NotFoundError'
      ) {
        // 部分老摄像头吃不下理想分辨率约束，放宽后重试一次
        try {
          stream = await this._getUserMedia(this._constraints(deviceId, { relaxed: true }));
        } catch (retryErr) {
          throw new Error(CameraSource.friendlyError(retryErr), { cause: retryErr });
        }
      } else {
        throw new Error(CameraSource.friendlyError(err), { cause: err });
      }
    }

    if (!stream) throw new Error('摄像头启动被取消。');
    if (isStale(stream)) throw new Error('CAMERA_SUPERSEDED');

    if (!deviceId) stream = await this._avoidUndesirableDevice(stream);
    if (isStale(stream)) throw new Error('CAMERA_SUPERSEDED');

    this.stream = stream;
    if (deviceId) this.deviceId = deviceId;

    const videoTrack = stream.getVideoTracks()[0];
    if (videoTrack) {
      this._boundTrackEnded = () => {
        if (this.stream !== stream) return;
        if (typeof this.onTrackLost === 'function') {
          this.onTrackLost(new Error('摄像头连接已断开（设备被拔出、被其他程序占用或权限被系统撤销）。'));
        }
      };
      videoTrack.addEventListener('ended', this._boundTrackEnded);
    }

    // iOS Safari 少这几个属性会被拦 autoplay
    const el = this.video;
    el.muted = true;
    el.defaultMuted = true;
    el.playsInline = true;
    el.setAttribute('playsinline', '');
    el.setAttribute('muted', '');
    el.setAttribute('autoplay', '');
    el.srcObject = stream;

    try {
      await this.ensurePlaying();
      if (seq !== this._startSeq) throw new Error('CAMERA_SUPERSEDED');
      await this._waitFirstFrame();
      if (seq !== this._startSeq) throw new Error('CAMERA_SUPERSEDED');
      return {
        width: el.videoWidth,
        height: el.videoHeight,
        label: videoTrack ? videoTrack.label : 'camera',
      };
    } catch (err) {
      if (err && err.message === 'CAMERA_SUPERSEDED') throw err;
      if (seq !== this._startSeq) throw new Error('CAMERA_SUPERSEDED', { cause: err });
      this.stop();
      if (err && err.message === 'VIDEO_PLAY_BLOCKED') {
        throw new Error(
          '摄像头已授权，但浏览器拒绝播放画面（常见于 iPhone 低电量模式、浏览器自动播放限制或页面长时间未响应操作）。请点击“重试”，或关闭低电量模式后再试。',
          { cause: err }
        );
      }
      throw err;
    }
  }

  stop() {
    this._startSeq++;
    if (this.stream) {
      const videoTrack = this.stream.getVideoTracks()[0];
      if (videoTrack && this._boundTrackEnded) videoTrack.removeEventListener('ended', this._boundTrackEnded);
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
    this._boundTrackEnded = null;
    if (this.video) this.video.srcObject = null;
  }

  // 拿不到权限或浏览器不支持时直接给空数组
  async listCameras() {
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      return list.filter((d) => d.kind === 'videoinput');
    } catch {
      return [];
    }
  }

  // 带退避重试 video.play()，防部分浏览器偶发拦住自动播放
  async ensurePlaying(retries = 3) {
    const el = this.video;
    if (!el.srcObject) throw new Error('VIDEO_NO_STREAM');
    let prevErr = null;
    for (let tryIdx = 0; tryIdx <= retries; tryIdx++) {
      try {
        await el.play();
        if (!el.paused) return true;
      } catch (err) {
        prevErr = err;
      }
      await new Promise((r) => setTimeout(r, 150 * (tryIdx + 1)));
    }
    throw new Error('VIDEO_PLAY_BLOCKED', { cause: prevErr });
  }

  get healthy() {
    const vTrack = this.stream && this.stream.getVideoTracks()[0];
    return !!vTrack && vTrack.readyState === 'live' && !vTrack.muted;
  }

  get aspect() {
    const w = this.video.videoWidth || CONFIG.capture.width;
    const h = this.video.videoHeight || CONFIG.capture.height;
    return w / h;
  }

  // 某些浏览器只触发一次 loadeddata 或压根漏发事件，事件监听配 200ms 轮询双保险
  _waitFirstFrame(timeoutMs = 12000) {
    const el = this.video;
    return new Promise((resolve, reject) => {
      let ended = false;
      function finish(ok, err = null) {
        if (ended) return;
        ended = true;
        clearTimeout(timerId);
        clearInterval(pollId);
        el.removeEventListener('loadeddata', onEvt);
        el.removeEventListener('playing', onEvt);
        el.removeEventListener('error', onErr);
        if (ok) resolve(undefined);
        else reject(err);
      }

      const hasFrame = () => el.readyState >= 2 || el.videoWidth > 0;
      const onEvt = () => {
        if (hasFrame()) finish(true);
      };
      const onErr = () => finish(false, new Error('视频元素报告解码错误，请更换摄像头或浏览器后重试。'));
      const timerId = setTimeout(
        () =>
          finish(
            false,
            new Error(
              '摄像头画面加载超时（12 秒无画面）。请检查设备是否被其他程序占用、隐私挡板是否关闭，或在设置中切换摄像头。'
            )
          ),
        timeoutMs
      );
      const pollId = setInterval(onEvt, 200);

      el.addEventListener('loadeddata', onEvt);
      el.addEventListener('playing', onEvt);
      el.addEventListener('error', onErr);
      if (hasFrame()) finish(true);
    });
  }

  // 笔记本常默认挑到红外解锁镜头或虚拟摄像头，有普通彩色镜头时自动切过去
  async _avoidUndesirableDevice(stream) {
    const currentTrack = stream.getVideoTracks()[0];
    if (!currentTrack || !CameraSource.isUndesirableLabel(currentTrack.label)) return stream;
    const list = await this.listCameras();
    const fallback = list.find((d) => d.deviceId && !CameraSource.isUndesirableLabel(d.label));
    if (!fallback) return stream;

    try {
      const altStream = await this._getUserMedia(this._constraints(fallback.deviceId), 8000);
      if (!altStream) return stream;
      for (const track of stream.getTracks()) track.stop();
      console.info(
        '[Camera] default device looks like IR/virtual (' + currentTrack.label + '), switched to: ' + fallback.label
      );
      this.deviceId = fallback.deviceId;
      return altStream;
    } catch {
      return stream;
    }
  }

  // 超时以后才返回的流要马上 stop，否则指示灯常亮
  async _getUserMedia(constraints, timeoutMs = 15000) {
    let timer = null;
    let closed = false;
    const pending = navigator.mediaDevices.getUserMedia(constraints);
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('CAMERA_PERMISSION_TIMEOUT')), timeoutMs);
    });

    try {
      const res = await Promise.race([
        pending.then((stream) => {
          if (closed) {
            stream.getTracks().forEach((t) => t.stop());
            return null;
          }
          return stream;
        }),
        timeoutPromise,
      ]);
      closed = true;
      return res;
    } catch (err) {
      closed = true;
      pending.then((stream) => stream.getTracks().forEach((t) => t.stop())).catch(() => {});
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  _constraints(deviceId, { relaxed = false } = {}) {
    const cfg = CONFIG.capture;
    if (relaxed) {
      return { audio: false, video: deviceId ? { deviceId: { exact: deviceId } } : true };
    }
    if (deviceId) {
      return {
        audio: false,
        video: { deviceId: { exact: deviceId }, width: { ideal: cfg.width }, height: { ideal: cfg.height } },
      };
    }
    return {
      audio: false,
      video: {
        facingMode: cfg.facingMode,
        width: { ideal: cfg.width },
        height: { ideal: cfg.height },
        frameRate: { ideal: 30 },
      },
    };
  }

  static get supported() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  }

  static isUndesirableLabel(label) {
    return /\b(IR|infrared|depth)\b|红外|深度|virtual|OBS|Snap Camera|ManyCam|XSplit|DroidCam/i.test(label || '');
  }

  /** getUserMedia 常见异常转中文排查提示 */
  static friendlyError(err) {
    const code = err && err.name;
    switch (code) {
      case 'NotAllowedError':
      case 'PermissionDeniedError':
        return '摄像头权限被拒绝。请点击地址栏左侧的图标，把摄像头权限改为“允许”后刷新页面。';
      case 'NotFoundError':
      case 'DevicesNotFoundError':
        return '未找到摄像头设备。请确认设备已连接且未被系统禁用。';
      case 'NotReadableError':
      case 'TrackStartError':
        return '摄像头被其他程序占用（如会议软件、相机应用），或被系统隐私设置禁用。请关闭占用程序 / 检查“设置 → 隐私 → 相机”后重试。';
      case 'OverconstrainedError':
      case 'ConstraintNotSatisfiedError':
        return '摄像头不支持请求的分辨率，请在设置中降低采集分辨率。';
      case 'SecurityError':
        return '当前页面不是安全上下文，无法访问摄像头。请通过 https 或 http://localhost 访问。';
      case 'AbortError':
        return '摄像头启动被系统中断（设备可能正在被另一个应用初始化），请稍后重试。';
      default:
        return '摄像头启动失败：' + ((err && err.message) || String(err));
    }
  }
}

let cachedMeta = null;

// 读取同源 inventory.json 里记录的模型哈希与字节数，结果在会话内缓存
async function fetchModelMeta() {
  if (cachedMeta !== null) return cachedMeta;
  try {
    const res = await fetch(`${VENDOR_ROOT}/inventory.json`);
    if (!res.ok) {
      cachedMeta = {};
      return cachedMeta;
    }
    const json = await res.json();
    const entry = (json.files || []).find((f) => f.file === 'models/face_landmarker.task');
    cachedMeta =
      entry && typeof entry.sha256 === 'string'
        ? { sha: entry.sha256.toLowerCase(), size: typeof entry.size === 'number' ? entry.size : 0 }
        : {};
    return cachedMeta;
  } catch {
    cachedMeta = {};
    return cachedMeta;
  }
}

function mirrorTag(url) {
  try {
    const h = new URL(url).host;
    if (h.startsWith('gcore.')) return 'gcore';
    if (h.startsWith('fastly.')) return 'fastly';
    if (h.startsWith('cdn.')) return 'cdn.jsdelivr';
    return h;
  } catch {
    return url;
  }
}

function raceTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`${label}超时（${ms / 1000}秒无响应）`)), ms)),
  ]);
}

// 非安全上下文（如局域网 HTTP）下 crypto.subtle 不可用，返回 null 跳过哈希比对
async function sha256Hex(bytes) {
  if (!globalThis.crypto?.subtle) return null;
  const raw = await crypto.subtle.digest('SHA-256', bytes);
  const arr = new Uint8Array(raw);
  let out = '';
  for (const b of arr) out += b.toString(16).padStart(2, '0');
  return out;
}

async function downloadMirror(url, expectedSha, onProgress, extController = null, knownSize = 0) {
  const controller = extController || new AbortController();
  const timer = setTimeout(() => controller.abort(), PER_MIRROR_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    // CDN gzip 后 content-length 偏小，优先按 inventory 的字节数算进度
    const contentLen = Number(res.headers.get('content-length')) || 0;
    const totalBytes = knownSize || contentLen;

    if (!res.body) {
      const buf = new Uint8Array(await res.arrayBuffer());
      // 挡掉 CDN 偶尔返回 200 但正文是短错误页的情况
      if (buf.length < 1024) throw new Error('file too small: ' + buf.length);
      if (onProgress) onProgress({ phase: 'verifying', mirror: mirrorTag(url) });
      const digestHex = await sha256Hex(buf);
      if (expectedSha && digestHex && digestHex !== expectedSha) {
        throw new Error(`integrity mismatch: sha256 ${digestHex.slice(0, 12)}… ≠ 期望 ${expectedSha.slice(0, 12)}…`);
      }
      return { buf, url };
    }

    const reader = res.body.getReader();
    const chunks = [];
    let received = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.length;
      if (totalBytes > 0 && onProgress) {
        const pct = Math.min(100, Math.round((received / totalBytes) * 100));
        onProgress({ phase: 'downloading', mirror: mirrorTag(url), received, total: totalBytes, pct });
      }
    }

    if (onProgress) onProgress({ phase: 'verifying', mirror: mirrorTag(url), received, total: totalBytes });
    const merged = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.length;
    }
    if (merged.length < 1024) throw new Error('file too small: ' + merged.length);

    const digestHex = await sha256Hex(merged);
    if (expectedSha && digestHex && digestHex !== expectedSha) {
      throw new Error(`integrity mismatch: sha256 ${digestHex.slice(0, 12)}… ≠ 期望 ${expectedSha.slice(0, 12)}…`);
    }
    return { buf: merged, url };
  } finally {
    clearTimeout(timer);
  }
}

// 线上托管时同时竞速几个 CDN 镜像和同源地址，谁先校验通过就停掉其余请求
async function fetchModelBytes(onProgress = undefined) {
  const meta = await fetchModelMeta();
  const sha = meta.sha || null;
  const size = meta.size || 0;
  if (!sha) console.warn('[FaceEngine] inventory.json missing model sha256, skip integrity check');

  if (isLocalEnv()) {
    const res = await downloadMirror(MODEL_URL, sha, onProgress, null, size);
    return res.buf;
  }

  const sources = [...CDN_MIRRORS, MODEL_URL];
  const controllers = sources.map(() => new AbortController());
  const states = sources.map(() => ({ received: 0, total: 0, phase: 'idle', done: false, failed: false }));

  function pushFastest() {
    if (!onProgress) return;
    let bestIdx = -1;
    let bestPct = -1;
    for (let i = 0; i < states.length; i++) {
      const state = states[i];
      if (state.done || state.failed) continue;
      if (state.phase === 'verifying') {
        bestIdx = i;
        break;
      }
      const pct = state.total > 0 ? (state.received / state.total) * 100 : 0;
      if (pct > bestPct) {
        bestPct = pct;
        bestIdx = i;
      }
    }
    if (bestIdx < 0) return;
    const state = states[bestIdx];
    onProgress({
      phase: state.phase,
      mirror: mirrorTag(sources[bestIdx]),
      pct: state.total > 0 ? Math.min(100, Math.round((state.received / state.total) * 100)) : 0,
      received: state.received,
      total: state.total,
    });
  }

  const jobs = sources.map((url, idx) =>
    downloadMirror(
      url,
      sha,
      (info) => {
        states[idx].received = info.received || 0;
        states[idx].total = info.total || 0;
        states[idx].phase = info.phase;
        pushFastest();
      },
      controllers[idx],
      size
    )
      .then((res) => {
        states[idx].done = true;
        for (let j = 0; j < controllers.length; j++) {
          if (j !== idx) controllers[j].abort();
        }
        if (onProgress) onProgress({ phase: 'downloaded', mirror: mirrorTag(url) });
        return res;
      })
      .catch((e) => {
        states[idx].failed = true;
        if (e && e.name !== 'AbortError') {
          console.warn('[FaceEngine] model mirror failed (' + mirrorTag(url) + '):', e.message);
        }
        throw e;
      })
  );

  try {
    const winner = await Promise.any(jobs);
    return winner.buf;
  } catch (aggErr) {
    // 只要有一个源报哈希不匹配就优先往外抛，别被普通网络超时掩盖
    const list = (aggErr && aggErr.errors) || [aggErr];
    const badHash = list.find((e) => /integrity mismatch/.test(String(e && e.message)));
    if (badHash) throw badHash;
    throw new Error('所有模型镜像源均不可用（' + list.length + ' 个源全部失败）', { cause: aggErr });
  }
}
