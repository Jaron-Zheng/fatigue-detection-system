import { downloadFile, timestampName } from '../core/recorder.js';
import { toastOk, toastWarn } from './toast.js';

let exporting = false;

export function exportSessionJson(recorder, ctx) {
  if (!checkSamples(recorder)) return;
  const payload = recorder.toJSON(ctx.lastInd, ctx.lastFusion, ctx.meta);
  downloadFile(timestampName('疲劳检测报告', 'json'), JSON.stringify(payload, null, 2), 'application/json');
  toastOk('已导出 JSON', `${payload.samples.length} 个采样点 · ${payload.events.length} 条事件`);
}

export function exportSessionCsv(recorder) {
  if (!checkSamples(recorder)) return;
  downloadFile(timestampName('疲劳检测指标', 'csv'), recorder.toCSV(), 'text/csv;charset=utf-8');
  toastOk('已导出 CSV', '可直接用 Excel 打开绘图');
}

/**
 * 打包单文件浅色 HTML 报告（内联样式与图表 PNG）
 * 内置防重入锁，连点不会同时导出多份
 */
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
  const root = document.getElementById('viewReport');
  if (!root) {
    toastWarn('导出失败', '未找到报告视图容器');
    return;
  }

  // 深色主题下 canvas 导出来字和网格偏浅，截 PNG 前先临时切浅色再复原
  const docEl = document.documentElement;
  const oldTheme = docEl.getAttribute('data-theme');
  const needFlip = oldTheme !== 'light';

  if (needFlip) {
    docEl.setAttribute('data-theme', 'light');
    await nextPaint();
  }

  const origCanvases = [...root.querySelectorAll('canvas')];
  const pngs = [];
  try {
    for (const canvas of origCanvases) pngs.push(canvas.toDataURL('image/png'));
  } finally {
    if (needFlip) {
      if (oldTheme === null) docEl.removeAttribute('data-theme');
      else docEl.setAttribute('data-theme', oldTheme);
    }
  }

  // 用静态 PNG 替换 live canvas，双击离线打开 HTML 无需跑脚本也能看图
  const clone = root.cloneNode(true);
  const cloneCanvases = [...clone.querySelectorAll('canvas')];
  for (let i = 0; i < origCanvases.length; i++) {
    if (!cloneCanvases[i]) continue;
    const img = document.createElement('img');
    img.src = pngs[i];
    img.style.cssText = `width:100%;height:${origCanvases[i].offsetHeight}px;display:block;`;
    cloneCanvases[i].replaceWith(img);
  }

  for (const el of clone.querySelectorAll('.no-print')) el.remove();

  // 把没跑过的专业分析空卡片折叠成一行提示，避免导出文件拖着大片空白
  const resultSels = ['#sensTable', '#sensConclusion', '#replayResult', '#evalResult'];
  for (const card of [...clone.querySelectorAll('.card.pro-only')]) {
    const filled = resultSels.some((sel) => {
      const box = card.querySelector(sel);
      return Boolean(box && ((box.textContent || '').trim().length > 0 || box.children.length > 0));
    });
    if (filled || card.querySelectorAll('.tbl tr, #rpParams tr').length > 0) continue;

    const cardTitle = (card.querySelector('h3, .card-title')?.textContent || '专业分析').trim();
    const note = document.createElement('p');
    note.className = 't-tertiary';
    note.style.cssText = 'margin:0;padding:14px 20px;font-size:13px;';
    note.textContent = `“${cardTitle}”本次会话未运行，无导出数据（在线页面上运行后重新导出即可包含结果）`;
    card.replaceWith(note);
  }

  const sub = clone.querySelector('#rpSubtitle');
  const sampleCount = recorder && recorder.samples ? recorder.samples.length : 0;
  if (sub && sampleCount > 0 && !sub.textContent.includes('个采样点')) {
    sub.textContent = sub.textContent.replace(/(持续\s[^·]+?)\s·/, `$1 · ${sampleCount} 个采样点 ·`);
  }

  const cssText = grabCss();
  const varsCss = extractLightVars(cssText);

  const classes = document.body.className.split(/\s+/).filter((c) => c && c !== 'has-motion');
  classes.push('pro-mode');
  const classAttr = [...new Set(classes)].join(' ');

  const docTitle = document.getElementById('rpTitle')?.textContent || '疲劳检测报告';
  const docHtml = `<!DOCTYPE html>
<html lang="zh-CN" data-theme="light">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escHtml(docTitle)}</title>
<style>
:root{${varsCss}}
${cssText}
body{background:var(--bg,#ffffff)!important;}
#viewReport{display:block!important;max-width:1240px;margin:0 auto;padding:28px 24px 48px;}
.card{border:1px solid var(--border-hairline,#ccd3de)!important;border-radius:var(--r-lg,20px);box-shadow:none!important;}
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
<body data-theme="light"${classAttr ? ` class="${escHtml(classAttr)}"` : ''}>
${clone.outerHTML}
</body>
</html>`;

  downloadFile(timestampName('疲劳检测报告', 'html'), docHtml, 'text/html;charset=utf-8');
  toastOk('报告已下载', '双击文件即可在浏览器中查看，也可打印为 PDF');
}

