// 下载 Windows 安装包构建依赖（Node.js portable、Inno Setup 6 与 postject）
'use strict';

const https = require('https');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const packDir = path.join(__dirname, '..', '_pack');
const nodeDir = path.join(packDir, 'node');
const innoDir = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Inno Setup 6');

async function getNode() {
  console.log('[1] 准备 Node.js 22 portable...');
  const exe = path.join(nodeDir, 'node.exe');
  if (fs.existsSync(exe)) {
    console.log('  已存在，跳过下载');
    return;
  }

  const url = 'https://npmmirror.com/mirrors/node/v22.17.0/node-v22.17.0-win-x64.zip';
  const zip = path.join(packDir, 'node.zip');
  const tmp = path.join(packDir, 'node-tmp');

  console.log(`  下载 ${url}...`);
  await dlFile(url, zip);
  console.log(`  [OK] 下载完毕 (${(fs.statSync(zip).size / (1024 * 1024)).toFixed(1)} MB)`);

  console.log('  解压中...');
  fs.mkdirSync(nodeDir, { recursive: true });
  execSync(`powershell -Command "Expand-Archive -Path '${zip}' -DestinationPath '${tmp}' -Force"`, {
    stdio: 'inherit',
  });

  // 官方 zip 多包了一层 node-v* 目录，摊平到 _pack/node
  const sub = fs.readdirSync(tmp).find((n) => n.startsWith('node-v'));
  if (sub) {
    const src = path.join(tmp, sub);
    for (const name of fs.readdirSync(src)) {
      fs.renameSync(path.join(src, name), path.join(nodeDir, name));
    }
    fs.rmdirSync(src);
  }
  fs.rmdirSync(tmp);
  fs.unlinkSync(zip);
  console.log(`  [OK] 就绪: ${exe}`);
}

async function getInno() {
  console.log('[2] 准备 Inno Setup 6...');
  const iscc = path.join(innoDir, 'ISCC.exe');

  if (!fs.existsSync(iscc)) {
    const url = 'https://jrsoftware.org/download.php/is.exe';
    const setup = path.join(packDir, 'innosetup.exe');
    console.log(`  下载 ${url}...`);
    await dlFile(url, setup);
    console.log(`  [OK] 下载完毕 (${(fs.statSync(setup).size / (1024 * 1024)).toFixed(1)} MB)`);

    console.log('  静默安装到当前用户目录...');
    execSync(`"${setup}" /VERYSILENT /CURRENTUSER /NORESTART`, { stdio: 'inherit' });
    fs.unlinkSync(setup);
    console.log(`  [OK] 安装完成: ${iscc}`);
  } else {
    console.log('  已安装，跳过');
  }

  const isl = path.join(innoDir, 'Languages', 'ChineseSimplified.isl');
  if (fs.existsSync(isl)) {
    console.log('  简体中文语言文件已存在');
    return;
  }

  console.log('  拉取简体中文语言文件...');
  const buf = await getBuf(
    'https://raw.githubusercontent.com/jrsoftware/issrc/main/Files/Languages/ChineseSimplified.isl'
  );
  fs.mkdirSync(path.dirname(isl), { recursive: true });
  fs.writeFileSync(isl, buf);
  console.log(`  [OK] 已写入: ${isl} (${buf.length} bytes)`);
}

function getPostject() {
  console.log('[3] 准备 postject (SEA 注入工具)...');
  const cli = path.join(nodeDir, 'node_modules', 'postject', 'dist', 'cli.js');
  if (fs.existsSync(cli)) {
    console.log('  已存在，跳过安装');
    return;
  }
  execSync(`"${path.join(nodeDir, 'npm.cmd')}" install postject`, { cwd: nodeDir, stdio: 'inherit' });
  console.log('  [OK] postject 安装完成');
}

(async () => {
  fs.mkdirSync(packDir, { recursive: true });
  await getNode();
  await getInno();
  getPostject();
  console.log('\n[OK] 打包工具链全部就绪');
})().catch((err) => {
  console.error('出错了:', err.message);
  process.exit(1);
});

function rmQuiet(p) {
  try {
    fs.unlinkSync(p);
  } catch {}
}

function dlFile(url, dst, hops = 0) {
  return new Promise((resolve, reject) => {
    if (hops > 5) {
      reject(new Error('Too many redirects'));
      return;
    }

    const ws = fs.createWriteStream(dst);
    const req = https.get(url, { timeout: 60000, headers: { 'user-agent': 'fatigue-detection-build/1.0' } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        ws.close();
        rmQuiet(dst);
        dlFile(res.headers.location, dst, hops + 1).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        ws.close();
        rmQuiet(dst);
        reject(new Error(`HTTP ${res.statusCode}`));
        return;
      }
      res.pipe(ws);
      ws.on('finish', () => ws.close(resolve));
      ws.on('error', (err) => {
        rmQuiet(dst);
        reject(err);
      });
    });

    req.on('error', (err) => {
      ws.close();
      rmQuiet(dst);
      reject(err);
    });
    req.on('timeout', () => req.destroy(new Error('download timeout')));
  });
}

function getBuf(url) {
  return new Promise((resolve, reject) => {
    https
      .get(url, (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`HTTP ${res.statusCode}`));
          return;
        }
        const chunks = [];
        res.on('data', (d) => chunks.push(d));
        res.on('end', () => resolve(Buffer.concat(chunks)));
      })
      .on('error', reject);
  });
}
