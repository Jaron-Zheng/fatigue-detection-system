/**
 * sw.js — Service Worker（可选 PWA 离线支持）
 *
 * 策略说明：
 *   · 默认不注册，避免干扰本地开发热刷新；访问 ?pwa=1 启用，?pwa=0 注销并清空缓存；
 *   · install 阶段预缓存首页与全部同源静态资源（PRECACHE_URLS 由 tools/gen-sw-precache.mjs 生成），
 *     使用 cache:'reload' 绕过 HTTP 缓存确保拉取最新文件；
 *   · 页面与源码采用 network-first + 缓存兜底；vendor 模型/WASM 采用 cache-first，
 *     vendor/inventory.json 走 network-first 以确保模型哈希校验始终最新；
 *   · 缓存名附带内容指纹 CACHE_FINGERPRINT，任意源码更新后在 activate 阶段自动淘汰旧缓存。
 */
'use strict';

/* PRECACHE:BEGIN — 由 tools/gen-sw-precache.mjs 生成，勿手改 */
const CACHE_FINGERPRINT = 'cf4120676cfe';
const PRECACHE_URLS = [
  './',
  './css/base.css',
  './css/components.css',
  './css/layout.css',
  './css/motion.css',
  './css/tokens.css',
  './favicon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './index.html',
  './js/app.js',
  './js/compat.js',
  './js/config.js',
  './js/core/alarm.js',
  './js/core/analysis.js',
  './js/core/calibration.js',
  './js/core/csv-schema.js',
  './js/core/evaluation.js',
  './js/core/evaluator.js',
  './js/core/face-engine.js',
  './js/core/features.js',
  './js/core/fusion.js',
  './js/core/history.js',
  './js/core/indicators.js',
  './js/core/landmarks.js',
  './js/core/preflight.js',
  './js/core/quality.js',
  './js/core/recorder.js',
  './js/core/render-loop.js',
  './js/core/session-state-machine.js',
  './js/core/sim-driver.js',
  './js/core/video-source.js',
  './js/test-hooks.js',
  './js/ui/alarm-visuals.js',
  './js/ui/analysis-ui.js',
  './js/ui/app-chrome.js',
  './js/ui/chart.js',
  './js/ui/dashboard.js',
  './js/ui/evaluation-ui.js',
  './js/ui/export-report.js',
  './js/ui/frame-presenter.js',
  './js/ui/motion.js',
  './js/ui/overlay.js',
  './js/ui/report.js',
  './js/ui/session-actions.js',
  './js/ui/session-stage.js',
  './js/ui/settings-wiring.js',
  './js/ui/settings.js',
  './js/ui/timeline.js',
  './js/ui/toast.js',
  './js/ui/video-controls.js',
  './js/ui/view-router.js',
  './js/ui/workbench-charts.js',
  './js/util/dom.js',
  './js/util/math.js',
  './js/util/ring-buffer.js',
  './manifest.json',
];
/* PRECACHE:END */

// install 预缓存 + 内容指纹版本控制（修改前缀可强制清空全量缓存）
const CACHE_VERSION = `fatigue-v6-${CACHE_FINGERPRINT}`;
const CACHE_NAME = CACHE_VERSION;

/**
 * 容错写入缓存：在配额受限、隐私模式或响应体不可缓存时忽略写入失败，不影响主响应返回。
 */
async function safePut(cache, req, res) {
  try {
    await cache.put(req, res);
  } catch {
    /* 配额受限或不可缓存时静默忽略 */
  }
}

/**
 * 预缓存全部核心资源；任一核心文件拉取失败时中止 install，避免残留半成品缓存。
 */
async function precache() {
  const cache = await caches.open(CACHE_NAME);
  const failed = [];
  await Promise.all(
    PRECACHE_URLS.map(async (url) => {
      try {
        const res = await fetch(new Request(url, { cache: 'reload', credentials: 'same-origin' }));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        await cache.put(url, res);
      } catch (err) {
        failed.push(`${url}（${(err && err.message) || err}）`);
      }
    })
  );
  if (failed.length) {
    throw new Error(`预缓存失败 ${failed.length}/${PRECACHE_URLS.length}：${failed.slice(0, 5).join('，')}`);
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      await precache();
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)));
      await self.clients.claim();
      const clients = await self.clients.matchAll({ includeUncontrolled: true, type: 'window' });
      for (const c of clients) c.postMessage({ type: 'SW_READY', version: CACHE_VERSION, precached: PRECACHE_URLS.length });
    })()
  );
});

/** 响应页面状态查询：当前缓存版本、预缓存条目数、推理资源是否已入缓存 */
self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type !== 'GET_STATUS') return;
  event.waitUntil(
    (async () => {
      let vendorReady = false;
      let cachedCount = 0;
      try {
        const cache = await caches.open(CACHE_NAME);
        const keys = await cache.keys();
        cachedCount = keys.length;
        const hasModel = keys.some((r) => /\/vendor\/models\/.+\.task$/.test(new URL(r.url).pathname));
        const hasWasm = keys.some((r) => /\/vendor\/tasks-vision\/wasm\/.+\.wasm$/.test(new URL(r.url).pathname));
        vendorReady = hasModel && hasWasm;
      } catch {
        /* caches 不可用时按未就绪汇报 */
      }
      const reply = {
        type: 'SW_STATUS',
        version: CACHE_VERSION,
        precached: PRECACHE_URLS.length,
        cachedCount,
        vendorReady,
      };
      if (event.source && typeof event.source.postMessage === 'function') event.source.postMessage(reply);
    })()
  );
});

/** 判断是否为 vendor 目录下锁定版本的不变资源（inventory.json 例外） */
function isImmutableVendor(pathname) {
  if (!pathname.includes('/vendor/')) return false;
  return !pathname.endsWith('/vendor/inventory.json');
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;

  if (isImmutableVendor(url.pathname)) {
    // 锁定版本的不变资源：缓存优先
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) event.waitUntil(safePut(cache, req, res.clone()));
        return res;
      })()
    );
    return;
  }

  // 其余同源资源（页面/源码/inventory.json）：网络优先，离线回退缓存
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      try {
        const res = await fetch(req);
        if (res.ok) event.waitUntil(safePut(cache, req, res.clone()));
        return res;
      } catch {
        const hit = await cache.match(req, { ignoreSearch: req.mode === 'navigate' });
        if (hit) return hit;
        if (req.mode === 'navigate') {
          const home =
            (await cache.match('./', { ignoreSearch: true })) || (await cache.match('./index.html', { ignoreSearch: true }));
          if (home) return home;
        }
        return new Response('离线且无缓存', { status: 503, statusText: 'Offline' });
      }
    })()
  );
});
