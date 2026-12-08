#!/usr/bin/env node
// 查 tokens.css 外面有没有直接写死颜色值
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
// 黑白和暗色遮罩不随主题变，直接跳过
const neutralRe = /^rgba?\(\s*(?:0\s*,\s*0\s*,\s*0|255\s*,\s*255\s*,\s*255|10\s*,\s*10\s*,\s*11)\s*,/;

// 扫描 CSS 文本，找出未用 CSS 变量且未标 lit-ok 的硬编码颜色
export function scanLiterals(source) {
  const hits = [];
  const lines = source.split('\n');
  let inComment = false;

  for (let i = 0; i < lines.length; i++) {
    const stripped = stripComment(lines[i], inComment);
    inComment = stripped.inCmt;
    if (stripped.skip || !stripped.code) continue;

    const text = stripped.code.trim();
    const lineNo = i + 1;

    for (const match of stripped.code.matchAll(hexRe)) {
      hits.push({ line: lineNo, match: match[0], text });
    }
    for (const match of stripped.code.matchAll(rgbRe)) {
      const seg = stripped.code.slice(match.index, match.index + 40);
      if (seg.startsWith('rgba(var(') || neutralRe.test(seg)) continue;
      hits.push({ line: lineNo, match: `${seg.split(')')[0]})`, text });
    }
  }
  return hits;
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
    '.bad1 { color: #e5322d; }                       /* 应拦截：直接写的十六进制颜色 */',
    '.bad2 { box-shadow: 0 0 8px rgba(0, 113, 227, 0.4); } /* 应拦截：直接写的 rgba 颜色 */',
    '/* 注释里的 #ffffff 不算 */',
    '.ok1 { color: rgba(var(--danger-rgb), 0.42); } /* CSS 变量引用，放行 */',
    '.ok2 { background: rgba(0, 0, 0, 0.44); }      /* 中性黑，放行 */',
    '.ok3 { color: #fff; /* lit-ok: 白字测试 */ }    /* 已标 lit-ok 豁免，放行 */',
  ].join('\n');

  const hits = scanLiterals(sample);
  const lnSet = new Set(hits.map((x) => x.line));
  const pass = lnSet.has(1) && lnSet.has(2) && !lnSet.has(4) && !lnSet.has(5) && !lnSet.has(6) && hits.length === 2;

  if (pass) {
    console.log('[OK] 自检通过: 2 处违规已拦下 (#e5322d, rgba(0,113,227,.4))，变量/中性色/lit-ok 均放行');
    return 0;
  }
  console.error(`[FAIL] 自检失败: 预期命中第 1、2 行共 2 处，实际 ${JSON.stringify(hits)}`);
  return 1;
};

function doScan() {
  let bad = 0;

  for (let i = 0; i < cssFiles.length; i++) {
    const p = cssFiles[i];
    const rel = path.relative(root, p);
    if (!fs.existsSync(p)) {
      console.error(`  [FAIL] 找不到样式文件: ${rel}`);
      bad++;
      continue;
    }
    const hits = scanLiterals(fs.readFileSync(p, 'utf8'));
    for (const h of hits) {
      console.error(`  [FAIL] ${rel}:${h.line} 硬编码颜色 ${h.match} -- ${h.text}`);
      bad++;
    }
  }

  if (bad > 0) {
    console.error(`[FAIL] 共 ${bad} 处字面量颜色，请改用 tokens 变量或加 /* lit-ok: 原因 */`);
    return 1;
  }
  console.log(`  [OK] 字面量颜色检查通过 (${cssFiles.length} 个样式文件)`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(process.argv.includes('--selftest') ? doSelfTest() : doScan());
}
