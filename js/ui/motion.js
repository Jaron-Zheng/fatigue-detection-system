// 页面滚动进场、数字递增和顶栏滚动状态，系统开了减少动态效果时直接跳过
function reduced() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function initMotion() {
  if (!reduced()) document.documentElement.classList.add('has-motion');
  watchReveal(document, 'data-reveal', 'data-reveal-group', 0.01);
  watchReveal(document, 'data-staggered', 'data-staggered-group', 0.02);
  bindNav();
}

export function refreshMotion(root = document) {
  watchReveal(root, 'data-reveal', 'data-reveal-group', 0.01);
  watchReveal(root, 'data-staggered', 'data-staggered-group', 0.02);
}

export function runCountUp(root = document) {
  if (reduced()) return;
  root.querySelectorAll('[data-countup]').forEach((node) => {
    rollNum(node);
  });
}

function watchReveal(root, itemAttr, groupAttr, threshold) {
  const nodes = root.querySelectorAll(`[${itemAttr}]`);
  if (!nodes.length) return;

  if (reduced() || !('IntersectionObserver' in window)) {
    for (const n of nodes) n.classList.add('is-inview');
    return;
  }

  for (const grp of root.querySelectorAll(`[${groupAttr}]`)) {
    const kids = grp.querySelectorAll(`:scope > [${itemAttr}]`);
    for (let i = 0; i < kids.length; i++) {
      kids[i].style.setProperty('--i', String(i));
    }
  }

  const obs = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add('is-inview');
        obs.unobserve(entry.target);
      }
    },
    { rootMargin: '0px 0px -4% 0px', threshold }
  );

  for (const n of nodes) obs.observe(n);
}

function rollNum(node, dur = 1200) {
  const txt = (node.textContent || '').trim();
  const match = txt.match(/^([+-]?\d+(?:\.\d+)?)$/);
  if (!match) return;

  const val = parseFloat(match[1]);
  if (!Number.isFinite(val) || val <= 0) return;

  const end = Math.max(0, val);
  const dotIdx = match[1].indexOf('.');
  const places = dotIdx >= 0 ? match[1].length - dotIdx - 1 : 0;

  if (node._countRafId) cancelAnimationFrame(node._countRafId);

  const start = performance.now();
  function tick(now) {
    const t = Math.min(1, (now - start) / dur);
    if (t >= 1) {
      node.textContent = end.toFixed(places);
      node._countRafId = null;
      return;
    }
    const eased = 1 - Math.pow(1 - t, 4);
    node.textContent = (end * eased).toFixed(places);
    node._countRafId = requestAnimationFrame(tick);
  }

  node._countRafId = requestAnimationFrame(tick);
}

function bindNav() {
  const bar = document.querySelector('.global-nav');
  if (!bar) return;

  let pending = false;
  function sync() {
    bar.classList.toggle('is-scrolled', window.scrollY > 8);
    pending = false;
  }

  window.addEventListener(
    'scroll',
    () => {
      if (pending) return;
      pending = true;
      requestAnimationFrame(sync);
    },
    { passive: true }
  );
  sync();
}
