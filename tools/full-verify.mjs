#!/usr/bin/env node
// 完整质量门禁：串行执行静态检查、回归测试、临时服务器集成测试以及可选的 tsc/eslint
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(dir, '..');

const idx = process.argv.indexOf('--port');
const port = idx >= 0 ? Number(process.argv[idx + 1]) : 5210;

console.log('[full-verify] start');

console.log('\n[1/4] 静态检查');
if ((await runNode(path.join(root, 'tools', 'project-check.mjs'))) !== 0) {
  console.error('\n[full-verify] 静态检查失败，中止');
  process.exit(1);
}

console.log('\n[2/4] 回归测试');
if ((await runNode(path.join(root, 'tools', 'regression-test.mjs'))) !== 0) {
  console.error('\n[full-verify] 回归测试失败，中止');
  process.exit(1);
}

console.log(`\n[3/4] 集成与安全测试 (127.0.0.1:${port})`);
const srv = spawn(process.execPath, [path.join(root, 'server', 'server.js'), '--no-open', '--port', String(port)], {
  cwd: root,
  stdio: 'ignore',
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
});

let intCode;
try {
  const up = await waitUp(port);
  if (!up) {
    console.error('[full-verify] 临时服务启动超时，退出。');
    process.exit(1);
  }
  intCode = await runNode(path.join(root, 'tools', 'integration-test.mjs'), ['--port', String(port)]);
} finally {
  srv.kill();
}

if (intCode !== 0) {
  console.error('\n[full-verify] 集成测试失败。');
  process.exit(1);
}

console.log('\n[4/4] 开发工具链检查（tsc + eslint）');
if (!fs.existsSync(path.join(root, 'node_modules', 'eslint'))) {
  console.log('[full-verify] 没装 node_modules，跳过本步（平时直接运行系统不需要装开发依赖）。');
} else {
  const tsc = await runBin('tsc', ['--noEmit']);
  if (tsc === -1) {
    console.log('[full-verify] 未找到 tsc，跳过类型检查。');
  } else if (tsc !== 0) {
    console.error('\n[full-verify] 类型检查失败，退出。');
    process.exit(1);
  }

  const lint = await runBin('eslint', ['.']);
  if (lint === -1) {
    console.log('[full-verify] 未找到 eslint，跳过代码检查。');
  } else if (lint !== 0) {
    console.error('\n[full-verify] eslint 报 error，退出。');
    process.exit(1);
  }
}

console.log('\n[full-verify] ALL PASSED');
process.exit(0);

// 某些 Electron 打包环境复用 node 进程时需要 ELECTRON_RUN_AS_NODE=1
function runNode(file, args = []) {
  const vmFlag = '--experimental-vm-modules';
  const needVm = file.endsWith('project-check.mjs') && !process.execArgv.includes(vmFlag);
  const argv = [...(needVm ? [vmFlag] : []), ...process.execArgv, file, ...args];

  return new Promise((resolve) => {
    const p = spawn(process.execPath, argv, {
      cwd: root,
      stdio: 'inherit',
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    });
    p.on('close', (code) => resolve(code ?? 1));
  });
}

// 轮询临时静态服务直到根路径返回 200 或超时
function waitUp(p, timeoutMs = 10000) {
  const end = Date.now() + timeoutMs;
  return new Promise((resolve) => {
    const ping = () => {
      const req = http.get({ host: '127.0.0.1', port: p, path: '/', timeout: 1500 }, (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      });
      const again = () => {
        if (Date.now() > end) resolve(false);
        else setTimeout(ping, 300);
      };
      req.on('error', again);
      req.on('timeout', () => {
        req.destroy();
        again();
      });
    };
    ping();
  });
}

// Windows 下 .cmd 必须经由 cmd.exe /c 调起，spawn 直接执行会报 EINVAL
function runBin(cmd, args = []) {
  const name = process.platform === 'win32' ? `${cmd}.cmd` : cmd;
  const bin = path.join(root, 'node_modules', '.bin', name);
  if (!fs.existsSync(bin)) return Promise.resolve(-1);

  return new Promise((resolve) => {
    const p =
      process.platform === 'win32'
        ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', bin, ...args], {
            cwd: root,
            stdio: 'inherit',
            windowsHide: true,
          })
        : spawn(bin, args, { cwd: root, stdio: 'inherit' });
    p.on('close', (code) => resolve(code ?? 1));
    p.on('error', () => resolve(-1));
  });
}
