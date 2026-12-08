#!/usr/bin/env node
// 静态检查：核对必需文件、JS 语法、HTML id 唯一性、基础安全项、CSS 变量与 SW 指纹
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scanLiterals } from './check-literals.mjs';
import { computePrecache, renderSw } from './gen-sw-precache.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const errs = [];

const reqFiles = [
  'web/index.html',
  'web/css/tokens.css',
  'web/css/base.css',
  'web/css/components.css',
  'web/css/layout.css',
  'web/css/motion.css',
  'web/js/app.js',
  'web/vendor/models/face_landmarker.task',
  'web/vendor/tasks-vision/vision_bundle.mjs',
  'web/vendor/tasks-vision/wasm/vision_wasm_internal.wasm',
  'server/server.js',
  'tools/launch.js',
  '一键启动.bat',
  '一键启动.ps1',
];

const readStr = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

console.log('\n[project-check] start\n');

// 必需文件
let prev = errs.length;
for (let i = 0; i < reqFiles.length; i++) {
  const f = reqFiles[i];
  const full = path.join(root, f);
  if (!fs.existsSync(full) || fs.statSync(full).size === 0) {
    fail(`文件缺失或为空：${f}`);
  }
}
if (errs.length === prev) ok(`必需文件完整（${reqFiles.length} 项）`);

checkSyntax();
checkHtml();

// 基础安全项
prev = errs.length;
const srvSrc = readStr('server/server.js');
const cfgSrc = readStr('web/js/config.js');
if (!srvSrc.includes('Content-Security-Policy')) fail('静态服务器缺少 CSP 安全响应头');
if (!srvSrc.includes("decoded.includes('\\\\')")) fail('静态服务器未拦截含反斜杠的路径');
if (!cfgSrc.includes('isUnsafeKey')) fail('配置合并逻辑缺少原型污染键过滤');
if (errs.length === prev) ok('基础安全项检查通过');

// CSS 变量
const sheets = ['base.css', 'components.css', 'layout.css', 'motion.css'];
let cssBad = 0;
sheets.forEach((s) => {
  for (const h of scanLiterals(readStr(`web/css/${s}`))) {
    fail(`硬编码颜色未使用 CSS 变量：web/css/${s}:${h.line} ${h.match}（请改用变量或加 lit-ok 注释）`);
    cssBad++;
  }
});
if (cssBad === 0) ok(`CSS 颜色变量检查通过（${sheets.length} 个样式文件无硬编码颜色）`);

// SW 预缓存
const swSrc = readStr('web/sw.js');
const precache = computePrecache();
const rendered = renderSw(swSrc, precache);
if (rendered !== swSrc) {
  fail(
    `sw.js 预缓存清单或指纹已过期 (应为 ${precache.fingerprint}, ${precache.urls.length} 项): 请运行 node tools/gen-sw-precache.mjs`
  );
} else {
  ok(`Service Worker 预缓存清单最新 (${precache.fingerprint}, ${precache.urls.length} 项)`);
}
const dead = precache.urls.filter((u) => u !== './' && !fs.existsSync(path.join(root, 'web', u.slice(2))));
if (dead.length > 0) fail(`sw.js 预缓存清单包含不存在的文件: ${dead.join(', ')}`);

if (errs.length > 0) {
  console.error(`\n[project-check] ${errs.length} failed`);
  process.exitCode = 1;
} else {
  console.log('\n[project-check] ALL PASSED');
}

function fail(msg) {
  errs.push(msg);
  console.error(`  [FAIL] ${msg}`);
}

function ok(msg) {
  console.log(`  [OK] ${msg}`);
}

function collectJs(dir) {
  const arr = [];
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) arr.push(...collectJs(p));
    else if (d.isFile() && /\.m?js$/i.test(d.name)) arr.push(p);
  }
  return arr;
}

function checkSyntax() {
  const n0 = errs.length;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fatigue-check-'));
  const files = [
    path.join(root, 'server', 'server.js'),
    ...collectJs(path.join(root, 'tools')),
    ...collectJs(path.join(root, 'web', 'js')),
  ];

  // package.json 没声明 type:module，临时拷成 .mjs 调 node --check，省得被当 CJS 误报
  try {
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      const tmp = path.join(tmpDir, `${i}.mjs`);
      fs.writeFileSync(tmp, fs.readFileSync(f, 'utf8'));
      const res = spawnSync(process.execPath, ['--check', tmp], { encoding: 'utf8' });
      if (res.status !== 0) {
        fail(`JavaScript 语法错误：${path.relative(root, f)}\n${res.stderr.trim()}`);
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  if (errs.length === n0) ok(`JavaScript 语法检查通过（${files.length} 个文件）`);
}

function checkHtml() {
  const html = readStr('web/index.html');

  const seen = new Set();
  const dups = new Set();
  const ids = [...html.matchAll(/\bid\s*=\s*["']([^"']+)["']/g)];
  for (const m of ids) {
    if (seen.has(m[1])) dups.add(m[1]);
    else seen.add(m[1]);
  }
  if (dups.size > 0) fail(`存在重复 HTML id：${[...dups].join(', ')}`);
  else ok(`HTML id 均唯一（${ids.length} 个）`);

  const n0 = errs.length;
  const refs = [...html.matchAll(/<(?:script|link)\b[^>]+?(?:src|href)=["']([^"']+)["']/g)].map((m) => m[1]);
  for (const href of refs) {
    if (/^(?:[a-z]+:|#|\/)/i.test(href)) continue;
    if (!fs.existsSync(path.join(root, 'web', href))) {
      fail(`HTML 引用的本地资源不存在：${href}`);
    }
  }
  if (errs.length === n0) ok(`HTML 本地资源引用有效（${refs.length} 项）`);
}
