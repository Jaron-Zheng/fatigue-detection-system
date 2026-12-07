import { downloadFile, timestampName } from '../core/recorder.js';
import { toastOk, toastWarn } from './toast.js';

let exporting = false;

export function exportSessionJson(recorder, ctx) {
  if (!checkSamples(recorder)) return;
  const data = recorder.toJSON(ctx.lastInd, ctx.lastFusion, ctx.meta);
  downloadFile(timestampName('疲劳检测报告', 'json'), JSON.stringify(data, null, 2), 'application/json');
  toastOk('已导出 JSON', `${data.samples.length} 个采样点 · ${data.events.length} 条事件`);
}

export function exportSessionCsv(recorder) {
  if (!checkSamples(recorder)) return;
  downloadFile(timestampName('疲劳检测指标', 'csv'), recorder.toCSV(), 'text/csv;charset=utf-8');
  toastOk('已导出 CSV', '可直接用 Excel 打开绘图');
}

export async function exportReportHtml(recorder) {
  if (!checkSamples(recorder) || exporting) return;
  exporting = true;
  try {
    await doExportHtml(recorder);
  } finally {
    exporting = false;
  }
}

async function doExportHtml(recorder) {
  // 深色模式下 canvas 里的字和网格都是浅色的，先切浅色截完图再还原
  const htmlEl = document.documentElement;
  const prevTheme = htmlEl.getAttribute('data-theme');
  const flipped = prevTheme !== 'light';

  if (flipped) {
    htmlEl.setAttribute('data-theme', 'light');
    await nextPaint();
  }

  const root = document.getElementById('viewReport');
  const srcCvs = [...root.querySelectorAll('canvas')];
  let snaps;
  try {
    snaps = srcCvs.map((c) => c.toDataURL('image/png'));
  } finally {
    if (flipped) {
      if (prevTheme === null) htmlEl.removeAttribute('data-theme');
      else htmlEl.setAttribute('data-theme', prevTheme);
    }
  }

  const dup = root.cloneNode(true);
  const dstCvs = [...dup.querySelectorAll('canvas')];
  for (let i = 0; i < srcCvs.length; i++) {
    if (!dstCvs[i]) continue;
    const img = document.createElement('img');
    img.src = snaps[i];
    img.style.cssText = `width:100%;height:${srcCvs[i].offsetHeight}px;display:block;`;
    dstCvs[i].replaceWith(img);
  }

  dup.querySelectorAll('.no-print').forEach((n) => n.remove());

  const outSels = ['#sensTable', '#sensConclusion', '#replayResult', '#evalResult'];
  for (const card of [...dup.querySelectorAll('.card.pro-only')]) {
    const hasOut = outSels.some((s) => {
      const box = card.querySelector(s);
      return Boolean(box && ((box.textContent || '').trim().length > 0 || box.children.length > 0));
    });
    if (hasOut || card.querySelectorAll('.tbl tr, #rpParams tr').length > 0) continue;

    const heading = (card.querySelector('h3, .card-title')?.textContent || '专业分析').trim();
    const p = document.createElement('p');
    p.className = 't-tertiary';
    p.style.cssText = 'margin:0;padding:14px 20px;font-size:13px;';
    p.textContent = `「${heading}」本次会话未运行，无导出数据（在线页面上运行后重新导出即可包含结果）`;
    card.replaceWith(p);
  }

  const sub = dup.querySelector('#rpSubtitle');
  const cnt = recorder && recorder.samples ? recorder.samples.length : 0;
  if (sub && cnt > 0 && !sub.textContent.includes('个采样点')) {
    sub.textContent = sub.textContent.replace(/(持续\s[^·]+?)\s·/, `$1 · ${cnt} 个采样点 ·`);
  }

  const allCss = grabCss();
  const rootVars = extractLightVars(allCss);

  const clsList = document.body.className.split(/\s+/).filter((c) => c && c !== 'has-motion');
  clsList.push('pro-mode');
  const bodyCls = [...new Set(clsList)].join(' ');

  const title = document.getElementById('rpTitle')?.textContent || '疲劳检测报告';
  const html = `<!DOCTYPE html>
<html lang="zh-CN" data-theme="light">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escHtml(title)}</title>
<style>
:root{${rootVars}}
${allCss}
body{background:var(--bg,#ffffff)!important;}
#viewReport{display:block!important;max-width:1200px;margin:0 auto;padding:28px 24px 48px;}
.card{border:1px solid var(--border-card,#d5dbe3)!important;border-radius:var(--r-lg,18px);box-shadow:none!important;}
.global-nav,.subnav,.controls,.alarm-veil,.toast-host,.no-print{display:none!important;}
.view{display:block!important;}
[data-reveal]{opacity:1!important;transform:none!important;filter:none!important;}
@media print{
@page{size:A4;margin:12mm 10mm;}
body{background:#fff!important;}
#viewReport{max-width:none;padding:0;}
.card{box-shadow:none!important;border:1px solid #d5dbe3!important;break-inside:avoid;}
}
</style>
</head>
<body data-theme="light"${bodyCls ? ` class="${bodyCls}"` : ''}>
${dup.outerHTML}
</body>
</html>`;

  downloadFile(timestampName('疲劳检测报告', 'html'), html, 'text/html;charset=utf-8');
  toastOk('报告已下载', '双击文件即可在浏览器中查看，也可打印为 PDF');
}

function checkSamples(recorder) {
  if (recorder && recorder.samples && recorder.samples.length > 0) return true;
  toastWarn('暂无可导出的数据', '先完成一次检测，或用演示模式跑一遍');
  return false;
}

const lightVarNames = [
  '--bg', '--bg-elevated', '--bg-inset', '--bg-sunken', '--text', '--text-secondary',
  '--text-tertiary', '--text-quaternary', '--accent', '--accent-soft', '--separator',
  '--border-card', '--separator-soft', '--fill-quaternary', '--fill-tertiary', '--ok', '--ok-soft',
  '--warn', '--warn-soft', '--caution', '--caution-soft', '--danger', '--danger-soft',
  '--lv-awake', '--lv-mild', '--lv-moderate', '--lv-severe', '--on-lv',
  '--chart-score', '--chart-ear', '--chart-mar',
  '--sp-2', '--sp-3', '--sp-4', '--sp-5', '--sp-6', '--sp-8',
  '--r-sm', '--r-md', '--r-lg', '--r-xl',
  '--fs-hero', '--fs-title', '--fs-headline', '--fs-subhead', '--fs-body',
  '--fs-callout', '--fs-caption', '--fs-micro',
];

// 直接从样式表抠 :root 里的浅色变量，不临时改 DOM 主题，免得触发 ReportView 重绘
function extractLightVars(cssText) {
  const m = cssText.match(/(^|[\s}]):root\s*\{([^}]*)\}/);
  const block = m ? m[2] : '';
  const out = [];
  for (const name of lightVarNames) {
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const hit = block.match(new RegExp(`${esc}\\s*:\\s*([^;]+);`));
    if (hit) out.push(`${name}:${hit[1].trim()}`);
  }
  return out.join(';');
}

function grabCss() {
  let out = '';
  for (const sheet of document.styleSheets) {
    try {
      const rules = Array.from(sheet.cssRules);
      out += rules.map((r) => r.cssText).join('\n') + '\n';
    } catch {
      // 跨域样式表读不到，跳过
    }
  }
  return out;
}

function nextPaint() {
  return new Promise((done) => {
    const tid = setTimeout(done, 300);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        clearTimeout(tid);
        done();
      });
    });
  });
}

const escHtml = (s) =>
  String(s).replace(/[&<>]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;'));
