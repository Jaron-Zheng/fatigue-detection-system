#!/usr/bin/env node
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
  { url: cdn('/wasm/vision_wasm_nosimd_internal.js'), rel: 'tasks-vision/wasm/vision_wasm_nosimd_internal.js', req: true },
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
      const sz = await fetchOne(url, dst);
      console.log(fmtSize(sz));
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

// 写 inventory.json 给前端校验回退模型哈希
function writeInventory() {
  const arr = [];
  for (let i = 0; i < items.length; i++) {
    const rel = items[i].rel;
    const fp = path.join(vendorDir, rel);
    if (!fs.existsSync(fp) || fs.statSync(fp).size === 0) {
      arr.push({ file: rel, exists: false, size: 0 });
      continue;
    }
    const buf = fs.readFileSync(fp);
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    arr.push({ file: rel, exists: true, size: buf.length, sha256 });
  }

  fs.writeFileSync(
    path.join(vendorDir, 'inventory.json'),
    JSON.stringify({ mediapipeVersion: mpVer, fetchedAt: new Date().toISOString(), files: arr }, null, 2),
    'utf8'
  );
  return arr;
}

async function main() {
  console.log(`=== 离线依赖拉取：MediaPipe Tasks-Vision v${mpVer} ===`);
  let miss = 0;

  for (const it of items) {
    const dst = path.join(vendorDir, it.rel);
    if (fs.existsSync(dst) && fs.statSync(dst).size > 0) {
      console.log(`  [skip] ${it.rel}  (${fmtSize(fs.statSync(dst).size)} 已就绪)`);
      continue;
    }

    process.stdout.write(`  [get ] ${it.rel} ... `);
    const ok = await dlRetry(it.url, dst);
    if (!ok && it.req) miss++;
  }

  const list = writeInventory();
  let sum = 0;
  list.forEach((f) => {
    sum += f.size;
  });
  console.log(`--- 结束，本地离线资源总计 ${fmtSize(sum)} ---`);

  if (miss > 0) {
    console.log(`提示：有 ${miss} 个必需文件没下下来，请确认网络畅通后重新运行本脚本。`);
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

      // 下到 .part 再改名，断掉不留半截文件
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
