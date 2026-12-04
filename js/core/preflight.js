/**
 * preflight.js — 启动自检
 *
 * 在应用启动后立即做一轮环境检查，把"用到时才报错"变成"启动时就告诉你"。
 * 分级口径：ok（能力具备）/ warn（缺失后系统仍可工作有降级路径）/ fail（核心功能无法启动）
 * 依赖全部通过 env 注入，Node 回归测试传 mock 即可跑完整逻辑。
 */

export const STATUS_LABEL = { ok: '正常', warn: '降级', fail: '异常' };

/** 浏览器默认环境（Node 下部分字段为 undefined，对应检查按 warn 处理） */
function defaultEnv() {
  const nav = typeof navigator !== 'undefined' ? navigator : undefined;
  return {
    probeUrl: (url) =>
      fetch(url, { method: 'HEAD' }).then((r) => (r.ok ? null : `HTTP ${r.status}`)),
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
      typeof window !== 'undefined' &&
      !!(window.AudioContext || window.webkitAudioContext),
    hasWebGL2: (() => {
      try {
        const c = document.createElement('canvas');
        return !!c.getContext('webgl2');
      } catch {
        return false;
      }
    })(),
    isCrossOriginIsolated: typeof crossOriginIsolated !== 'undefined' ? crossOriginIsolated : false,
  };
}

/**
 * 运行启动自检。
 * @param env 覆盖默认环境的探针（测试注入用）
 * @returns {items, summary}
 */
export async function runPreflight(env = {}) {
  const e = { ...defaultEnv(), ...env };
  const items = [];

  // 1. 本地推理资源（关键项）
  const ASSETS = [
    ['vendor/tasks-vision/vision_bundle.mjs', '视觉任务库'],
    ['vendor/tasks-vision/wasm/vision_wasm_internal.wasm', 'WASM 运行时'],
    ['vendor/models/face_landmarker.task', '人脸关键点模型'],
  ];
  const missing = [];
  for (const [url, label] of ASSETS) {
    const err = await e.probeUrl(url).catch((ex) => String(ex || '网络错误'));
    if (err) missing.push(`${label}(${err})`);
  }
  items.push({
    id: 'assets',
    label: '本地模型与推理运行时',
    status: missing.length ? 'fail' : 'ok',
    detail: missing.length ? `缺失：${missing.join('、')}` : '本地推理资源完整',
  });

  // 2. 配置持久化（降级项）
  const storageErr = e.testStorage();
  items.push({
    id: 'storage',
    label: '本地配置存储',
    status: storageErr ? 'warn' : 'ok',
    detail: storageErr ? `${storageErr}，参数修改仅本次会话生效` : '正常可用',
  });

  // 3. 摄像头能力（降级项）
  items.push({
    id: 'camera',
    label: '摄像头访问',
    status: e.hasGetUserMedia ? 'ok' : 'warn',
    detail: e.hasGetUserMedia ? '浏览器支持调用摄像头（开始检测时请求授权）' : '当前环境不支持调用摄像头，可使用演示模式',
  });

  // 4. 声音报警（降级项）
  items.push({
    id: 'audio',
    label: '声音与语音提醒',
    status: e.hasAudioContext ? 'ok' : 'warn',
    detail: e.hasAudioContext ? '支持蜂鸣与语音提醒' : '不支持 Web Audio，报警仅显示画面提示',
  });

  // 5. GPU 推理（降级项）
  items.push({
    id: 'webgl2',
    label: 'GPU 加速（WebGL2）',
    status: e.hasWebGL2 ? 'ok' : 'warn',
    detail: e.hasWebGL2 ? '支持 WebGL2，默认启用 GPU 加速' : '不支持 WebGL2，将自动切换为 CPU 模式',
  });

  // 6. 跨源隔离（降级项）
  items.push({
    id: 'isolation',
    label: '多线程加速',
    status: e.isCrossOriginIsolated ? 'ok' : 'warn',
    detail: e.isCrossOriginIsolated ? '支持多线程 WASM 加速' : '当前环境未启用跨源隔离，以单线程模式运行',
  });

  const summary = items.some((i) => i.status === 'fail')
    ? 'fail'
    : items.some((i) => i.status === 'warn')
      ? 'degraded'
      : 'pass';
  return { items, summary };
}

/** 汇总级别的中文结论 */
export function preflightSummaryLabel(summary) {
  return { pass: '环境正常', degraded: '可运行（部分降级）', fail: '缺少必要运行环境' }[summary] || summary;
}
