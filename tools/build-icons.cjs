#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const arg = process.argv[2];
if (!arg) {
  console.error('用法: node tools/build-icons.cjs <包含 data:image/png;base64,... 的文本路径>');
  process.exit(1);
}

const raw = fs.readFileSync(arg, 'utf8');
const m = raw.match(/data:image\/png;base64,([A-Za-z0-9+/=]+)/);
if (!m) {
  console.error('文件里没找到合法的 PNG dataURL，请检查内容是否完整');
  process.exit(1);
}

const png = Buffer.from(m[1], 'base64');
const ico = mkIco(png);
const root = path.resolve(__dirname, '..');

fs.writeFileSync(path.join(root, 'app-icon.png'), png);
fs.writeFileSync(path.join(root, 'app-icon.ico'), ico);

// PNG IHDR 宽高从第 16 字节起，两个 32 位大端整数
const width = png.readUInt32BE(16);
const height = png.readUInt32BE(20);
console.log(`已写入 app-icon.png (${width}x${height}, ${png.length}B), app-icon.ico (${ico.length}B)`);

function mkIco(buf) {
  const head = Buffer.alloc(6);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(1, 4);

  const dir = Buffer.alloc(16);
  dir[0] = 0; // 规范约定 0 代表 256px
  dir[1] = 0;
  dir[2] = 0;
  dir[3] = 0;
  dir.writeUInt16LE(1, 4);
  dir.writeUInt16LE(32, 6);
  dir.writeUInt32LE(buf.length, 8);
  dir.writeUInt32LE(22, 12);

  return Buffer.concat([head, dir, buf]);
}
