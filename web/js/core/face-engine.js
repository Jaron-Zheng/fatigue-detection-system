// MediaPipe FaceLandmarker 封装 + 摄像头采集

import { CONFIG } from '../config.js';

// 用 import.meta.url 拼绝对路径，避免动态 import 和 fetch 的基准对不上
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

export function isLocalEnv() {
  const h = location.hostname;
  return (
    h === 'localhost' ||
    h === '127.0.0.1' ||
    h === '0.0.0.0' ||
    /^192\.168\./.test(h) ||
    /^10\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h)
  );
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
    // MediaPipe VIDEO 模式时间戳必须单调递增，跨会话也不能清零
    this.lastTimestamp = -1;
  }

  async init(onProgress = undefined) {
    const emit = (...args) => {
      if (onProgress) onProgress(...args);
    };

    try {
      emit('正在载入推理运行时…', 5, { step: 'runtime' });
      const mod = await raceTimeout(import(BUNDLE_URL), 30000, '加载推理运行时');
      const { FaceLandmarker, FilesetResolver } = mod;
      emit('推理运行时已就绪', 10, { step: 'runtime', status: 'done' });

      emit('正在初始化 WebAssembly…', 20, { step: 'wasm' });
      const fileset = await raceTimeout(FilesetResolver.forVisionTasks(WASM_DIR), 30000, '初始化 WebAssembly');
      this._vision = { FaceLandmarker, fileset };
      emit('WebAssembly 已就绪', 30, { step: 'wasm', status: 'done' });

      emit('正在下载人脸关键点模型…', 35, { step: 'model' });
      let buf = null;
      try {
        buf = await fetchModelBytes((info) => {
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
        // 校验不过不能降级，坏模型没法跑
        if (/integrity mismatch/.test(String(modelErr && modelErr.message))) {
          throw new Error(
            '模型文件完整性校验失败（web/vendor/models/face_landmarker.task 与 inventory.json 记录的 SHA-256 不一致）。' +
              '文件可能损坏或被篡改，请运行 node tools/fetch-vendor.js 重新下载后重试。',
            { cause: modelErr },
          );
        }
        console.warn('[FaceEngine] 模型镜像链全部失败，改用 modelAssetPath：', modelErr.message);
      }

      this._modelBuffer = buf;
      emit('正在加载推理引擎…', 88, { step: 'infer' });

      const pref = CONFIG.capture.delegate === 'CPU' ? 'CPU' : 'GPU';
      try {
        this.landmarker = await raceTimeout(this._create(pref), 60000, '创建推理引擎（GPU）');
        this.delegate = pref;
      } catch (gpuErr) {
        console.warn('[FaceEngine] GPU 委托不可用，回退 CPU：', gpuErr);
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
      console.error('[FaceEngine] 初始化失败：', err);
      throw new Error(this._friendlyError(err), { cause: err });
    }
  }

  detect(video, tsMs, skipDedup = false) {
    if (!this.ready || !this.landmarker || video.readyState < 2) return null;
    if (!skipDedup && video.currentTime === this.lastVideoTime) {
      this.stats.dropped++;
      return null;
    }
    this.lastVideoTime = video.currentTime;

    const ts = tsMs > this.lastTimestamp ? Math.round(tsMs) : this.lastTimestamp + 1;
    this.lastTimestamp = ts;

    const t0 = performance.now();
    let res;
    try {
      res = this.landmarker.detectForVideo(video, ts);
    } catch (err) {
      this.consecutiveFailures = (this.consecutiveFailures || 0) + 1;
      this.stats.errors = (this.stats.errors || 0) + 1;
      if (this.consecutiveFailures <= 3 || this.consecutiveFailures % 50 === 0) {
        console.warn('[FaceEngine] detectForVideo 异常，跳过该帧（连续 ' + this.consecutiveFailures + ' 次）：', err);
      }
      return null;
    }

    this.consecutiveFailures = 0;
    const dt = performance.now() - t0;
    this.stats.infer++;
    this.stats.totalMs += dt;
    this.stats.lastMs = dt;
    return res;
  }

  async fallbackToCpu() {
    if (this.delegate === 'CPU' || !this._vision) return false;
    if (this._fallingBack) return this._fallingBack;

    this._fallingBack = (async () => {
      try {
        const cpuLm = await this._create('CPU');
        try {
          if (this.landmarker) this.landmarker.close();
        } catch {
          // ignore
        }
        this.landmarker = cpuLm;
        this.delegate = 'CPU';
        this.consecutiveFailures = 0;
        this.lastVideoTime = -1;
        console.warn('[FaceEngine] GPU 推理连续失败，已在运行期切换为 CPU 委托');
        return true;
      } catch (err) {
        console.error('[FaceEngine] 运行期回退 CPU 失败：', err);
        return false;
      } finally {
        this._fallingBack = null;
      }
    })();
    return this._fallingBack;
  }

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
      // ignore
    }
    this.landmarker = null;
    this.ready = false;
  }

  get avgInferMs() {
    return this.stats.infer ? this.stats.totalMs / this.stats.infer : 0;
  }

  _create(delegate) {
    const { FaceLandmarker, fileset } = this._vision;
    // 每次 slice 一份，CPU 回退还得再建一次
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
    const msg = String((err && err.message) || err);
    if (/fetch|network|Failed to load|404/i.test(msg)) {
      return '推理资源加载失败。请确认 web/vendor 下的模型与 wasm 文件完整（可运行 node tools/fetch-vendor.js 重新下载）。';
    }
    if (/WebAssembly|wasm/i.test(msg)) {
      return '当前浏览器的 WebAssembly 支持异常，建议使用最新版 Chrome 或 Edge。';
    }
    return '推理引擎初始化失败：' + msg;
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

  async start(deviceId = null) {
    if (!CameraSource.supported) {
      if (!window.isSecureContext) {
        throw new Error(
          '当前页面不是安全上下文（需 https:// 或 http://localhost），浏览器禁止访问摄像头。请改用 https 地址或本地 127.0.0.1 访问。',
        );
      }
      throw new Error('当前浏览器不支持摄像头采集（navigator.mediaDevices 不可用）。请使用最新版 Chrome / Edge / Safari。');
    }

    this.stop();
    const seq = ++this._startSeq;
    const isStale = (st) => {
      if (seq === this._startSeq) return false;
      if (st) st.getTracks().forEach((t) => t.stop());
      return true;
    };

    let stream = null;
    try {
      stream = await this._getUserMedia(this._constraints(deviceId));
    } catch (err) {
      if (err && err.message === 'CAMERA_PERMISSION_TIMEOUT') {
        throw new Error('等待摄像头授权超时（15 秒无响应）。请在浏览器弹窗中点击「允许」，然后重新开始检测。', {
          cause: err,
        });
      }
      const name = err && err.name;
      if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError' || name === 'NotFoundError') {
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

    const trk = stream.getVideoTracks()[0];
    if (trk) {
      this._boundTrackEnded = () => {
        if (this.stream !== stream) return;
        if (typeof this.onTrackLost === 'function') {
          this.onTrackLost(new Error('摄像头连接已断开（设备被拔出、被其他程序占用或权限被系统撤销）。'));
        }
      };
      trk.addEventListener('ended', this._boundTrackEnded);
    }

    // iOS Safari 缺这几个属性容易拦自动播放
    const vid = this.video;
    vid.muted = true;
    vid.defaultMuted = true;
    vid.playsInline = true;
    vid.setAttribute('playsinline', '');
    vid.setAttribute('muted', '');
    vid.setAttribute('autoplay', '');
    vid.srcObject = stream;

    try {
      await this.ensurePlaying();
      if (seq !== this._startSeq) throw new Error('CAMERA_SUPERSEDED');
      await this._waitFirstFrame();
      if (seq !== this._startSeq) throw new Error('CAMERA_SUPERSEDED');
      return {
        width: vid.videoWidth,
        height: vid.videoHeight,
        label: trk ? trk.label : 'camera',
      };
    } catch (err) {
      if (err && err.message === 'CAMERA_SUPERSEDED') throw err;
      if (seq !== this._startSeq) throw new Error('CAMERA_SUPERSEDED', { cause: err });
      this.stop();
      if (err && err.message === 'VIDEO_PLAY_BLOCKED') {
        throw new Error(
          '摄像头已授权，但浏览器拒绝播放画面（常见于 iPhone 低电量模式、浏览器自动播放限制或页面长时间未响应操作）。请点击「重试」，或关闭低电量模式后再试。',
          { cause: err },
        );
      }
      throw err;
    }
  }

  stop() {
    this._startSeq++;
    if (this.stream) {
      const trk = this.stream.getVideoTracks()[0];
      if (trk && this._boundTrackEnded) trk.removeEventListener('ended', this._boundTrackEnded);
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    this._boundTrackEnded = null;
    if (this.video) this.video.srcObject = null;
  }

  async listCameras() {
    try {
      const devs = await navigator.mediaDevices.enumerateDevices();
      return devs.filter((d) => d.kind === 'videoinput');
    } catch {
      return [];
    }
  }

  async ensurePlaying(retries = 3) {
    const vid = this.video;
    if (!vid.srcObject) throw new Error('VIDEO_NO_STREAM');
    let lastErr = null;
    for (let i = 0; i <= retries; i++) {
      try {
        await vid.play();
        if (!vid.paused) return true;
      } catch (err) {
        lastErr = err;
      }
      await new Promise((r) => setTimeout(r, 150 * (i + 1)));
    }
    throw new Error('VIDEO_PLAY_BLOCKED', { cause: lastErr });
  }

  get healthy() {
    const trk = this.stream && this.stream.getVideoTracks()[0];
    return !!trk && trk.readyState === 'live' && !trk.muted;
  }

  get aspect() {
    const w = this.video.videoWidth || CONFIG.capture.width;
    const h = this.video.videoHeight || CONFIG.capture.height;
    return w / h;
  }

  _waitFirstFrame(timeoutMs = 12000) {
    const vid = this.video;
    return new Promise((resolve, reject) => {
      let done = false;
      function finish(ok, err = null) {
        if (done) return;
        done = true;
        clearTimeout(tId);
        clearInterval(pId);
        vid.removeEventListener('loadeddata', onEvt);
        vid.removeEventListener('playing', onEvt);
        vid.removeEventListener('error', onErr);
        if (ok) resolve(undefined);
        else reject(err);
      }

      const ready = () => vid.readyState >= 2 || vid.videoWidth > 0;
      const onEvt = () => {
        if (ready()) finish(true);
      };
      const onErr = () => finish(false, new Error('视频元素报告解码错误，请更换摄像头或浏览器后重试。'));
      const tId = setTimeout(
        () =>
          finish(
            false,
            new Error(
              '摄像头画面加载超时（12 秒无画面）。请检查设备是否被其他程序占用、隐私挡板是否关闭，或在设置中切换摄像头。',
            ),
          ),
        timeoutMs,
      );
      const pId = setInterval(onEvt, 200);

      vid.addEventListener('loadeddata', onEvt);
      vid.addEventListener('playing', onEvt);
      vid.addEventListener('error', onErr);
      if (ready()) finish(true);
    });
  }

  async _avoidUndesirableDevice(stream) {
    const trk = stream.getVideoTracks()[0];
    if (!trk || !CameraSource.isUndesirableLabel(trk.label)) return stream;
    const cams = await this.listCameras();
    const okCam = cams.find((d) => d.deviceId && !CameraSource.isUndesirableLabel(d.label));
    if (!okCam) return stream;

    try {
      const next = await this._getUserMedia(this._constraints(okCam.deviceId), 8000);
      if (!next) return stream;
      stream.getTracks().forEach((t) => t.stop());
      console.info('[Camera] 默认设备疑似红外/虚拟摄像头（' + trk.label + '），已自动切换到：' + okCam.label);
      this.deviceId = okCam.deviceId;
      return next;
    } catch {
      return stream;
    }
  }

  // 超时后姗姗来迟的流必须停掉，不然摄像头灯一直亮
  async _getUserMedia(constraints, timeoutMs = 15000) {
    let tid = null;
    let settled = false;
    const req = navigator.mediaDevices.getUserMedia(constraints);
    const timer = new Promise((_, reject) => {
      tid = setTimeout(() => reject(new Error('CAMERA_PERMISSION_TIMEOUT')), timeoutMs);
    });

    try {
      const res = await Promise.race([
        req.then((st) => {
          if (settled) {
            st.getTracks().forEach((t) => t.stop());
            return null;
          }
          return st;
        }),
        timer,
      ]);
      settled = true;
      return res;
    } catch (err) {
      settled = true;
      req.then((st) => st.getTracks().forEach((t) => t.stop())).catch(() => {});
      throw err;
    } finally {
      clearTimeout(tid);
    }
  }

  _constraints(deviceId, { relaxed = false } = {}) {
    const cap = CONFIG.capture;
    if (relaxed) {
      return { audio: false, video: deviceId ? { deviceId: { exact: deviceId } } : true };
    }
    if (deviceId) {
      return {
        audio: false,
        video: { deviceId: { exact: deviceId }, width: { ideal: cap.width }, height: { ideal: cap.height } },
      };
    }
    return {
      audio: false,
      video: {
        facingMode: cap.facingMode,
        width: { ideal: cap.width },
        height: { ideal: cap.height },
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

  static friendlyError(err) {
    const name = err && err.name;
    switch (name) {
      case 'NotAllowedError':
      case 'PermissionDeniedError':
        return '摄像头权限被拒绝。请点击地址栏左侧的图标，把摄像头权限改为「允许」后刷新页面。';
      case 'NotFoundError':
      case 'DevicesNotFoundError':
        return '未找到摄像头设备。请确认设备已连接且未被系统禁用。';
      case 'NotReadableError':
      case 'TrackStartError':
        return '摄像头被其他程序占用（如会议软件、相机应用），或被系统隐私设置禁用。请关闭占用程序 / 检查「设置 → 隐私 → 相机」后重试。';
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

async function fetchModelMeta() {
  if (cachedMeta !== null) return cachedMeta;
  try {
    const resp = await fetch(`${VENDOR_ROOT}/inventory.json`);
    if (!resp.ok) {
      cachedMeta = {};
      return cachedMeta;
    }
    const data = await resp.json();
    const hit = (data.files || []).find((f) => f.file === 'models/face_landmarker.task');
    cachedMeta =
      hit && typeof hit.sha256 === 'string'
        ? { sha: hit.sha256.toLowerCase(), size: typeof hit.size === 'number' ? hit.size : 0 }
        : {};
    return cachedMeta;
  } catch {
    cachedMeta = {};
    return cachedMeta;
  }
}

function mirrorTag(url) {
  try {
    const host = new URL(url).host;
    if (host.startsWith('gcore.')) return 'gcore';
    if (host.startsWith('fastly.')) return 'fastly';
    if (host.startsWith('cdn.')) return 'cdn.jsdelivr';
    return host;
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

async function sha256Hex(bytes) {
  if (!globalThis.crypto?.subtle) return null;
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const view = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < view.length; i++) hex += view[i].toString(16).padStart(2, '0');
  return hex;
}

async function downloadMirror(url, expectedSha, cb, extCtrl = null, knownSize = 0) {
  const ctrl = extCtrl || new AbortController();
  const tid = setTimeout(() => ctrl.abort(), PER_MIRROR_TIMEOUT_MS);
  try {
    const resp = await fetch(url, { signal: ctrl.signal });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    // CDN 开压缩时 content-length 比真实体积小，进度条优先用 inventory 里的 size
    const hdrLen = Number(resp.headers.get('content-length')) || 0;
    const total = knownSize || hdrLen;

    if (!resp.body) {
      const buf = new Uint8Array(await resp.arrayBuffer());
      if (buf.length < 1024) throw new Error('file too small: ' + buf.length);
      if (cb) cb({ phase: 'verifying', mirror: mirrorTag(url) });
      const actual = await sha256Hex(buf);
      if (expectedSha && actual && actual !== expectedSha) {
        throw new Error(`integrity mismatch: sha256 ${actual.slice(0, 12)}… ≠ 期望 ${expectedSha.slice(0, 12)}…`);
      }
      return { buf, url };
    }

    const reader = resp.body.getReader();
    const chunks = [];
    let got = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      got += value.length;
      if (total > 0 && cb) {
        const pct = Math.min(100, Math.round((got / total) * 100));
        cb({ phase: 'downloading', mirror: mirrorTag(url), received: got, total, pct });
      }
    }

    if (cb) cb({ phase: 'verifying', mirror: mirrorTag(url), received: got, total });
    const whole = new Uint8Array(got);
    let off = 0;
    for (let i = 0; i < chunks.length; i++) {
      whole.set(chunks[i], off);
      off += chunks[i].length;
    }
    if (whole.length < 1024) throw new Error('file too small: ' + whole.length);

    const actual = await sha256Hex(whole);
    if (expectedSha && actual && actual !== expectedSha) {
      throw new Error(`integrity mismatch: sha256 ${actual.slice(0, 12)}… ≠ 期望 ${expectedSha.slice(0, 12)}…`);
    }
    return { buf: whole, url };
  } finally {
    clearTimeout(tid);
  }
}

async function fetchModelBytes(onProgress = undefined) {
  const meta = await fetchModelMeta();
  const sha = meta.sha || null;
  const size = meta.size || 0;
  if (!sha) console.warn('[FaceEngine] inventory.json 无模型哈希，跳过完整性校验');

  if (isLocalEnv()) {
    const res = await downloadMirror(MODEL_URL, sha, onProgress, null, size);
    return res.buf;
  }

  const urls = [...CDN_MIRRORS, MODEL_URL];
  const ctrls = urls.map(() => new AbortController());
  const stList = urls.map(() => ({ received: 0, total: 0, phase: 'idle', done: false, failed: false }));

  function pushFastest() {
    if (!onProgress) return;
    let pick = -1;
    let bestPct = -1;
    for (let i = 0; i < stList.length; i++) {
      const st = stList[i];
      if (st.done || st.failed) continue;
      if (st.phase === 'verifying') {
        pick = i;
        break;
      }
      const p = st.total > 0 ? (st.received / st.total) * 100 : 0;
      if (p > bestPct) {
        bestPct = p;
        pick = i;
      }
    }
    if (pick >= 0) {
      const st = stList[pick];
      onProgress({
        phase: st.phase,
        mirror: mirrorTag(urls[pick]),
        pct: st.total > 0 ? Math.min(100, Math.round((st.received / st.total) * 100)) : 0,
        received: st.received,
        total: st.total,
      });
    }
  }

  const tasks = urls.map((url, idx) =>
    downloadMirror(
      url,
      sha,
      (info) => {
        stList[idx].received = info.received || 0;
        stList[idx].total = info.total || 0;
        stList[idx].phase = info.phase;
        pushFastest();
      },
      ctrls[idx],
      size,
    )
      .then((res) => {
        stList[idx].done = true;
        for (let j = 0; j < ctrls.length; j++) {
          if (j !== idx) ctrls[j].abort();
        }
        if (onProgress) onProgress({ phase: 'downloaded', mirror: mirrorTag(url) });
        return res;
      })
      .catch((e) => {
        stList[idx].failed = true;
        if (e && e.name !== 'AbortError') {
          console.warn('[FaceEngine] 模型源失败（' + mirrorTag(url) + '）：', e.message);
        }
        throw e;
      }),
  );

  try {
    const win = await Promise.any(tasks);
    return win.buf;
  } catch (aggErr) {
    const errs = (aggErr && aggErr.errors) || [aggErr];
    const hashErr = errs.find((e) => /integrity mismatch/.test(String(e && e.message)));
    if (hashErr) throw hashErr;
    throw new Error('所有模型镜像源均不可用（' + errs.length + ' 个源全部失败）', { cause: aggErr });
  }
}
