// 启动前环境自检，支持传入 env 替身方便离线测试
export const STATUS_LABEL = { ok: '正常', warn: '降级', fail: '异常' };

export function preflightSummaryLabel(summary) {
  const labels = { pass: '环境正常', degraded: '可运行（部分降级）', fail: '缺少必要运行环境' };
  return labels[summary] || summary;
}

/**
 * 依次探测本地推理资源、存储、摄像头、音频、WebGL2 和跨源隔离
 * @param {any} [env]
 */
export async function runPreflight(env = {}) {
  const ctx = { ...defaultEnv(), ...env };
  const rows = [];

  const files = [
    ['vendor/tasks-vision/vision_bundle.mjs', '视觉任务库'],
    ['vendor/tasks-vision/wasm/vision_wasm_internal.wasm', 'WASM 运行时'],
    ['vendor/models/face_landmarker.task', '人脸关键点模型'],
  ];
  const failed = [];
  for (const [href, title] of files) {
    const why = await ctx.probeUrl(href).catch((e) => String(e || '网络错误'));
    if (why) failed.push(`${title}(${why})`);
  }
  rows.push({
    id: 'assets',
    label: '本地模型与推理运行时',
    status: failed.length ? 'fail' : 'ok',
    detail: failed.length ? `缺失：${failed.join('、')}` : '本地推理资源完整',
  });

  const storageErr = ctx.testStorage();
  rows.push({
    id: 'storage',
    label: '本地配置存储',
    status: storageErr ? 'warn' : 'ok',
    detail: storageErr ? `${storageErr}，参数修改仅本次会话生效` : '正常可用',
  });

  rows.push(
    mkItem(
      'camera',
      '摄像头访问',
      ctx.hasGetUserMedia,
      '浏览器支持调用摄像头（开始检测时请求授权）',
      '当前环境不支持调用摄像头，可使用演示模式'
    ),
    mkItem(
      'audio',
      '声音与语音提醒',
      ctx.hasAudioContext,
      '支持蜂鸣与语音提醒',
      '不支持 Web Audio，报警仅显示画面提示'
    ),
    mkItem(
      'webgl2',
      'GPU 加速（WebGL2）',
      ctx.hasWebGL2,
      '支持 WebGL2，默认启用 GPU 加速',
      '不支持 WebGL2，将自动切换为 CPU 模式'
    ),
    mkItem(
      'isolation',
      '多线程加速',
      ctx.isCrossOriginIsolated,
      '支持多线程 WASM 加速',
      '当前环境未启用跨源隔离，以单线程模式运行'
    )
  );

  const hasFail = rows.some((r) => r.status === 'fail');
  const hasWarn = rows.some((r) => r.status === 'warn');
  const summary = hasFail ? 'fail' : hasWarn ? 'degraded' : 'pass';
  return { items: rows, summary };
}

function mkItem(id, label, ok, okMsg, warnMsg) {
  const status = ok ? 'ok' : 'warn';
  const detail = ok ? okMsg : warnMsg;
  return { id, label, status, detail };
}

function defaultEnv() {
  const nav = typeof navigator !== 'undefined' ? navigator : undefined;
  let hasGl2 = false;
  try {
    hasGl2 = !!document.createElement('canvas').getContext('webgl2');
  } catch {
    // 无 DOM 或 WebGL 禁用的话直接当不支持
  }
  const hasAudio =
    typeof window !== 'undefined' && !!(window.AudioContext || /** @type {any} */ (window).webkitAudioContext);
  return {
    probeUrl: (url) => fetch(url, { method: 'HEAD' }).then((res) => (res.ok ? null : `HTTP ${res.status}`)),
    testStorage: () => {
      try {
        if (typeof localStorage === 'undefined') return 'localStorage 不存在';
        const probeKey = '__pf_probe__';
        localStorage.setItem(probeKey, '1');
        localStorage.removeItem(probeKey);
        return null;
      } catch {
        return '存储被浏览器策略禁用';
      }
    },
    hasGetUserMedia: !!(nav && nav.mediaDevices && nav.mediaDevices.getUserMedia),
    hasAudioContext: hasAudio,
    hasWebGL2: hasGl2,
    isCrossOriginIsolated: typeof crossOriginIsolated !== 'undefined' ? crossOriginIsolated : false,
  };
}
