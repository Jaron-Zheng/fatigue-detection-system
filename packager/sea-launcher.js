'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

// 打包后 execPath 就是 launcher.exe 自己
const baseDir = path.dirname(process.execPath);
const nodeExe = path.join(baseDir, 'node', 'node.exe');
const srvScript = path.join(baseDir, 'server', 'server.js');

const clr = (code, s) => '\x1b[' + code + 'm' + s + '\x1b[0m';

console.log('');
console.log('  ' + clr(1, '┌──────────────────────────────────────────────────────┐'));
console.log('  ' + clr(1, '│         驾驶员疲劳检测系统 · 正在启动                 │'));
console.log('  ' + clr(1, '└──────────────────────────────────────────────────────┘'));
console.log('');

const miss = checkFiles();
if (miss.length > 0) {
  console.log('  ' + clr(31, '[错误] 以下文件缺失：'));
  for (const f of miss) {
    console.log('         - ' + f);
  }
  console.log('');
  console.log('  安装可能不完整，请重新安装本程序。');
  console.log('');
  pauseExit(1);
} else {
  console.log('  ' + clr(32, '[√] 文件检查通过'));
  console.log('  ' + clr(36, '正在启动本地服务器...'));
  console.log('');

  // 把自带 node 塞到 PATH 最前头，避免串到宿主机别的版本
  const env = {
    ...process.env,
    PATH: path.join(baseDir, 'node') + ';' + (process.env.PATH || ''),
  };

  const child = spawn(nodeExe, [srvScript], {
    cwd: baseDir,
    stdio: 'inherit',
    env,
  });

  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => {
      child.kill(sig);
      process.exit(0);
    });
  }

  child.on('exit', (code) => {
    if (code === 0) {
      process.exit(0);
    } else {
      console.log('');
      console.log('  ' + clr(31, '[错误] 服务器异常退出，错误码: ' + code));
      console.log('  请检查上方日志，或联系技术支持。');
      console.log('');
      pauseExit(code || 1);
    }
  });
}

function checkFiles() {
  const out = [];
  if (!fs.existsSync(nodeExe)) out.push('node/node.exe (Node.js 运行时)');
  if (!fs.existsSync(srvScript)) out.push('server/server.js (服务器脚本)');

  const vendorDir = path.join(baseDir, 'web', 'vendor');
  const reqFiles = [
    'tasks-vision/vision_bundle.mjs',
    'tasks-vision/wasm/vision_wasm_internal.wasm',
    'models/face_landmarker.task',
  ];
  for (const rel of reqFiles) {
    const fp = path.join(vendorDir, rel);
    if (!fs.existsSync(fp) || fs.statSync(fp).size === 0) {
      out.push('web/vendor/' + rel);
    }
  }
  return out;
}

function pauseExit(code) {
  process.stdin.resume();
  process.stdin.once('data', () => process.exit(code));
}
