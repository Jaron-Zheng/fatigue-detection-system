#!/usr/bin/env node
// 拦 tokens.css 之外手写死的颜色
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cssFiles = ['base.css', 'components.css', 'layout.css', 'motion.css'].map((f) =>
  path.join(root, 'web', 'css', f)
);

const hexRe = /#[0-9a-fA-F]{3,8}\b/g;
const rgbRe = /\brgba?\(/g;
const okRe = /lit-ok\s*:/;
// 纯黑、纯白、近黑遮罩跨主题固定，直接放行
const neutralRe = /^rgba?\(\s*(?:0\s*,\s*0\s*,\s*0|255\s*,\s*255\s*,\s*255|10\s*,\s*10\s*,\s*11)\s*,/;

export function scanLiterals(source) {
  const res = [];
  const lines = source.split('\n');
  let inCmt = false;

  for (let i = 0; i < lines.length; i++) {
    const r = stripComment(lines[i], inCmt);
    inCmt = r.inCmt;
    if (r.skip || !r.code) continue;

    const text = r.code.trim();
    const ln = i + 1;

    for (const m of r.code.matchAll(hexRe)) {
      res.push({ line: ln, match: m[0], text });
    }
    for (const m of r.code.matchAll(rgbRe)) {
      const seg = r.code.slice(m.index, m.index + 40);
      if (seg.startsWith('rgba(var(') || neutralRe.test(seg)) continue;
      res.push({ line: ln, match: `${seg.split(')')[0]})`, text });
    }
  }
  return res;
}

function stripComment(line, inCmt) {
  let cur = line;
  let skip = false;

  if (inCmt) {
    const end = cur.indexOf('*/');
    if (end < 0) return { code: '', inCmt: true, skip: false };
    if (okRe.test(cur.slice(0, end))) skip = true;
    cur = cur.slice(end + 2);
    inCmt = false;
  }

  let out = '';
  while (cur.length > 0) {
    const beg = cur.indexOf('/*');
    if (beg < 0) {
      out += cur;
      break;
    }
    out += cur.slice(0, beg);
    const end = cur.indexOf('*/', beg + 2);
    if (end < 0) {
      if (okRe.test(cur.slice(beg))) skip = true;
      inCmt = true;
      break;
    }
    if (okRe.test(cur.slice(beg, end))) skip = true;
    cur = cur.slice(end + 2);
  }
  return { code: out, inCmt, skip };
}

const doSelfTest = () => {
  const sample = [
    '.bad1 { color: #e5322d; }                       /* 应被拦截：语义色字面量 */',
    '.bad2 { box-shadow: 0 0 8px rgba(0, 113, 227, 0.4); } /* 应被拦截：强调色 RGB 复述 */',
    '/* 注释里的 #ffffff 不算 */',
    '.ok1 { color: rgba(var(--danger-rgb), 0.42); } /* 令牌引用，放行 */',
    '.ok2 { background: rgba(0, 0, 0, 0.44); }      /* 中性黑，放行 */',
    '.ok3 { color: #fff; /* lit-ok: 白字测试 */ }    /* 人工裁决，放行 */',
  ].join('\n');

  const hits = scanLiterals(sample);
  const lines = new Set(hits.map((x) => x.line));
  const ok = lines.has(1) && lines.has(2) && !lines.has(4) && !lines.has(5) && !lines.has(6) && hits.length === 2;

  if (ok) {
    console.log('✓ 自检通过：2 处违规已拦下（#e5322d、rgba(0,113,227,.4)），变量引用/中性色/lit-ok 均放行');
    return 0;
  }
  console.error(`✗ 自检失败：预期命中第 1、2 行共 2 处，实际结果 ${JSON.stringify(hits)}`);
  return 1;
};

function doScan() {
  let cnt = 0;

  cssFiles.forEach((p) => {
    const rel = path.relative(root, p);
    if (!fs.existsSync(p)) {
      console.error(`  ✗ 找不到样式文件：${rel}`);
      cnt++;
      return;
    }
    const hits = scanLiterals(fs.readFileSync(p, 'utf8'));
    for (const h of hits) {
      console.error(`  ✗ ${rel}:${h.line} 发现硬编码颜色 ${h.match} —— ${h.text}`);
      cnt++;
    }
  });

  if (cnt > 0) {
    console.error(`✗ 共发现 ${cnt} 处字面量颜色。请改用 tokens 变量，或确认与主题无关后加 /* lit-ok: 原因 */`);
    return 1;
  }
  console.log(`  ✓ 字面量颜色检查通过（${cssFiles.length} 个样式文件均未绕开设计令牌）`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(process.argv.includes('--selftest') ? doSelfTest() : doScan());
}
