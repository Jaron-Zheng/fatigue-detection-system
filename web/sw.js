// 可选 PWA 离线缓存：仅在访问 ?pwa=1 后注册，vendor 走缓存优先，源码走网络优先
'use strict';

// 下面两行标记给 gen-sw-precache.mjs 定位用，别删

/* PRECACHE:BEGIN — 由 tools/gen-sw-precache.mjs 生成，勿手改 */
const CACHE_FINGERPRINT = 'ab7051adbf0b';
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

const cacheName = `fatigue-v6-${CACHE_FINGERPRINT}`;

const isVendorFile = (p) => p.includes('/vendor/') && !p.endsWith('/vendor/inventory.json');

const safePut = async (box, req, res) => {
  try {
    await box.put(req, res);
  } catch {
    // 缓存写失败不影响把响应还给页面
  }
};

self.addEventListener('install', (ev) => {
  ev.waitUntil(
    (async () => {
      await doPrecache();
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (ev) => {
  ev.waitUntil(
    (async () => {
      await dropOldCaches();
      await self.clients.claim();
      // 新版 SW 激活后广播给所有已开标签页，方便前端弹“离线模式已就绪”提示
      const wins = await self.clients.matchAll({ includeUncontrolled: true, type: 'window' });
      const msg = {
        type: 'SW_READY',
        version: cacheName,
        precached: PRECACHE_URLS.length,
      };
      for (const w of wins) {
        w.postMessage(msg);
      }
    })()
  );
});

self.addEventListener('message', (ev) => {
  const data = ev.data || {};
  if (data.type !== 'GET_STATUS') return;

  ev.waitUntil(
    (async () => {
      const stats = await getCacheStats();
      if (ev.source && typeof ev.source.postMessage === 'function') {
        ev.source.postMessage({
          type: 'SW_STATUS',
          version: cacheName,
          precached: PRECACHE_URLS.length,
          cachedCount: stats.cachedCount,
          vendorReady: stats.vendorReady,
        });
      }
    })()
  );
});

self.addEventListener('fetch', (ev) => {
  const req = ev.request;
  if (req.method !== 'GET') return;

  const u = new URL(req.url);
  if (u.origin !== location.origin) return;

  // vendor 里除 inventory.json 外版本固定，优先读缓存
  const handler = isVendorFile(u.pathname) ? cacheFirst(ev, req) : networkFirst(ev, req);
  ev.respondWith(handler);
});

async function doPrecache() {
  const box = await caches.open(cacheName);
  const errs = [];

  await Promise.all(
    PRECACHE_URLS.map(async (u) => {
      // cache: 'reload' 绕开浏览器 HTTP 缓存，保证预缓存写进去的是最新静态文件
      try {
        const res = await fetch(new Request(u, { cache: 'reload', credentials: 'same-origin' }));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        await box.put(u, res);
      } catch (err) {
        errs.push(`${u}（${(err && err.message) || err}）`);
      }
    })
  );

  if (errs.length > 0) {
    throw new Error(`预缓存失败 ${errs.length}/${PRECACHE_URLS.length}：${errs.slice(0, 5).join('，')}`);
  }
}

async function dropOldCaches() {
  const list = await caches.keys();
  await Promise.all(list.filter((k) => k !== cacheName).map((k) => caches.delete(k)));
}

async function cacheFirst(ev, req) {
  const box = await caches.open(cacheName);
  const hit = await box.match(req);
  if (hit) return hit;

  const res = await fetch(req);
  if (res.ok) {
    ev.waitUntil(safePut(box, req, res.clone()));
  }
  return res;
}

async function networkFirst(ev, req) {
  const box = await caches.open(cacheName);
  try {
    const res = await fetch(req);
    if (res.ok) {
      ev.waitUntil(safePut(box, req, res.clone()));
    }
    return res;
  } catch {
    // 导航请求带 ?demo=1 / ?pwa=1 等查询串时忽略 search 再匹配根页面
    const nav = req.mode === 'navigate';
    const hit = await box.match(req, { ignoreSearch: nav });
    if (hit) return hit;

    if (nav) {
      const rootRes =
        (await box.match('./', { ignoreSearch: true })) || (await box.match('./index.html', { ignoreSearch: true }));
      if (rootRes) return rootRes;
    }
    return new Response('离线且无缓存', { status: 503, statusText: 'Offline' });
  }
}

async function getCacheStats() {
  let vendorReady = false;
  let total = 0;

  try {
    const box = await caches.open(cacheName);
    const reqs = await box.keys();
    total = reqs.length;

    let gotModel = false;
    let gotWasm = false;
    for (let i = 0; i < reqs.length; i++) {
      const p = new URL(reqs[i].url).pathname;
      if (!gotModel && /\/vendor\/models\/.+\.task$/.test(p)) gotModel = true;
      if (!gotWasm && /\/vendor\/tasks-vision\/wasm\/.+\.wasm$/.test(p)) gotWasm = true;
      if (gotModel && gotWasm) break;
    }
    vendorReady = gotModel && gotWasm;
  } catch {
    // 读缓存抛错就当还没准备好
  }

  return { cachedCount: total, vendorReady };
}
