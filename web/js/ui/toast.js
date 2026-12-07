import { el, $, svgUse } from '../util/dom.js';

const icons = { info: 'i', ok: '✓', warn: '!', error: '×' };

let host = null;
let curConfirm = null;

export function toast(title, msg = '', kind = 'info', ms = 3600) {
  const wrap = ensureHost();
  const item = el('div.toast', { dataset: { kind } }, [
    el('div.toast-icon', { text: icons[kind] || 'i', 'aria-hidden': 'true' }),
    el('div.toast-body', {}, [el('div.toast-title', { text: title }), msg ? el('div.toast-msg', { text: msg }) : null]),
  ]);

  wrap.appendChild(item);
  trimBox(wrap);

  const dismiss = () => {
    item.classList.add('leaving');
    setTimeout(() => item.remove(), 220);
  };
  const timer = setTimeout(dismiss, ms);
  item.addEventListener('click', () => {
    clearTimeout(timer);
    dismiss();
  });
  return item;
}

export function toastOk(title, msg, ms) {
  return toast(title, msg, 'ok', ms);
}
export function toastWarn(title, msg, ms) {
  return toast(title, msg, 'warn', ms ?? 5000);
}
export function toastError(title, msg, ms) {
  return toast(title, msg, 'error', ms ?? 7000);
}

export function toastConfirm(title, msg = '', opts = {}) {
  // 确认框一次只挂一个，新来的把旧的当取消关掉
  if (curConfirm) curConfirm(false);

  const { confirmText = '继续', cancelText = '取消', kind = 'warn', danger = false } = opts;
  const wrap = ensureHost();

  return new Promise((resolve) => {
    const btnOk = el('button.btn.btn-sm', {
      type: 'button',
      class: danger ? 'btn-danger' : 'btn-primary',
      text: confirmText,
    });
    const btnNo = el('button.btn.btn-sm.btn-secondary', { type: 'button', text: cancelText });
    const dlg = el('div.toast.toast-confirm', { dataset: { kind }, role: 'alertdialog', 'aria-label': title }, [
      el('div.toast-icon', { text: icons[kind] || '?', 'aria-hidden': 'true' }),
      el('div.toast-body', {}, [
        el('div.toast-title', { text: title }),
        msg ? el('div.toast-msg', { text: msg }) : null,
        el('div.toast-actions', {}, [btnNo, btnOk]),
      ]),
    ]);

    const handleKey = (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      finish(false);
    };

    function finish(ok) {
      if (curConfirm !== finish) return;
      curConfirm = null;
      document.removeEventListener('keydown', handleKey, true);
      dlg.classList.add('leaving');
      setTimeout(() => dlg.remove(), 220);
      resolve(ok);
    }

    curConfirm = finish;

    btnOk.addEventListener('click', (e) => {
      e.stopPropagation();
      finish(true);
    });
    btnNo.addEventListener('click', (e) => {
      e.stopPropagation();
      finish(false);
    });

    document.addEventListener('keydown', handleKey, true);
    wrap.appendChild(dlg);
    trimBox(wrap);
    // 延一帧再聚焦，入场动画刚起的时候 focus 容易拉动页面滚动
    requestAnimationFrame(() => btnOk.focus());
  });
}

export function toastAlarm(level, title, msg = '') {
  let dur = 6000;
  if (level === 'mild') dur = 5500;
  else if (level === 'moderate') dur = 7000;
  else if (level === 'severe') dur = 9000;

  const item = toast(title, msg, 'alarm', dur);
  item.dataset.level = level;
  item.setAttribute('role', 'alert');
  const iconEl = item.querySelector('.toast-icon');
  if (iconEl) iconEl.replaceChildren(svgUse('i-bell', 12));
  return item;
}

function ensureHost() {
  if (host && document.body.contains(host)) return host;
  const existing = $('.toast-host');
  if (existing) {
    host = existing;
    return host;
  }
  host = el('div.toast-host', { role: 'status', 'aria-live': 'polite' });
  document.body.appendChild(host);
  return host;
}

function trimBox(box) {
  while (box.children.length > 4) box.removeChild(box.firstChild);
}
