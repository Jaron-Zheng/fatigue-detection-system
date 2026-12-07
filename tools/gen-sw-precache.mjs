#!/usr/bin/env node
// 扫 web/ 算指纹写进 sw.js，带 --check 只核对不改文件
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const webDir = path.join(root, 'web');
const swPath = path.join(webDir, 'sw.js');

const skipFiles = new Set(['sw.js', '.nojekyll']);
const skipDirs = new Set(['vendor']);
const exts = new Set(['.html', '.css', '.js', '.mjs', '.svg', '.json', '.png', '.ico', '.webmanifest', '.woff2']);

const beginMark = '/* PRECACHE:BEGIN — 由 tools/gen-sw-precache.mjs 生成，勿手改 */';
const endMark = '/* PRECACHE:END */';

export function computePrecache() {
  const files = walk(webDir, '');
  const h = createHash('sha256');
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    h.update(f);
    h.update('\0');
    h.update(fs.readFileSync(path.join(webDir, f)));
    h.update('\0');
  }
  const fingerprint = h.digest('hex').slice(0, 12);
  const urls = ['./', ...files.map((f) => `./${f}`)];
  return { files, urls, fingerprint };
}

export function renderSw(src, { urls, fingerprint }) {
  const a = src.indexOf(beginMark);
  const b = src.indexOf(endMark);
  if (a < 0 || b < 0 || b < a) {
    throw new Error('web/sw.js 缺少 PRECACHE:BEGIN/END 标记');
  }

  const block = [
    beginMark,
    `const CACHE_FINGERPRINT = '${fingerprint}';`,
    'const PRECACHE_URLS = [',
    ...urls.map((u) => `  '${u}',`),
    '];',
    endMark,
  ].join('\n');

  return src.slice(0, a) + block + src.slice(b + endMark.length);
}

function walk(dir, relBase) {
  const list = fs.readdirSync(dir, { withFileTypes: true }).sort((x, y) => x.name.localeCompare(y.name, 'en'));
  const out = [];

  for (const d of list) {
    const rel = relBase ? `${relBase}/${d.name}` : d.name;
    if (d.isDirectory()) {
      if (!skipDirs.has(d.name)) out.push(...walk(path.join(dir, d.name), rel));
    } else if (d.isFile()) {
      if (skipFiles.has(rel)) continue;
      if (!exts.has(path.extname(d.name).toLowerCase())) continue;
      out.push(rel);
    }
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check');
  const raw = fs.readFileSync(swPath, 'utf8');
  const info = computePrecache();
  const next = renderSw(raw, info);
  const dirty = next !== raw;

  if (check) {
    if (dirty) {
      console.error(
        `✗ web/sw.js 预缓存清单已过期（应为指纹 ${info.fingerprint}，共 ${info.urls.length} 项）。请先跑一次 node tools/gen-sw-precache.mjs。`
      );
      process.exit(1);
    }
    console.log(`✓ sw.js 预缓存清单已是最新（指纹 ${info.fingerprint} · ${info.urls.length} 项）`);
  } else if (dirty) {
    fs.writeFileSync(swPath, next);
    console.log(`已刷新 web/sw.js：指纹 ${info.fingerprint} · 共 ${info.urls.length} 项`);
  } else {
    console.log(`web/sw.js 内容没变，无需重写（指纹 ${info.fingerprint} · ${info.urls.length} 项）`);
  }
}
