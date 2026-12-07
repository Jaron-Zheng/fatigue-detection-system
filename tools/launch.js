#!/usr/bin/env node
// bat 里直接写中文在 GBK 环境下老出乱码，启动逻辑放这儿，bat 只调 node
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const webDir = path.join(root, 'web');

const needFiles = [
  'vendor/tasks-vision/vision_bundle.mjs',
  'vendor/tasks-vision/wasm/vision_wasm_internal.js',
  'vendor/tasks-vision/wasm/vision_wasm_internal.wasm',
  'vendor/models/face_landmarker.task',
];

const getMissing = () =>
  needFiles.filter((rel) => {
    const p = path.join(webDir, rel);
    return !fs.existsSync(p) || fs.statSync(p).size === 0;
  });

function main() {
  console.log('');
  console.log('[launch] 面部多特征融合驾驶员疲劳检测系统');
  console.log('         Driver Fatigue Detection System');
  console.log('');
  console.log(`  [1/3] Node.js 环境正常 (${process.version})`);

  const maj = Number.parseInt(process.versions.node.split('.')[0], 10);
  if (!Number.isInteger(maj) || maj < 18) {
    console.log(`  [FAIL] 需要 Node.js 18+，当前 ${process.version}`);
    console.log('         请升级到 Node.js LTS 后重试');
    process.exitCode = 1;
    return;
  }

  if (getMissing().length === 0) {
    console.log('  [2/3] 本地离线推理资源齐全');
  } else {
    console.log('  [2/3] 首次启动，拉取本地推理模型与运行时 (约 26MB，只需一次)...');
    console.log('        下完后断网也能用');
    console.log('');

    try {
      execFileSync(process.execPath, [path.join(__dirname, 'fetch-vendor.js')], { stdio: 'inherit', cwd: root });
    } catch {
      console.log('');
      console.log('  [WARN] 资源拉取未全部成功，检查网络后重试');
      console.log('         也可手动运行: node tools\\fetch-vendor.js');
      console.log('');
      process.exitCode = 1;
      return;
    }

    const left = getMissing();
    if (left.length > 0) {
      console.log('');
      console.log('  [WARN] 仍有必需文件缺失:');
      for (const f of left) console.log(`         - ${f}`);
      console.log('');
      process.exitCode = 1;
      return;
    }
    console.log('');
  }

  console.log('  [3/3] 启动本地服务并打开浏览器...');
  console.log('');
  console.log('  提示: 浏览器请求摄像头权限时点允许；关掉本窗口即停止服务。');

  // 直接 require 进当前进程，--port 等参数自然透传过去
  require(path.join(root, 'server', 'server.js'));
}

main();