function checkSamples(recorder) {
  if (!recorder || !recorder.samples || recorder.samples.length === 0) {
    toastWarn('暂无可导出的数据', '先完成一次检测，或用演示模式跑一遍');
    return false;
  }
  return true;
}

const lightVarNames = [
  '--bg',
  '--bg-elevated',
  '--bg-inset',
  '--bg-sunken',
  '--text',
  '--text-secondary',
  '--text-tertiary',
  '--text-quaternary',
  '--accent',
  '--accent-soft',
  '--separator',
  '--border-card',
  '--border-hairline',
  '--separator-soft',
  '--sh-card',
  '--fill-quaternary',
  '--fill-tertiary',
  '--ok',
  '--ok-soft',
  '--warn',
  '--warn-soft',
  '--caution',
  '--caution-soft',
  '--danger',
  '--danger-soft',
  '--lv-awake',
  '--lv-mild',
  '--lv-moderate',
  '--lv-severe',
  '--on-lv',
  '--chart-score',
  '--chart-ear',
  '--chart-mar',
  '--sp-2',
  '--sp-3',
  '--sp-4',
  '--sp-5',
  '--sp-6',
  '--sp-8',
  '--r-sm',
  '--r-md',
  '--r-lg',
  '--r-xl',
  '--fs-hero',
  '--fs-title',
  '--fs-headline',
  '--fs-subhead',
  '--fs-body',
  '--fs-callout',
  '--fs-caption',
  '--fs-micro',
];

// 从样式表读取 :root 浅色变量写入独立 HTML，避免导出文件依赖外部 CSS 环境
function extractLightVars(cssText) {
  const match = cssText.match(/(^|[\s}]):root\s*\{([^}]*)\}/);
  const body = match ? match[2] : '';
  const pairs = [];
  for (let i = 0; i < lightVarNames.length; i++) {
    const name = lightVarNames[i];
    const safe = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const found = body.match(new RegExp(`${safe}\\s*:\\s*([^;]+);`));
    if (found) pairs.push(`${name}:${found[1].trim()}`);
  }
  return pairs.join(';');
}

function grabCss() {
  let buf = '';
  for (const sheet of document.styleSheets) {
    try {
      const rules = sheet.cssRules;
      const lines = [];
      for (let i = 0; i < rules.length; i++) lines.push(rules[i].cssText);
      buf += lines.join('\n') + '\n';
    } catch {
      // 跨域 stylesheet 读 cssRules 会抛 SecurityError，略过
    }
  }
  return buf;
}

// 等两帧让浅色主题样式与 canvas 重绘落地；后台标签页 rAF 挂起时靠 300ms 兜底
function nextPaint() {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 300);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  });
}

function escHtml(s) {
  return String(s).replace(/[&<>"']/g, (ch) => {
    if (ch === '&') return '&amp;';
    if (ch === '<') return '&lt;';
    if (ch === '>') return '&gt;';
    return ch === '"' ? '&quot;' : '&#39;';
  });
}
