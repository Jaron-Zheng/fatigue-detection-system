const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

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
  for (const el of root.querySelectorAll('[data-countup]')) {
    rollNum(el);
  }
}

function watchReveal(root, itemAttr, groupAttr, threshold) {
  const list = root.querySelectorAll(`[${itemAttr}]`);
  if (!list.length) return;

  if (reduced() || !('IntersectionObserver' in window)) {
    list.forEach((el) => el.classList.add('is-inview'));
    return;
  }

  for (const grp of root.querySelectorAll(`[${groupAttr}]`)) {
    grp.querySelectorAll(`:scope > [${itemAttr}]`).forEach((child, idx) => {
      child.style.setProperty('--i', String(idx));
    });
  }

  const io = new IntersectionObserver(
    (entries) => {
      for (const hit of entries) {
        if (hit.isIntersecting) {
          hit.target.classList.add('is-inview');
          io.unobserve(hit.target);
        }
      }
    },
    { rootMargin: '0px 0px -4% 0px', threshold }
  );

  for (let i = 0; i < list.length; i++) io.observe(list[i]);
}

function rollNum(node, dur = 1200) {
  const raw = (node.textContent || '').trim();
  const m = raw.match(/^([+-]?\d+(?:\.\d+)?)$/);
  if (!m) return;

  const target = parseFloat(m[1]);
  if (!Number.isFinite(target) || target <= 0) return;

  const end = Math.max(0, target);
  const dot = m[1].indexOf('.');
  const dec = dot >= 0 ? m[1].length - dot - 1 : 0;

  if (node._countRafId) cancelAnimationFrame(node._countRafId);

  const t0 = performance.now();
  function tick(now) {
    const p = Math.min(1, (now - t0) / dur);
    if (p < 1) {
      const k = 1 - Math.pow(1 - p, 4);
      node.textContent = (end * k).toFixed(dec);
      node._countRafId = requestAnimationFrame(tick);
    } else {
      node.textContent = end.toFixed(dec);
      node._countRafId = null;
    }
  }

  node._countRafId = requestAnimationFrame(tick);
}

function bindNav() {
  const nav = document.querySelector('.global-nav');
  if (!nav) return;

  let queued = false;
  function sync() {
    nav.classList.toggle('is-scrolled', window.scrollY > 8);
    queued = false;
  }

  window.addEventListener(
    'scroll',
    () => {
      if (!queued) {
        queued = true;
        requestAnimationFrame(sync);
      }
    },
    { passive: true }
  );
  sync();
}
