#!/usr/bin/env node
// 推 web/ 到 gh-pages 前先更新 sw 预缓存清单
'use strict';

const https = require('https');
const fs = require('fs');
const path = require('path');
const { execSync, spawnSync } = require('child_process');

const token = process.argv[2] || process.env.GH_TOKEN;
const repo = 'fatigue-detection-system';
const root = path.resolve(__dirname, '..');

if (!token) {
  console.error('缺少 GitHub 令牌：请配置 GH_TOKEN 环境变量，或在命令行第一个参数传入');
  process.exit(1);
}

const mask = (s) => (s == null ? '' : String(s).split(token).join('***'));

async function main() {
  console.log('[deploy] 开始部署到 GitHub Pages\n');

  console.log('[0] 刷新 Service Worker 预缓存清单...');
  const swRet = spawnSync(process.execPath, [path.join(root, 'tools', 'gen-sw-precache.mjs')], {
    cwd: root,
    stdio: 'inherit',
  });
  if (swRet.status !== 0) {
    console.error('  [FAIL] 生成 sw.js 预缓存清单失败，中止部署');
    process.exit(1);
  }

  console.log('[1] 校验令牌并获取账号信息...');
  const me = await ghApi('GET', '/user');
  if (me.status !== 200) {
    console.error('  [FAIL] 令牌校验不通过:', me.status, me.data.message || '');
    process.exit(1);
  }
  const owner = me.data.login;
  console.log(`  [OK] 当前账号: ${owner}`);

  console.log('\n[2] 检查目标仓库...');
  const info = await ghApi('GET', `/repos/${owner}/${repo}`);
  if (info.status === 200) {
    console.log(`  [OK] 仓库已存在: ${owner}/${repo}`);
  } else {
    console.log('  仓库不存在，自动创建...');
    const res = await ghApi('POST', '/user/repos', {
      name: repo,
      description: '面部多特征融合驾驶员疲劳检测系统',
      public: true,
      auto_init: false,
    });
    if (res.status !== 201) {
      console.error('  [FAIL] 创建仓库失败:', res.status, res.data.message || '');
      process.exit(1);
    }
    console.log(`  [OK] 已创建仓库: https://github.com/${owner}/${repo}`);
  }

  console.log('\n[3] 准备 Git 推送环境...');
  const pushUrl = `https://${owner}:${token}@github.com/${owner}/${repo}.git`;

  const gitignorePath = path.join(root, '.gitignore');
  if (!fs.existsSync(gitignorePath)) {
    fs.writeFileSync(gitignorePath, '_pack/\nnode_modules/\n*.log\n');
  }

  console.log('\n[4] 打包 web/ 并提交到临时仓库...');
  const tmpDir = path.join(root, '_gh-pages-deploy');
  rmDir(tmpDir);
  fs.mkdirSync(tmpDir, { recursive: true });

  try {
    console.log('  拷贝 web/ 静态文件...');
    execSync(`xcopy /E /I /Y /Q "${path.join(root, 'web')}" "${tmpDir}"`, { stdio: 'pipe' });
    fs.writeFileSync(path.join(tmpDir, '.nojekyll'), '');

    console.log('  初始化临时 Git 仓库...');
    execSync('git init', { cwd: tmpDir, stdio: 'pipe' });
    execSync('git config user.name "Jaron"', { cwd: tmpDir });
    execSync('git config user.email "Jaron-Zheng@users.noreply.github.com"', { cwd: tmpDir });
    execSync('git add -A', { cwd: tmpDir, stdio: 'pipe' });

    try {
      execSync('git commit -m "deploy: 疲劳检测系统部署到 GitHub Pages"', { cwd: tmpDir, stdio: 'pipe' });
    } catch {
      console.log('  (工作区无新变更，继续尝试推送)');
    }

    console.log('  推送至 gh-pages 分支...');
    doPush(tmpDir, pushUrl);
    console.log('  [OK] 已推送到 gh-pages');

    await setupPages(owner);

    console.log('\n[6] 查询页面访问地址...');
    const pageRes = await ghApi('GET', `/repos/${owner}/${repo}/pages`);
    const url = pageRes.data.html_url || `https://${owner}.github.io/${repo}/`;

    console.log('\n[deploy] 完成');
    console.log(`  站点地址: ${url}`);
    console.log(`  仓库地址: https://github.com/${owner}/${repo}`);
    console.log('  提示: 首次开 GitHub Pages 一般要等 1-2 分钟生效\n');
  } finally {
    try {
      rmDir(tmpDir);
    } catch {}
  }
}

main().catch((err) => {
  console.error('部署失败:', mask(err.message));
  process.exit(1);
});

function ghApi(method, apiPath, body) {
  return new Promise((resolve, reject) => {
    const str = body ? JSON.stringify(body) : null;
    const req = https.request(
      {
        hostname: 'api.github.com',
        path: apiPath,
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'Content-Type': 'application/json',
          'User-Agent': 'fatigue-detection-deploy',
        },
      },
      (res) => {
        let raw = '';
        res.on('data', (c) => {
          raw += c;
        });
        res.on('end', () => {
          let data = raw;
          if (!raw) {
            data = {};
          } else {
            try {
              data = JSON.parse(raw);
            } catch {}
          }
          resolve({ status: res.statusCode, data, headers: res.headers });
        });
      }
    );
    req.on('error', reject);
    if (str) req.write(str);
    req.end();
  });
}

function rmDir(dir) {
  if (fs.existsSync(dir)) {
    execSync(`rd /s /q "${dir}"`, { cwd: root, stdio: 'pipe' });
  }
}

function doPush(dir, url) {
  // 新老 git 默认分支名不定，master 和 main 都试一遍
  const refs = ['master:gh-pages', 'main:gh-pages'];
  let errTxt = '';

  for (let i = 0; i < refs.length; i++) {
    const out = spawnSync('git', ['push', '--force', url, refs[i]], {
      cwd: dir,
      stdio: 'pipe',
      encoding: 'utf8',
    });
    if (out.status === 0 || (out.stdout || '').includes('Everything up-to-date')) return;
    if (!errTxt) errTxt = out.stderr || '';
  }
  throw new Error(`推送失败: ${mask(errTxt.trim())}`);
}

async function setupPages(owner) {
  console.log('\n[5] 配置 GitHub Pages...');
  const body = { source: { branch: 'gh-pages', path: '/' } };
  const r = await ghApi('POST', `/repos/${owner}/${repo}/pages`, body);
  if (r.status === 201) {
    console.log('  [OK] GitHub Pages 已开启');
    return;
  }
  if (r.status === 422) {
    console.log('  Pages 已开启过，尝试更新分支配置...');
    const r2 = await ghApi('PUT', `/repos/${owner}/${repo}/pages`, body);
    console.log(r2.status === 200 ? '  [OK] GitHub Pages 配置已更新' : '  (保持现有 Pages 配置)');
    return;
  }
  console.log(`  Pages 接口返回 ${r.status}:`, r.data.message || '');
}
