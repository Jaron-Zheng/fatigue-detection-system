#!/usr/bin/env node
// 拉取本地化的 MediaPipe 运行时与人脸关键点模型，并写出 SHA-256 清单
'use strict';

const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');

const root = path.resolve(__dirname, '..');
const vendorDir = path.join(root, 'web', 'vendor');
const mpVer = '1.0.0';
const cdn = (p) => `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${mpVer}${p}`;

const items = [
  { url: cdn('/vision_bundle.mjs'), rel: 'tasks-vision/vision_bundle.mjs', req: true },
  { url: cdn('/vision.d.ts'), rel: 'tasks-vision/vision.d.ts', req: false },
  { url: cdn('/wasm/vision_wasm_internal.js'), rel: 'tasks-vision/wasm/vision_wasm_internal.js', req: true },
  { url: cdn('/wasm/vision_wasm_internal.wasm'), rel: 'tasks-vision/wasm/vision_wasm_internal.wasm', req: true },
  {
    url: cdn('/wasm/vision_wasm_nosimd_internal.js'),
    rel: 'tasks-vision/wasm/vision_wasm_nosimd_internal.js',
    req: true,
  },
  {
    url: cdn('/wasm/vision_wasm_nosimd_internal.wasm'),
    rel: 'tasks-vision/wasm/vision_wasm_nosimd_internal.wasm',
    req: true,
  },
  {
    url: 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
    rel: 'models/face_landmarker.task',
    req: true,
  },
];

async function dlRetry(url, dst) {
  for (let i = 1; i <= 3; i++) {
    try {
      const size = await fetchOne(url, dst);
      console.log(fmtSize(size));
      return true;
    } catch (err) {
      if (i === 3) {
        console.log(`失败(${err.message})`);
        return false;
      }
      process.stdout.write(`重试${i} `);
      await new Promise((r) => setTimeout(r, 1200 * i));
    }
  }
  return false;
}

// 生成 inventory.json，前端走镜像兜底时会核对这里的 sha256
function writeInventory() {
  const rows = [];
  for (const item of items) {
    const filePath = path.join(vendorDir, item.rel);
    if (!fs.existsSync(filePath) || fs.statSync(filePath).size === 0) {
      rows.push({ file: item.rel, exists: false, size: 0 });
      continue;
    }
    const buf = fs.readFileSync(filePath);
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    rows.push({ file: item.rel, exists: true, size: buf.length, sha256 });
  }

  fs.writeFileSync(
    path.join(vendorDir, 'inventory.json'),
    JSON.stringify({ mediapipeVersion: mpVer, fetchedAt: new Date().toISOString(), files: rows }, null, 2),
    'utf8'
  );
  return rows;
}

async function main() {
  console.log(`[fetch-vendor] MediaPipe Tasks-Vision v${mpVer}`);
  let miss = 0;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const dst = path.join(vendorDir, item.rel);
    if (fs.existsSync(dst) && fs.statSync(dst).size > 0) {
      console.log(`  [skip] ${item.rel} (${fmtSize(fs.statSync(dst).size)})`);
      continue;
    }

    process.stdout.write(`  [get ] ${item.rel} ... `);
    const ok = await dlRetry(item.url, dst);
    if (!ok && item.req) miss++;
  }

  const rows = writeInventory();
  const total = rows.reduce((acc, f) => acc + f.size, 0);
  console.log(`[fetch-vendor] 完成，本地离线资源共 ${fmtSize(total)}`);

  if (miss > 0) {
    console.log(`[WARN] 有 ${miss} 个必需文件下载失败，检查网络后重试`);
    process.exitCode = 1;
  }
}

main();

function fmtSize(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function fetchOne(url, dst, hops = 0) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: 60000, headers: { 'user-agent': 'fatigue-detect-vendor/1.0' } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && hops < 5) {
        res.resume();
        fetchOne(new URL(res.headers.location, url).toString(), dst, hops + 1).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode}`));
        return;
      }

      // 先写 .part，落盘完整再 rename，免得中途断网留下脏文件
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      const tmp = `${dst}.part`;
      const out = fs.createWriteStream(tmp);
      res.pipe(out);
      out.on('finish', () => {
        out.close(() => {
          fs.renameSync(tmp, dst);
          resolve(fs.statSync(dst).size);
        });
      });
      out.on('error', reject);
      res.on('error', reject);
    });

    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('timeout'));
    });
  });
}
