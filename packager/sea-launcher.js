'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

// 打包成单文件后 execPath 指向 launcher.exe 自身
const baseDir = path.dirname(process.execPath);
const nodeExe = path.join(baseDir, 'node', 'node.exe');
const srvScript = path.join(baseDir, 'server', 'server.js');

console.log('');
console.log('[launcher] 驾驶员疲劳检测系统正在启动...');
console.log('');

const miss = checkFiles();
if (miss.length > 0) {
  console.log('[ERROR] 以下文件缺失:');
  for (let i = 0; i < miss.length; i++) {
    console.log('  - ' + miss[i]);
  }
  console.log('');
  console.log('安装目录不完整，请重新安装后再试。');
  console.log('');
  pauseExit(1);
} else {
  console.log('[OK] 必要文件齐全');
  console.log('[INFO] 启动本地服务器...');
  console.log('');

  // 自带 node 放 PATH 前面，免得调到系统里老版本 node
  const subEnv = {
    ...process.env,
    PATH: path.join(baseDir, 'node') + ';' + (process.env.PATH || ''),
  };

  const proc = spawn(nodeExe, [srvScript], {
    cwd: baseDir,
    stdio: 'inherit',
    env: subEnv,
  });

  ['SIGINT', 'SIGTERM'].forEach((sig) => {
    process.on(sig, () => {
      proc.kill(sig);
      process.exit(0);
    });
  });

  proc.on('exit', (rc) => {
    if (rc === 0) {
      process.exit(0);
    }
    console.log('');
    console.log('[ERROR] 服务器异常退出，退出码: ' + rc);
    console.log('请查看上面的输出排查原因。');
    console.log('');
    pauseExit(rc || 1);
  });
}

function checkFiles() {
  const res = [];
  if (!fs.existsSync(nodeExe)) res.push('node/node.exe (Node.js 运行时)');
  if (!fs.existsSync(srvScript)) res.push('server/server.js (服务器脚本)');

  const vendorDir = path.join(baseDir, 'web', 'vendor');
  const reqList = [
    'tasks-vision/vision_bundle.mjs',
    'tasks-vision/wasm/vision_wasm_internal.wasm',
    'models/face_landmarker.task',
  ];
  for (const rel of reqList) {
    const abs = path.join(vendorDir, rel);
    if (!fs.existsSync(abs) || fs.statSync(abs).size === 0) {
      res.push('web/vendor/' + rel);
    }
  }
  return res;
}

function pauseExit(code) {
  process.stdin.resume();
  process.stdin.once('data', () => process.exit(code));
}
