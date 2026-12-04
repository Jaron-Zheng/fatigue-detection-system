const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function setupReveal(root = document) {
  const items = root.querySelectorAll('[data-reveal]');
  if (!items.length) return;

  if (reduceMotion() || !('IntersectionObserver' in window)) {
    items.forEach((el) => el.classList.add('is-inview'));
    return;
  }

  for (const group of root.querySelectorAll('[data-reveal-group]')) {
    const kids = group.querySelectorAll(':scope > [data-reveal]');
    kids.forEach((el, i) => el.style.setProperty('--i', String(i)));
  }

  const io = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add('is-inview');
        io.unobserve(entry.target);
      }
    },
    {
      rootMargin: '0px 0px -4% 0px',
      threshold: 0.01,
    }
  );

  items.forEach((el) => io.observe(el));
}

function countUp(el, duration = 1200) {
  const raw = (el.textContent || '').trim();
  const m = raw.match(/^([+-]?\d+(?:\.\d+)?)$/);
  if (!m) return;

  const target = parseFloat(m[1]);
  if (!Number.isFinite(target) || target <= 0) return;
  const goal = Math.max(0, target);
  const decimals = (m[1].split('.')[1] || '').length;

  if (el._countUpRaf) cancelAnimationFrame(el._countUpRaf);

  const start = performance.now();
  const ease = (t) => 1 - Math.pow(1 - t, 4);

  function frame(now) {
    const t = Math.min(1, (now - start) / duration);
    const v = goal * ease(t);
    el.textContent = v.toFixed(decimals);
    if (t < 1) el._countUpRaf = requestAnimationFrame(frame);
    else {
      el.textContent = goal.toFixed(decimals);
      el._countUpRaf = null;
    }
  }
  el._countUpRaf = requestAnimationFrame(frame);
}

export function runCountUp(root = document) {
  if (reduceMotion()) return;
  root.querySelectorAll('[data-countup]').forEach((el) => countUp(el));
}

function setupNavScroll() {
  const nav = document.querySelector('.global-nav');
  if (!nav) return;

  let ticking = false;
  const update = () => {
    nav.classList.toggle('is-scrolled', window.scrollY > 8);
    ticking = false;
  };

  window.addEventListener(
    'scroll',
    () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(update);
    },
    { passive: true }
  );
  update();
}

function setupStaggered(root = document) {
  const items = root.querySelectorAll('[data-staggered]');
  if (!items.length) return;

  if (reduceMotion() || !('IntersectionObserver' in window)) {
    items.forEach((el) => el.classList.add('is-inview'));
    return;
  }

  for (const group of root.querySelectorAll('[data-staggered-group]')) {
    const kids = group.querySelectorAll(':scope > [data-staggered]');
    kids.forEach((el, i) => el.style.setProperty('--i', String(i)));
  }

  const io = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add('is-inview');
        io.unobserve(entry.target);
      }
    },
    {
      rootMargin: '0px 0px -4% 0px',
      threshold: 0.02,
    }
  );

  items.forEach((el) => io.observe(el));
}

export function initMotion() {
  const html = document.documentElement;

  if (!reduceMotion()) html.classList.add('has-motion');

  setupReveal();
  setupStaggered();
  setupNavScroll();
}

export function refreshMotion(root = document) {
  setupReveal(root);
  setupStaggered(root);
}
