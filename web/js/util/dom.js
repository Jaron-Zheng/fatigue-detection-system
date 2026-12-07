export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

/**
 * 简易 DOM 节点构造器
 * 支持 'div#id.a.b' 简写，以及 text/style/dataset/on* 属性
 */
export function el(tag, attrs = {}, children = []) {
  let raw = tag;
  let idVal = null;
  const hit = raw.match(/#([\w-]+)/);
  if (hit) {
    idVal = hit[1];
    raw = raw.replace(hit[0], '');
  }
  const parts = raw.split('.');
  const node = document.createElement(parts.shift() || 'div');
  if (idVal) node.id = idVal;
  const cls = parts.filter(Boolean);
  if (cls.length > 0) node.className = cls.join(' ');

  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = [node.className, v].filter(Boolean).join(' ');
    else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
    else if (k === 'text') node.textContent = v;
    else if (k === 'html')
      node.textContent = String(v); // 有意用 textContent 防 XSS，别改成 innerHTML
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'dataset' && typeof v === 'object') Object.assign(node.dataset, v);
    else node.setAttribute(k, v === true ? '' : String(v));
  }

  const kids = Array.isArray(children) ? children : [children];
  for (const ch of kids) {
    if (ch == null || ch === false) continue;
    const childNode = typeof ch === 'string' || typeof ch === 'number' ? document.createTextNode(String(ch)) : ch;
    node.appendChild(childNode);
  }
  return node;
}

export function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
  return node;
}

// 下面三个 setter 在节点上缓存上次写入的值，值没变就跳过 DOM 写操作
export function setText(node, value) {
  if (!node) return;
  const s = String(value);
  if (node.__lastText === s) return;
  node.textContent = s;
  node.__lastText = s;
}

export function setAttr(node, name, value) {
  if (!node) return;
  const k = '__attr_' + name;
  const v = value == null ? null : String(value);
  if (node[k] === v) return;
  node[k] = v;
  if (v === null) node.removeAttribute(name);
  else node.setAttribute(name, v);
}

export function setStyle(node, prop, value) {
  if (!node) return;
  const k = '__style_' + prop;
  const v = String(value);
  if (node[k] === v) return;
  node[k] = v;
  node.style.setProperty(prop, v);
}

// 强转布尔，传 undefined 时 classList.toggle 会变成切换而不是关闭
export function toggleClass(node, cls, on) {
  if (!node) return;
  node.classList.toggle(cls, Boolean(on));
}

const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export const escapeHtml = (raw) => String(raw).replace(/[&<>"']/g, (ch) => ENTITIES[ch]);

const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';

export function svgUse(symbolId, size = 13) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const useEl = document.createElementNS(SVG_NS, 'use');
  // 兼容老版 Firefox
  useEl.setAttributeNS(XLINK_NS, 'xlink:href', `#${symbolId}`);
  useEl.setAttribute('href', `#${symbolId}`);
  svg.appendChild(useEl);
  return svg;
}

export function svgIcon(iconId) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  const useEl = document.createElementNS(SVG_NS, 'use');
  useEl.setAttribute('href', `#${iconId}`);
  svg.appendChild(useEl);
  return svg;
}

// 按容器 CSS 尺寸和 DPR 同步画布像素缓冲，同时重置变换矩阵
export function fitCanvas(canvas, cssW = null, cssH = null) {
  // 高分屏超过 2.5 倍像素量涨得快，看着差不多，在这封顶
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(1, Math.round(cssW != null ? cssW : rect.width));
  const h = Math.max(1, Math.round(cssH != null ? cssH : rect.height));
  const pixelW = Math.round(w * dpr);
  const pixelH = Math.round(h * dpr);
  if (canvas.width !== pixelW || canvas.height !== pixelH) {
    canvas.width = pixelW;
    canvas.height = pixelH;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h, dpr };
}

export function cssVar(name, fallback = '#000') {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

/** 首尾各触发一次的节流，resize 停下后能补吃最后一遍尺寸 */
export function throttle(fn, ms = 120) {
  let last = 0;
  let timer = null;
  return function (...args) {
    const now = Date.now();
    const left = ms - (now - last);
    if (left <= 0) {
      last = now;
      fn.apply(this, args);
    } else if (!timer) {
      timer = setTimeout(() => {
        last = Date.now();
        timer = null;
        fn.apply(this, args);
      }, left);
    }
  };
}
