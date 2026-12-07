#!/usr/bin/env node
// 本地服务集成测试：校验静态资源 MIME、安全响应头、路径穿越拦截、Range 分段与离线外链
import http from 'node:http';

const argv = process.argv.slice(2);
const pIdx = argv.indexOf('--port');
const port = pIdx >= 0 ? Number(argv[pIdx + 1]) : 5180;
const base = `http://127.0.0.1:${port}`;

let pass = 0;
let fail = 0;

function ok(cond, msg, detail = '') {
  if (cond) {
    pass++;
    console.log(`  [OK] ${msg}`);
  } else {
    fail++;
    console.log(`  [FAIL] ${msg}${detail ? ` [${detail}]` : ''}`);
  }
}

const get = (p, opt = {}) => fetch(`${base}${p}`, opt);

// fetch 会自己规整 /../，测路径穿越必须直接走 http.request
function rawReq(p, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method }, (res) => {
      let buf = '';
      res.on('data', (c) => {
        buf += c;
        if (buf.length > 200000) res.destroy();
      });
      res.on('end', () => resolve({ status: res.statusCode, body: buf }));
    });
    req.on('error', reject);
    req.end();
  });
}

console.log(`\n[integration-test] target: ${base}\n`);

console.log('[1] 静态资源与 MIME');
const assets = [
  ['/', 'text/html'],
  ['/css/tokens.css', 'text/css'],
  ['/js/app.js', 'text/javascript'],
  ['/favicon.svg', 'image/svg+xml'],
  ['/vendor/tasks-vision/vision_bundle.mjs', 'text/javascript'],
  ['/vendor/tasks-vision/wasm/vision_wasm_internal.wasm', 'application/wasm'],
  ['/vendor/models/face_landmarker.task', 'application/octet-stream'],
];
for (let i = 0; i < assets.length; i++) {
  const [urlPath, mime] = assets[i];
  const r = await get(urlPath);
  const ct = r.headers.get('content-type') || '';
  ok(r.status === 200, `GET ${urlPath} 返回 200`, `实际 ${r.status}`);
  ok(ct.startsWith(mime), `  MIME 以 ${mime} 开头`, `实际 ${ct}`);
}

await checkHeaders();
await checkTraversal();
await checkRange();
await checkIndex();

console.log(`\n[integration-test] ${pass} passed, ${fail} failed\n`);

// Windows 下 fetch 的 keep-alive 遇上直接 exit 容易炸 libuv 断言，改写 exitCode 让进程自然退
process.exitCode = fail > 0 ? 1 : 0;

async function checkHeaders() {
  console.log('\n[2] 安全响应头');
  const res = await get('/');
  const headers = res.headers;
  const csp = headers.get('content-security-policy') || '';

  ok(csp.includes("default-src 'self'"), 'CSP 包含 default-src self');
  ok(csp.includes('frame-ancestors'), 'CSP 限制被 iframe 嵌套');
  ok(headers.get('x-content-type-options') === 'nosniff', 'X-Content-Type-Options 为 nosniff');
  ok((headers.get('permissions-policy') || '').includes('camera='), 'Permissions-Policy 约束了 camera 权限');
  ok(headers.get('referrer-policy') === 'no-referrer', 'Referrer-Policy 为 no-referrer');
  ok(headers.get('cross-origin-opener-policy') === 'same-origin', 'COOP 为 same-origin');
}

async function checkTraversal() {
  console.log('\n[3] 路径穿越与非法请求拦截');

  const r1 = await rawReq('/../package.json');
  ok([400, 403, 404].includes(r1.status), '拦截 /../package.json', `实际 ${r1.status}`);
  ok(!r1.body.includes('"scripts"'), '  响应里没漏出 package.json 内容');

  const r2 = await rawReq('/%2e%2e/package.json');
  ok(
    [400, 403, 404].includes(r2.status) || !r2.body.includes('"scripts"'),
    '拦截 URL 编码的 .. 穿越',
    `实际 ${r2.status}`
  );

  const r3 = await rawReq('/..%2fserver%2fserver.js');
  ok(
    [400, 403, 404].includes(r3.status) || !r3.body.includes('http.createServer'),
    '拦截 %2f 编码的穿越路径',
    `实际 ${r3.status}`
  );

  const r4 = await rawReq('/server/server.js');
  ok(r4.status === 404, '不能通过 web 直接读到 server.js', `实际 ${r4.status}`);

  const r5 = await rawReq('/', 'POST');
  ok(r5.status === 405, 'POST 请求返回 405', `实际 ${r5.status}`);

  const r6 = await rawReq('/not-exist-xyz');
  ok(r6.status === 404, '不存在的路径返回 404', `实际 ${r6.status}`);
  ok(!r6.body.includes('C:\\') && !r6.body.includes('/Users/'), '404 内容不暴露本机目录路径');

  const r7 = await rawReq('/%zz-invalid');
  ok([400, 403].includes(r7.status), '非法百分号编码被拒', `实际 ${r7.status}`);

  const r8 = await rawReq('/js/app.js%00.css');
  ok([400, 403, 404].includes(r8.status), '含空字节的路径被拒', `实际 ${r8.status}`);
}

async function checkRange() {
  console.log('\n[4] Range 分段请求');
  const r = await get('/vendor/tasks-vision/wasm/vision_wasm_internal.wasm', {
    headers: { Range: 'bytes=0-1023' },
  });
  ok(r.status === 206, 'Range 请求返回 206', `实际 ${r.status}`);

  const buf = await r.arrayBuffer();
  ok(buf.byteLength === 1024, '分段字节数为 1024', `实际 ${buf.byteLength}`);

  const b = new Uint8Array(buf, 0, 4);
  ok(b[0] === 0x00 && b[1] === 0x61 && b[2] === 0x73 && b[3] === 0x6d, '前 4 字节是标准 wasm 魔数 \\0asm');
}

async function checkIndex() {
  console.log('\n[5] 首页节点与离线检查');
  const html = await (await get('/')).text();

  const ids = ['viewHome', 'viewWork', 'viewReport', 'sheet', 'alarmVeil', 'video', 'chartScore'];
  for (const id of ids) {
    ok(html.includes(`id="${id}"`), `首页包含 #${id}`);
  }

  // 去掉注释、超链接和 CSP 白名单再扫外链
  const clean = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<a\s[^>]*href\s*=\s*(?:"[^"]*"|'[^']*')/gi, '<a')
    .replace(/<meta\s[^>]*http-equiv\s*=\s*(?:"Content-Security-Policy"|'Content-Security-Policy')[^>]*>/gi, '<meta>');

  const hasExt = /https?:\/\/(?!127\.0\.0\.1|localhost)[a-z0-9.-]+\.[a-z]{2}/i.test(clean);
  ok(!hasExt, '首页不自动请求外部域名（离线可跑）');
}
