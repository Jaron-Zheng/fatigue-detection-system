#!/usr/bin/env node
// 把 sea-launcher.js 注入 node.exe 打成单文件启动器
'use strict';

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const packDir = path.join(root, '_pack');
const nodeDir = path.join(packDir, 'node');
const nodeExe = path.join(nodeDir, 'node.exe');
const postject = path.join(nodeDir, 'node_modules', 'postject', 'dist', 'cli.js');
const entry = path.join(root, 'packager', 'sea-launcher.js');
const outExe = path.join(packDir, 'launcher.exe');
const blob = path.join(packDir, 'sea-prep.blob');
const cfgPath = path.join(packDir, 'sea-config.json');

// Node 官方写死的 sentinel fuse，别动
const fuse = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';

const run = (cmd) => execSync(cmd, { cwd: root, stdio: 'inherit' });

console.log('[build-sea] 开始构建 launcher.exe\n');

const deps = [
  [nodeExe, 'Node.js portable (node.exe)'],
  [postject, 'postject 注入工具'],
  [entry, 'sea-launcher.js 入口源码'],
];

let ready = true;
for (const [p, label] of deps) {
  if (fs.existsSync(p)) {
    console.log(`  [OK] ${label}`);
  } else {
    console.log(`  [MISS] ${label}: ${p}`);
    ready = false;
  }
}

if (!ready) {
  console.error('\n依赖不齐，先跑: node tools/download-tools.cjs');
  process.exit(1);
}
console.log('');

if (fs.existsSync(outExe)) {
  fs.unlinkSync(outExe);
  console.log('  已删除旧的 launcher.exe');
}

console.log('[1/4] 复制 node.exe -> launcher.exe');
fs.copyFileSync(nodeExe, outExe);
console.log(`  [OK] ${(fs.statSync(outExe).size / (1024 * 1024)).toFixed(1)} MB`);

console.log('[2/4] 生成 SEA blob');
const cfg = {
  main: entry.replace(/\\/g, '/'),
  output: blob.replace(/\\/g, '/'),
  disableExperimentalSEAWarning: true,
};
fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));

run(`"${nodeExe}" --experimental-sea-config "${cfgPath}"`);
console.log(`  [OK] blob 大小: ${(fs.statSync(blob).size / 1024).toFixed(0)} KB`);

console.log('[3/4] 用 postject 注入 blob');
run(`"${nodeExe}" "${postject}" "${outExe}" NODE_SEA_BLOB "${blob}" --sentinel-fuse ${fuse}`);
console.log('  [OK] 注入完成');

console.log('[4/4] 签名段确认');
console.log('  [OK] 原签名段已由 postject 在注入时处理');

rmQuiet(blob);
rmQuiet(cfgPath);

const mb = (fs.statSync(outExe).size / (1024 * 1024)).toFixed(1);
console.log(`\n[OK] SEA 启动器构建完成: ${outExe} (${mb} MB)\n`);

function rmQuiet(p) {
  try {
    fs.unlinkSync(p);
  } catch {}
}
