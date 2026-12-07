import { el, $, svgUse } from '../util/dom.js';

const icons = { info: 'i', ok: '✓', warn: '!', error: '×' };

let host = null;
let curConfirm = null;

export function toast(title, msg = '', kind = 'info', ms = 3600) {
  const box = ensureHost();
  const node = el('div.toast', { dataset: { kind } }, [
    el('div.toast-icon', { text: icons[kind] || 'i', 'aria-hidden': 'true' }),
    el('div.toast-body', {}, [
      el('div.toast-title', { text: title }),
      msg ? el('div.toast-msg', { text: msg }) : null,
    ]),
  ]);

  box.appendChild(node);
  trimBox(box);

  function close() {
    node.classList.add('leaving');
    setTimeout(() => node.remove(), 220);
  }
  const tid = setTimeout(close, ms);
  node.addEventListener('click', () => {
    clearTimeout(tid);
    close();
  });
  return node;
}

export const toastOk = (title, msg, ms) => toast(title, msg, 'ok', ms);
export const toastWarn = (title, msg, ms) => toast(title, msg, 'warn', ms ?? 5000);
export const toastError = (title, msg, ms) => toast(title, msg, 'error', ms ?? 7000);

export function toastConfirm(title, msg = '', opts = {}) {
  // 同时只留一个确认框，后弹的直接把前一个取消掉
  if (curConfirm) curConfirm(false);

  const { confirmText = '继续', cancelText = '取消', kind = 'warn', danger = false } = opts;
  const box = ensureHost();

  return new Promise((resolve) => {
    const okBtn = el('button.btn.btn-sm', {
      type: 'button',
      class: danger ? 'btn-danger' : 'btn-primary',
      text: confirmText,
    });
    const noBtn = el('button.btn.btn-sm.btn-secondary', { type: 'button', text: cancelText });
    const card = el(
      'div.toast.toast-confirm',
      { dataset: { kind }, role: 'alertdialog', 'aria-label': title },
      [
        el('div.toast-icon', { text: icons[kind] || '?', 'aria-hidden': 'true' }),
        el('div.toast-body', {}, [
          el('div.toast-title', { text: title }),
          msg ? el('div.toast-msg', { text: msg }) : null,
          el('div.toast-actions', {}, [noBtn, okBtn]),
        ]),
      ]
    );

    function onKey(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        done(false);
      }
    }

    const done = (ok) => {
      if (curConfirm !== done) return;
      curConfirm = null;
      document.removeEventListener('keydown', onKey, true);
      card.classList.add('leaving');
      setTimeout(() => card.remove(), 220);
      resolve(ok);
    };

    curConfirm = done;

    okBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      done(true);
    });
    noBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      done(false);
    });

    document.addEventListener('keydown', onKey, true);
    box.appendChild(card);
    trimBox(box);
    // 下一帧再 focus，不然动画刚开始容易带页面滚一下
    requestAnimationFrame(() => okBtn.focus());
  });
}

export function toastAlarm(level, title, msg = '') {
  const hold = { mild: 5500, moderate: 7000, severe: 9000 }[level] || 6000;
  const node = toast(title, msg, 'alarm', hold);
  node.dataset.level = level;
  node.setAttribute('role', 'alert');
  const ic = node.querySelector('.toast-icon');
  if (ic) ic.replaceChildren(svgUse('i-bell', 12));
  return node;
}

function ensureHost() {
  if (host && document.body.contains(host)) return host;
  host = $('.toast-host');
  if (!host) {
    host = el('div.toast-host', { role: 'status', 'aria-live': 'polite' });
    document.body.appendChild(host);
  }
  return host;
}

function trimBox(box) {
  while (box.children.length > 4) box.removeChild(box.firstChild);
}
