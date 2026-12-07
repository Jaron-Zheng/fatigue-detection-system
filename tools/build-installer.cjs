#!/usr/bin/env node
// 编译 Windows 安装包，先确认 _pack/launcher.exe 就位再调 ISCC
'use strict';

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const iss = path.join(root, 'packager', 'fatigue-detection.iss');
const launcher = path.join(root, '_pack', 'launcher.exe');

const mustHave = [
  ['web/vendor/models/face_landmarker.task', 'MediaPipe 人脸模型'],
  ['web/vendor/tasks-vision/vision_bundle.mjs', 'MediaPipe Tasks-Vision'],
  ['web/vendor/tasks-vision/wasm/vision_wasm_internal.wasm', 'WASM 运行时'],
  ['server/server.js', '本地静态服务器'],
  ['web/index.html', '前端页面入口'],
  ['一键启动.bat', 'BAT 启动脚本'],
  ['app-icon.ico', '应用图标'],
  ['docs/安装许可协议.txt', '安装许可协议'],
  ['_pack/launcher.exe', 'SEA 启动器'],
  ['_pack/node/node.exe', 'Node.js Portable'],
];

const fmtMb = (p) => (fs.statSync(p).size / (1024 * 1024)).toFixed(1);

console.log('[build-installer] 开始编译 Windows 安装包\n');

const iscc = findIscc();
if (!iscc) {
  console.error('  [FAIL] 没找到 Inno Setup 6 (ISCC.exe)');
  console.error('  可以先跑 node tools/download-tools.cjs 自动装，或到 https://jrsoftware.org/isdl.php 手动安装');
  process.exit(1);
}
console.log(`  ISCC: ${iscc}`);
console.log(`  ISS : ${iss}\n`);

console.log('[1/4] 检查 SEA 启动器...');
if (fs.existsSync(launcher)) {
  console.log(`  [OK] 已有 launcher.exe (${fmtMb(launcher)} MB)`);
} else {
  console.log('  未发现 launcher.exe，先执行 build-sea.cjs...');
  execSync(`node "${path.join(__dirname, 'build-sea.cjs')}"`, { cwd: root, stdio: 'inherit' });
}
console.log('');

console.log('[2/4] 核对打包资源:');
let miss = 0;
for (const [rel, name] of mustHave) {
  const hit = fs.existsSync(path.join(root, rel));
  console.log(`  ${hit ? '[OK]' : '[MISS]'} ${name} (${rel})`);
  if (!hit) miss++;
}
console.log('');

if (miss > 0) {
  console.error(`  [FAIL] 缺 ${miss} 项必要文件，终止打包`);
  console.error('  先执行: node tools/download-tools.cjs');
  process.exit(1);
}

const stale = listSetupExes(root);
if (stale.length === 0) {
  console.log('[3/4] 无需清理旧安装包');
} else {
  for (let i = 0; i < stale.length; i++) {
    console.log(`[3/4] 清理旧安装包: ${stale[i]}`);
    fs.unlinkSync(path.join(root, stale[i]));
  }
}
console.log('');

console.log('[4/4] 调用 ISCC 编译中...\n');
try {
  execSync(`"${iscc}" "${iss}"`, { cwd: root, stdio: 'inherit' });
} catch (err) {
  console.error('\n  [FAIL] ISCC 编译失败:', err.message);
  process.exit(1);
}

console.log('\n[build-installer] 编译完成\n');
const produced = listSetupExes(root);
if (produced.length === 0) {
  console.log('  [WARN] 根目录没看到安装包产物，请查看上面的 ISCC 输出');
} else {
  produced.forEach((f) => {
    console.log(`  输出产物: ${f} (${fmtMb(path.join(root, f))} MB)`);
  });
}
console.log('');

function findIscc() {
  const dirs = [
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Inno Setup 6', 'ISCC.exe'),
    'C:\\Program Files (x86)\\Inno Setup 6\\ISCC.exe',
    'C:\\Program Files\\Inno Setup 6\\ISCC.exe',
  ];
  for (const p of dirs) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function listSetupExes(dir) {
  return fs.readdirSync(dir).filter((f) => f.startsWith('疲劳检测系统_Setup_v') && f.endsWith('.exe'));
}
