#!/usr/bin/env node
// 本地静态文件服务器：仅监听 127.0.0.1，附带安全响应头、路径穿越拦截与 Range 支持
'use strict';

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const webDir = path.resolve(__dirname, '..', 'web');
const datasetDir = getDatasetDir();

// COOP + COEP 打开跨源隔离，MediaPipe WASM 才能启用多线程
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

// 用无原型字典，防止请求类似 .constructor / .toString 后缀命中原型属性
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

// --dataset-dir 只放行图片与标注 JSON，不暴露目录里的脚本或杂项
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

  const target = pathname === '/' ? '/index.html' : pathname;
  const filePath = resolveWebFile(target);
  if (!filePath) {
    sendRes(res, 403, { 'Content-Type': 'text/plain; charset=utf-8' }, '403 Forbidden');
    return;
  }

  fs.stat(filePath, (err, stat) => {
    if (err) {
      sendRes(res, 404, { 'Content-Type': 'text/html; charset=utf-8' }, render404(pathname));
      return;
    }
    if (stat.isFile()) {
      sendFile(req, res, filePath, stat);
      return;
    }
    if (stat.isDirectory()) {
      const indexPath = path.join(filePath, 'index.html');
      fs.stat(indexPath, (idxErr, idxStat) => {
        if (!idxErr && idxStat.isFile()) {
          sendFile(req, res, indexPath, idxStat);
          return;
        }
        sendRes(res, 404, { 'Content-Type': 'text/html; charset=utf-8' }, render404(pathname));
      });
      return;
    }
    sendRes(res, 404, { 'Content-Type': 'text/html; charset=utf-8' }, render404(pathname));
  });
});

process.on('SIGINT', () => {
  console.log('\n  服务已停止。');
  process.exit(0);
});

startListen(readPort());

// 端口撞车就往后顺延，最多试 20 个
function startListen(port, tries = 0) {
  const onErr = (err) => {
    srv.removeListener('listening', onUp);
    if (err.code === 'EADDRINUSE' && tries < 20) {
      console.log(`端口 ${port} 已被占用，改试 ${port + 1}...`);
      startListen(port + 1, tries + 1);
      return;
    }
    console.error('服务器启动失败:', err.message);
    process.exit(1);
  };

  const onUp = () => {
    srv.removeListener('error', onErr);
    const url = `http://127.0.0.1:${port}/`;
    const miss = checkVendor();

    console.log('');
    console.log('[server] 面部多特征融合驾驶员疲劳检测系统本地服务已启动');
    console.log(`URL: ${url}`);
    console.log(`Root: ${webDir}`);
    console.log(`Node: ${process.version} (${os.platform()} ${os.arch()})`);
    if (miss.length > 0) {
      console.log('[WARN] 以下本地推理资源缺失，先执行: node tools\\fetch-vendor.js');
      for (let i = 0; i < miss.length; i++) {
        console.log('  - ' + miss[i]);
      }
    } else {
      console.log('本地推理资源: 就绪（支持离线运行）');
    }
    console.log('按 Ctrl+C 停止服务');
    console.log('');

    const skipOpen = process.argv.includes('--no-open') || process.env.NO_OPEN === '1';
    if (!skipOpen) {
      openUrl(url);
    }
  };

  // 仅绑定本地回环地址，不对外网或局域网暴露端口
  srv.once('error', onErr);
  srv.once('listening', onUp);
  srv.listen(port, '127.0.0.1');
}

function sendFile(req, res, filePath, stat) {
  // vendor 放的是模型和 wasm，体积大，给一天缓存；页面脚本不缓存省得调试刷不出来
  const isVendor = filePath.includes(`${path.sep}vendor${path.sep}`);
  const headers = {
    'Content-Type': getMime(filePath),
    'Accept-Ranges': 'bytes',
    'Last-Modified': stat.mtime.toUTCString(),
    'Cache-Control': isVendor ? 'public, max-age=86400' : 'no-store, must-revalidate',
    'X-Content-Type-Options': 'nosniff',
    ...secHeaders,
  };

  if (req.headers.range) {
    const range = parseRange(req.headers.range, stat.size);
    if (range) {
      if (range.bad) {
        sendRes(res, 416, { 'Content-Range': `bytes */${stat.size}` }, '');
        return;
      }
      res.writeHead(206, {
        ...headers,
        'Content-Range': `bytes ${range.start}-${range.end}/${stat.size}`,
        'Content-Length': range.end - range.start + 1,
      });
      if (req.method === 'HEAD') res.end();
      else pipeFile(res, fs.createReadStream(filePath, { start: range.start, end: range.end }));
      return;
    }
  }

  res.writeHead(200, { ...headers, 'Content-Length': stat.size });
  if (req.method === 'HEAD') res.end();
  else pipeFile(res, fs.createReadStream(filePath));
}

