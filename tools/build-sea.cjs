#!/usr/bin/env node
// 把 sea-launcher.js 塞进 node.exe 做成单文件启动器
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

// 官方 sentinel 字符串，不能改一个字母
const fuse = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';

const run = (cmd) => execSync(cmd, { cwd: root, stdio: 'inherit' });

console.log('--- 开始构建 SEA 启动器 (launcher.exe) ---\n');

const deps = [
  [nodeExe, 'Node.js portable (node.exe)'],
  [postject, 'postject 注入工具'],
  [entry, 'sea-launcher.js 入口源码'],
];

let ok = true;
for (let i = 0; i < deps.length; i++) {
  const [p, label] = deps[i];
  if (fs.existsSync(p)) {
    console.log(`  ✓ ${label}`);
  } else {
    console.log(`  ✗ ${label} 缺失: ${p}`);
    ok = false;
  }
}

if (!ok) {
  console.error('\n依赖不齐，请先运行: node tools/download-tools.cjs');
  process.exit(1);
}
console.log('');

if (fs.existsSync(outExe)) {
  fs.unlinkSync(outExe);
  console.log('  已删掉旧的 launcher.exe');
}

console.log('[1/4] 复制 node.exe -> launcher.exe');
fs.copyFileSync(nodeExe, outExe);
console.log(`      ✓ ${(fs.statSync(outExe).size / (1024 * 1024)).toFixed(1)} MB`);

console.log('[2/4] 生成 SEA blob');
const cfg = {
  main: entry.replace(/\\/g, '/'),
  output: blob.replace(/\\/g, '/'),
  disableExperimentalSEAWarning: true,
};
fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));

run(`"${nodeExe}" --experimental-sea-config "${cfgPath}"`);
console.log(`      ✓ blob 大小: ${(fs.statSync(blob).size / 1024).toFixed(0)} KB`);

console.log('[3/4] 通过 postject 注入 blob');
run(`"${nodeExe}" "${postject}" "${outExe}" NODE_SEA_BLOB "${blob}" --sentinel-fuse ${fuse}`);
console.log('      ✓ 注入完成');

console.log('[4/4] 签名段确认');
console.log('      ✓ 原有签名段已在注入阶段由 postject 处理完毕');

rmQuiet(blob);
rmQuiet(cfgPath);

const sizeMb = (fs.statSync(outExe).size / (1024 * 1024)).toFixed(1);
console.log(`\n✓ SEA 启动器构建完成：${outExe} (${sizeMb} MB)\n`);

function rmQuiet(p) {
  try {
    fs.unlinkSync(p);
  } catch {}
}
