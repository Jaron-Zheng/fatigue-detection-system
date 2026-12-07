'use strict';

// 别删，sw 脚本按下面标记定位

/* PRECACHE:BEGIN — 由 tools/gen-sw-precache.mjs 生成，勿手改 */
const CACHE_FINGERPRINT = 'b4197b0bb19a';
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
    // 写不进去就算了，不影响正常返回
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
      const st = await getCacheStats();
      if (ev.source && typeof ev.source.postMessage === 'function') {
        ev.source.postMessage({
          type: 'SW_STATUS',
          version: cacheName,
          precached: PRECACHE_URLS.length,
          cachedCount: st.cachedCount,
          vendorReady: st.vendorReady,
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

  // vendor 下除 inventory.json 外都是固定版本，直接缓存优先
  if (isVendorFile(u.pathname)) {
    ev.respondWith(cacheFirst(ev, req));
  } else {
    ev.respondWith(networkFirst(ev, req));
  }
});

async function doPrecache() {
  const box = await caches.open(cacheName);
  const errs = [];

  await Promise.all(
    PRECACHE_URLS.map(async (u) => {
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
    const nav = req.mode === 'navigate';
    const hit = await box.match(req, { ignoreSearch: nav });
    if (hit) return hit;

    if (nav) {
      const rootRes = (await box.match('./', { ignoreSearch: true })) || (await box.match('./index.html', { ignoreSearch: true }));
      if (rootRes) return rootRes;
    }
    return new Response('离线且无缓存', { status: 503, statusText: 'Offline' });
  }
}

async function getCacheStats() {
  let ok = false;
  let cnt = 0;

  try {
    const box = await caches.open(cacheName);
    const keys = await box.keys();
    cnt = keys.length;

    let hasTask = false;
    let hasWasm = false;
    for (const req of keys) {
      const p = new URL(req.url).pathname;
      if (!hasTask && /\/vendor\/models\/.+\.task$/.test(p)) hasTask = true;
      if (!hasWasm && /\/vendor\/tasks-vision\/wasm\/.+\.wasm$/.test(p)) hasWasm = true;
      if (hasTask && hasWasm) break;
    }
    ok = hasTask && hasWasm;
  } catch {
    // 读不到缓存按未就绪算
  }

  return { cachedCount: cnt, vendorReady: ok };
}