function pipeFile(res, stream) {
  stream.on('error', () => {
    if (!res.headersSent) {
      sendRes(res, 500, { 'Content-Type': 'text/plain; charset=utf-8' }, '500 Internal Server Error');
    } else {
      res.destroy();
    }
  });
  // 客户端中途断开时主动销毁文件流，免得泄漏句柄
  res.on('close', () => {
    if (!res.writableEnded) stream.destroy();
  });
  stream.pipe(res);
}

// 给评测脚本挂 --dataset-dir 用的，只读
function serveDataset(pathname, req, res) {
  const reject = (code, txt) => sendRes(res, code, { 'Content-Type': 'text/plain; charset=utf-8' }, txt);
  let rel;
  try {
    rel = decodeURIComponent(pathname.slice('/dataset/'.length));
  } catch {
    reject(400, '400 Bad Request');
    return;
  }
  if (!rel || rel.includes('\0') || rel.includes('\\') || rel.includes('..')) {
    reject(403, '403 Forbidden');
    return;
  }

  const filePath = path.resolve(datasetDir, '.' + path.posix.normalize('/' + rel));
  if (filePath !== datasetDir && !filePath.startsWith(datasetDir + path.sep)) {
    reject(403, '403 Forbidden');
    return;
  }
  if (!datasetExts.has(path.extname(filePath).toLowerCase())) {
    reject(403, '403 Forbidden');
    return;
  }

  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      reject(404, '404 Not Found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': getMime(filePath),
      'Content-Length': stat.size,
      'Cache-Control': 'no-store, must-revalidate',
      'X-Content-Type-Options': 'nosniff',
      ...secHeaders,
    });
    if (req.method === 'HEAD') res.end();
    else pipeFile(res, fs.createReadStream(filePath));
  });
}

// 防路径穿越，改动前先跑 integration-test
function resolveWebFile(raw) {
  let decoded;
  try {
    const clean = raw.split('?')[0].split('#')[0];
    decoded = decodeURIComponent(clean);
  } catch {
    return null;
  }
  if (!decoded.startsWith('/') || decoded.includes('\0') || decoded.includes('\\')) {
    return null;
  }
  if (decoded.endsWith('/')) decoded += 'index.html';
  // 拼 path.sep 再比前缀，防止 /web2/... 这类兄弟目录绕过检查
  const norm = path.posix.normalize(decoded);
  const abs = path.resolve(webDir, '.' + norm);
  if (abs !== webDir && !abs.startsWith(webDir + path.sep)) {
    return null;
  }
  return abs;
}

// 解析单段 HTTP Range（支持 bytes=a-b、bytes=a- 与后缀 bytes=-N）
function parseRange(header, total) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;

  let start = match[1] === '' ? null : parseInt(match[1], 10);
  let end = match[2] === '' ? null : parseInt(match[2], 10);

  if (start === null && end !== null) {
    // 后缀范围：取文件末尾 end 字节
    start = Math.max(0, total - end);
    end = total - 1;
  } else {
    if (start === null) start = 0;
    if (end === null || end >= total) end = total - 1;
  }

  if (start > end || start >= total) return { bad: true };
  return { bad: false, start, end };
}

function getMime(filePath) {
  return mimeTypes[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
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

// 启动时扫一遍关键离线文件，缺了只打告警不阻断服务
function checkVendor() {
  const list = [
    'vendor/tasks-vision/vision_bundle.mjs',
    'vendor/tasks-vision/wasm/vision_wasm_internal.wasm',
    'vendor/models/face_landmarker.task',
  ];
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const abs = path.join(webDir, list[i]);
    if (!fs.existsSync(abs) || fs.statSync(abs).size === 0) {
      out.push(list[i]);
    }
  }
  return out;
}

function openUrl(url) {
  // unref 避免子进程句柄拖住 Node 退出
  try {
    const opt = { detached: true, stdio: 'ignore' };
    let cmd = 'xdg-open';
    let args = [url];
    if (process.platform === 'win32') {
      cmd = 'cmd';
      args = ['/c', 'start', '""', url];
      opt.windowsHide = true;
    } else if (process.platform === 'darwin') {
      cmd = 'open';
    }
    spawn(cmd, args, opt).unref();
  } catch {
    // 没拉起浏览器也不算致命错误，控制台地址自己贴过去照样开
  }
}
