#!/usr/bin/env node
'use strict';

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const webDir = path.resolve(__dirname, '..', 'web');
const datasetDir = getDatasetDir();

const secHeaders = {
  'Content-Security-Policy': [
    "default-src 'self'",
    "base-uri 'none'",
    "object-src 'none'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "connect-src 'self' blob:",
    "worker-src 'self' blob:",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; '),
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Permissions-Policy': 'camera=(self), microphone=(), geolocation=(), payment=(), usb=()',
  'Referrer-Policy': 'no-referrer',
};

const mimeTypes = Object.assign(Object.create(null), {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.task': 'application/octet-stream',
  '.tflite': 'application/octet-stream',
  '.binarypb': 'application/octet-stream',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
});

const datasetExts = new Set(['.jpg', '.jpeg', '.png', '.json']);

const sendRes = (res, code, extra, body) => {
  res.writeHead(code, {
    'Cache-Control': 'no-store, must-revalidate',
    'X-Content-Type-Options': 'nosniff',
    ...secHeaders,
    ...extra,
  });
  res.end(body || undefined);
};

const srv = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendRes(res, 405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD' }, '405 Method Not Allowed');
    return;
  }

  let pathname;
  try {
    pathname = new URL(req.url, 'http://127.0.0.1').pathname;
  } catch {
    sendRes(res, 400, { 'Content-Type': 'text/plain; charset=utf-8' }, '400 Bad Request');
    return;
  }

  if (datasetDir && (pathname === '/dataset' || pathname.startsWith('/dataset/'))) {
    serveDataset(pathname, req, res);
    return;
  }

  const fp = resolveWebFile(pathname === '/' ? '/index.html' : pathname);
  if (!fp) {
    sendRes(res, 403, { 'Content-Type': 'text/plain; charset=utf-8' }, '403 Forbidden');
    return;
  }

  fs.stat(fp, (err, st) => {
    if (!err && st.isFile()) {
      sendFile(req, res, fp, st);
    } else if (!err && st.isDirectory()) {
      const idxHtml = path.join(fp, 'index.html');
      if (fs.existsSync(idxHtml)) {
        sendFile(req, res, idxHtml, fs.statSync(idxHtml));
      } else {
        sendRes(res, 404, { 'Content-Type': 'text/html; charset=utf-8' }, render404(pathname));
      }
    } else {
      sendRes(res, 404, { 'Content-Type': 'text/html; charset=utf-8' }, render404(pathname));
    }
  });
});

process.on('SIGINT', () => {
  console.log('\n  服务已停止。');
  process.exit(0);
});

startListen(readPort());

// 端口被占顺延试 20 次
function startListen(port, cnt = 0) {
  const onErr = (err) => {
    srv.removeListener('listening', onUp);
    if (err.code === 'EADDRINUSE' && cnt < 20) {
      console.log(`  端口 ${port} 被占用，尝试 ${port + 1} ...`);
      startListen(port + 1, cnt + 1);
      return;
    }
    console.error('服务器启动失败：', err.message);
    process.exit(1);
  };

  const onUp = () => {
    srv.removeListener('error', onErr);
    const url = `http://127.0.0.1:${port}/`;
    const miss = checkVendor();

    console.log('');
    console.log('  ┌──────────────────────────────────────────────────────┐');
    console.log('  │   驾驶员疲劳检测系统 · 本地服务已启动                │');
    console.log('  └──────────────────────────────────────────────────────┘');
    console.log('');
    console.log(`   访问地址 : ${url}`);
    console.log(`   静态根目录: ${webDir}`);
    console.log(`   Node     : ${process.version}  平台: ${os.platform()} ${os.arch()}`);
    if (miss.length > 0) {
      console.log('');
      console.log('   [提示] 以下本地推理资源缺失，请先运行: node tools\\fetch-vendor.js');
      for (const f of miss) {
        console.log('          - ' + f);
      }
    } else {
      console.log('   推理资源 : 已本地化，可离线运行 ✓');
    }
    console.log('');
    console.log('   按 Ctrl+C 停止服务');
    console.log('');

    if (!process.argv.includes('--no-open') && process.env.NO_OPEN !== '1') {
      openUrl(url);
    }
  };

  srv.once('error', onErr);
  srv.once('listening', onUp);
  srv.listen(port, '127.0.0.1');
}

function sendFile(req, res, fp, st) {
  // vendor 里是大模型和 wasm，缓存一天，业务源码不缓存方便刷新
  const isVendor = fp.includes(`${path.sep}vendor${path.sep}`);
  const hdrs = {
    'Content-Type': getMime(fp),
    'Accept-Ranges': 'bytes',
    'Last-Modified': st.mtime.toUTCString(),
    'Cache-Control': isVendor ? 'public, max-age=86400' : 'no-store, must-revalidate',
    'X-Content-Type-Options': 'nosniff',
    ...secHeaders,
  };

  if (req.headers.range) {
    const r = parseRange(req.headers.range, st.size);
    if (r) {
      if (r.bad) {
        sendRes(res, 416, { 'Content-Range': `bytes */${st.size}` }, '');
        return;
      }
      res.writeHead(206, {
        ...hdrs,
        'Content-Range': `bytes ${r.s}-${r.e}/${st.size}`,
        'Content-Length': r.e - r.s + 1,
      });
      if (req.method === 'HEAD') {
        res.end();
      } else {
        fs.createReadStream(fp, { start: r.s, end: r.e }).pipe(res);
      }
      return;
    }
  }

  res.writeHead(200, { ...hdrs, 'Content-Length': st.size });
  if (req.method === 'HEAD') {
    res.end();
  } else {
    fs.createReadStream(fp).pipe(res);
  }
}

