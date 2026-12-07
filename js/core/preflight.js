// 启动自检，通过 env 注入探针方便离线单测
export const STATUS_LABEL = { ok: '正常', warn: '降级', fail: '异常' };

export function preflightSummaryLabel(summary) {
  const map = { pass: '环境正常', degraded: '可运行（部分降级）', fail: '缺少必要运行环境' };
  return map[summary] || summary;
}

/** @param {any} [env] */
export async function runPreflight(env = {}) {
  const p = { ...defaultEnv(), ...env };
  const items = [];

  const assets = [
    ['vendor/tasks-vision/vision_bundle.mjs', '视觉任务库'],
    ['vendor/tasks-vision/wasm/vision_wasm_internal.wasm', 'WASM 运行时'],
    ['vendor/models/face_landmarker.task', '人脸关键点模型'],
  ];
  const miss = [];
  for (let i = 0; i < assets.length; i++) {
    const [url, name] = assets[i];
    const err = await p.probeUrl(url).catch((e) => String(e || '网络错误'));
    if (err) miss.push(`${name}(${err})`);
  }
  items.push({
    id: 'assets',
    label: '本地模型与推理运行时',
    status: miss.length ? 'fail' : 'ok',
    detail: miss.length ? `缺失：${miss.join('、')}` : '本地推理资源完整',
  });

  const storeErr = p.testStorage();
  items.push({
    id: 'storage',
    label: '本地配置存储',
    status: storeErr ? 'warn' : 'ok',
    detail: storeErr ? `${storeErr}，参数修改仅本次会话生效` : '正常可用',
  });

  items.push(
    mkItem(
      'camera',
      '摄像头访问',
      p.hasGetUserMedia,
      '浏览器支持调用摄像头（开始检测时请求授权）',
      '当前环境不支持调用摄像头，可使用演示模式'
    ),
    mkItem('audio', '声音与语音提醒', p.hasAudioContext, '支持蜂鸣与语音提醒', '不支持 Web Audio，报警仅显示画面提示'),
    mkItem(
      'webgl2',
      'GPU 加速（WebGL2）',
      p.hasWebGL2,
      '支持 WebGL2，默认启用 GPU 加速',
      '不支持 WebGL2，将自动切换为 CPU 模式'
    ),
    mkItem(
      'isolation',
      '多线程加速',
      p.isCrossOriginIsolated,
      '支持多线程 WASM 加速',
      '当前环境未启用跨源隔离，以单线程模式运行'
    )
  );

  let summary = 'pass';
  if (items.some((x) => x.status === 'fail')) summary = 'fail';
  else if (items.some((x) => x.status === 'warn')) summary = 'degraded';
  return { items, summary };
}

function mkItem(id, label, ok, okMsg, warnMsg) {
  return { id, label, status: ok ? 'ok' : 'warn', detail: ok ? okMsg : warnMsg };
}

function defaultEnv() {
  const nav = typeof navigator !== 'undefined' ? navigator : undefined;
  let webgl2 = false;
  try {
    webgl2 = !!document.createElement('canvas').getContext('webgl2');
  } catch {
    // 没 DOM 或 WebGL 被禁用时保持 false
  }
  return {
    probeUrl: (url) => fetch(url, { method: 'HEAD' }).then((r) => (r.ok ? null : `HTTP ${r.status}`)),
    testStorage: () => {
      try {
        if (typeof localStorage === 'undefined') return 'localStorage 不存在';
        const k = '__pf_probe__';
        localStorage.setItem(k, '1');
        localStorage.removeItem(k);
        return null;
      } catch {
        return '存储被浏览器策略禁用';
      }
    },
    hasGetUserMedia: !!(nav && nav.mediaDevices && nav.mediaDevices.getUserMedia),
    hasAudioContext:
      typeof window !== 'undefined' && !!(window.AudioContext || /** @type {any} */ (window).webkitAudioContext),
    hasWebGL2: webgl2,
    isCrossOriginIsolated: typeof crossOriginIsolated !== 'undefined' ? crossOriginIsolated : false,
  };
}
