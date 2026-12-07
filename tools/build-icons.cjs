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

// IHDR 宽高在 16、20 字节处（大端）
const w = png.readUInt32BE(16);
const h = png.readUInt32BE(20);
console.log(`已生成 app-icon.png (${w}x${h}, ${png.length}B) 与 app-icon.ico (${ico.length}B)`);

function mkIco(buf) {
  const hdr = Buffer.alloc(6);
  hdr.writeUInt16LE(0, 0);
  hdr.writeUInt16LE(1, 2);
  hdr.writeUInt16LE(1, 4);

  const ent = Buffer.alloc(16);
  ent[0] = 0; // ICO 规范里 0 表示 256px
  ent[1] = 0;
  ent[2] = 0;
  ent[3] = 0;
  ent.writeUInt16LE(1, 4);
  ent.writeUInt16LE(32, 6);
  ent.writeUInt32LE(buf.length, 8);
  ent.writeUInt32LE(22, 12);

  return Buffer.concat([hdr, ent, buf]);
}