// 评测脚本通过 --dataset-dir 挂上来的只读目录
function serveDataset(pathname, req, res) {
  const deny = (code, txt) => sendRes(res, code, { 'Content-Type': 'text/plain; charset=utf-8' }, txt);
  const sub = pathname.slice('/dataset/'.length);
  if (!sub || sub.includes('\0') || sub.includes('\\') || sub.includes('..')) {
    deny(403, '403 Forbidden');
    return;
  }

  const fp = path.resolve(datasetDir, '.' + path.posix.normalize('/' + sub));
  if (fp !== datasetDir && !fp.startsWith(datasetDir + path.sep)) {
    deny(403, '403 Forbidden');
    return;
  }
  if (!datasetExts.has(path.extname(fp).toLowerCase())) {
    deny(403, '403 Forbidden');
    return;
  }

  fs.stat(fp, (err, st) => {
    if (err || !st.isFile()) {
      deny(404, '404 Not Found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': getMime(fp),
      'Content-Length': st.size,
      'Cache-Control': 'no-store, must-revalidate',
      'X-Content-Type-Options': 'nosniff',
      ...secHeaders,
    });
    if (req.method === 'HEAD') {
      res.end();
    } else {
      fs.createReadStream(fp).pipe(res);
    }
  });
}

// 这里防目录穿越，不能乱改
function resolveWebFile(raw) {
  let decoded;
  try {
    decoded = decodeURIComponent(raw.split('?')[0].split('#')[0]);
  } catch {
    return null;
  }
  if (!decoded.startsWith('/') || decoded.includes('\0') || decoded.includes('\\')) {
    return null;
  }
  if (decoded.endsWith('/')) decoded += 'index.html';
  const norm = path.posix.normalize(decoded);
  const full = path.resolve(webDir, '.' + norm);
  if (full !== webDir && !full.startsWith(webDir + path.sep)) {
    return null;
  }
  return full;
}

function parseRange(hdr, total) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(hdr.trim());
  if (!m) return null;

  let s = m[1] === '' ? null : parseInt(m[1], 10);
  let e = m[2] === '' ? null : parseInt(m[2], 10);

  if (s === null && e !== null) {
    s = Math.max(0, total - e);
    e = total - 1;
  } else {
    if (s === null) s = 0;
    if (e === null || e >= total) e = total - 1;
  }

  if (s > e || s >= total) return { bad: true };
  return { bad: false, s, e };
}

function getMime(fp) {
  return mimeTypes[path.extname(fp).toLowerCase()] || 'application/octet-stream';
}

function escHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function render404(reqPath) {
  const safe = escHtml(reqPath);
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<title>404</title><style>
body{font:400 17px/1.5 "SF Pro SC","PingFang SC",-apple-system,sans-serif;background:#f5f5f7;color:#1d1d1f;
display:grid;place-items:center;height:100vh;margin:0}
.box{text-align:center}h1{font-size:48px;font-weight:600;margin:0 0 8px}
code{background:#e8e8ed;padding:2px 8px;border-radius:6px}
a{color:#0066cc;text-decoration:none}</style>
<div class="box"><h1>404</h1><p>找不到 <code>${safe}</code></p>
<p><a href="/">返回首页</a></p></div></html>`;
}

function readPort() {
  const idx = process.argv.indexOf('--port');
  const raw = idx >= 0 ? process.argv[idx + 1] : process.env.PORT || '5180';
  const p = Number(raw);
  if (!Number.isInteger(p) || p < 1 || p > 65535) {
    console.error('服务器启动失败：端口必须是 1 到 65535 的整数。可使用 --port 5180 指定端口。');
    process.exit(1);
  }
  return p;
}

function getDatasetDir() {
  const idx = process.argv.indexOf('--dataset-dir');
  if (idx === -1 || idx + 1 >= process.argv.length) return null;
  const dir = path.resolve(process.argv[idx + 1]);
  if (!fs.existsSync(dir)) return null;
  return fs.statSync(dir).isDirectory() ? dir : null;
}

function checkVendor() {
  const need = [
    'vendor/tasks-vision/vision_bundle.mjs',
    'vendor/tasks-vision/wasm/vision_wasm_internal.wasm',
    'vendor/models/face_landmarker.task',
  ];
  const miss = [];
  for (const rel of need) {
    const full = path.join(webDir, rel);
    if (!fs.existsSync(full) || fs.statSync(full).size === 0) {
      miss.push(rel);
    }
  }
  return miss;
}

function openUrl(url) {
  try {
    const opts = { detached: true, stdio: 'ignore' };
    let cmd;
    let args;
    if (process.platform === 'win32') {
      cmd = 'cmd';
      args = ['/c', 'start', '""', url];
      opts.windowsHide = true;
    } else if (process.platform === 'darwin') {
      cmd = 'open';
      args = [url];
    } else {
      cmd = 'xdg-open';
      args = [url];
    }
    spawn(cmd, args, opts).unref();
  } catch {
    // 浏览器拉不起来就算了，用户自己复制地址打开一样用
  }
}
