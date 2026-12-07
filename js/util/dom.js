export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function el(tag, attrs = {}, children = []) {
  let t = tag;
  let id = null;
  const m = t.match(/#([\w-]+)/);
  if (m) {
    id = m[1];
    t = t.replace(m[0], '');
  }
  const segs = t.split('.');
  const dom = document.createElement(segs.shift() || 'div');
  if (id) dom.id = id;
  const cls = segs.filter(Boolean);
  if (cls.length) dom.className = cls.join(' ');

  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') dom.className = [dom.className, v].filter(Boolean).join(' ');
    else if (k === 'style' && typeof v === 'object') Object.assign(dom.style, v);
    else if (k === 'text') dom.textContent = v;
    else if (k === 'html') dom.textContent = String(v); // 故意走 textContent，别改成 innerHTML
    else if (k.startsWith('on') && typeof v === 'function') dom.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'dataset' && typeof v === 'object') Object.assign(dom.dataset, v);
    else dom.setAttribute(k, v === true ? '' : String(v));
  }

  const list = Array.isArray(children) ? children : [children];
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (c == null || c === false) continue;
    dom.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  }
  return dom;
}

export function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
  return node;
}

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

// 必须转成 bool，传 undefined 会被 classList.toggle 当成反选
export function toggleClass(node, cls, on) {
  if (!node) return;
  node.classList.toggle(cls, !!on);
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
  const u = document.createElementNS(SVG_NS, 'use');
  // 兼容老版 Firefox
  u.setAttributeNS(XLINK_NS, 'xlink:href', `#${symbolId}`);
  u.setAttribute('href', `#${symbolId}`);
  svg.appendChild(u);
  return svg;
}

export function svgIcon(iconId) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  const u = document.createElementNS(SVG_NS, 'use');
  u.setAttribute('href', `#${iconId}`);
  svg.appendChild(u);
  return svg;
}

export function fitCanvas(canvas, cssW = null, cssH = null) {
  // 3x 屏渲染开销翻倍但肉眼看不出差异，封顶 2.5
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  const r = canvas.getBoundingClientRect();
  const w = Math.max(1, Math.round(cssW ?? r.width));
  const h = Math.max(1, Math.round(cssH ?? r.height));
  const pw = Math.round(w * dpr);
  const ph = Math.round(h * dpr);
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw;
    canvas.height = ph;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h, dpr };
}

export function cssVar(name, fallback = '#000') {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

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
