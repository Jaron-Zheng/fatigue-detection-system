#!/usr/bin/env node
// 批处理里放中文容易被 cmd 按 GBK 截断，逻辑挪到这儿，bat 只负责调 node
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
  console.log('  ============================================================');
  console.log('     基于面部多特征融合的 Web 端驾驶员疲劳检测系统');
  console.log('     Driver Fatigue Detection System');
  console.log('  ============================================================');
  console.log('');
  console.log(`  [1/3] Node.js 环境正常 (${process.version})`);

  const major = Number.parseInt(process.versions.node.split('.')[0], 10);
  if (!Number.isInteger(major) || major < 18) {
    console.log(`  [X] 需要 Node.js 18 及以上版本，当前为 ${process.version}。`);
    console.log('      请升级到 Node.js LTS 后再重新运行。');
    process.exitCode = 1;
    return;
  }

  if (getMissing().length === 0) {
    console.log('  [2/3] 本地离线推理资源已齐全');
  } else {
    console.log('  [2/3] 首次启动，正在下载本地推理模型与运行时（约 26MB，只需下一次）...');
    console.log('        下完之后断网也能直接使用。');
    console.log('');

    try {
      execFileSync(process.execPath, [path.join(__dirname, 'fetch-vendor.js')], { stdio: 'inherit', cwd: root });
    } catch {
      console.log('');
      console.log('  [!] 资源拉取没能全部成功，请检查网络后重跑。');
      console.log('      或者手动执行：node tools\\fetch-vendor.js');
      console.log('');
      process.exitCode = 1;
      return;
    }

    const left = getMissing();
    if (left.length > 0) {
      console.log('');
      console.log('  [!] 仍有必需文件缺失：');
      left.forEach((f) => console.log(`      - ${f}`));
      console.log('');
      process.exitCode = 1;
      return;
    }
    console.log('');
  }

  console.log('  [3/3] 正在启动本地服务并拉起浏览器...');
  console.log('');
  console.log('  提示：页面弹窗请求摄像头权限时请选择【允许】。');
  console.log('        直接关闭此终端窗口即可停止服务。');

  // 直接在当前进程 require，命令行参数（如 --port）原样透传
  require(path.join(root, 'server', 'server.js'));
}

main();
