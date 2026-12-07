import { $, toggleClass } from '../util/dom.js';
import { CONFIG } from '../config.js';
import { toast, toastWarn } from './toast.js';

export function bindVideoControls(app) {
  const meshBtn = $('#btnMesh');
  meshBtn.addEventListener('click', () => {
    const next = !CONFIG.render.showMesh;
    CONFIG.render.showMesh = next;
    CONFIG.render.showContours = next;
    CONFIG.render.showIris = next;
    setPressed(meshBtn, next);
    $('#swMesh').checked = next;
    if (!next) app.overlay.clear();
  });

  const mirrorBtn = $('#btnMirror');
  mirrorBtn.addEventListener('click', () => {
    const next = !CONFIG.render.mirror;
    CONFIG.render.mirror = next;
    toggleClass(app.video, 'mirrored', next);
    setPressed(mirrorBtn, next);
    $('#swMirror').checked = next;
  });

  const hudBtn = $('#btnHud');
  hudBtn.addEventListener('click', () => {
    const vis = !CONFIG.render.showMetricsHud;
    CONFIG.render.showMetricsHud = vis;
    $('#hud').style.opacity = vis ? '1' : '0';
    setPressed(hudBtn, vis);
  });

  $('#btnFullscreen').addEventListener('click', () => doFullscreen(app));

  $('#btnMute').addEventListener('click', () => {
    const isMuted = !app.alarm.muted;
    app.alarm.setMuted(isMuted);
    syncMute(app);
    toast(isMuted ? '已静音' : '已恢复声音', isMuted ? '视觉报警仍然有效' : '', 'info', 2000);
  });

  syncMute(app);
}

function setPressed(btn, active) {
  toggleClass(btn, 'is-on', active);
  btn.setAttribute('aria-pressed', String(active));
}

function syncMute(app) {
  const isMuted = app.alarm.muted;
  const muteBtn = $('#btnMute');
  $('#muteIcon').setAttribute('href', isMuted ? '#i-mute' : '#i-sound');
  toggleClass(muteBtn, 'is-off', isMuted);
  muteBtn.setAttribute('aria-pressed', String(isMuted));
  const label = isMuted ? '报警声音：已关闭，点击开启' : '报警声音：开启，点击关闭';
  muteBtn.setAttribute('title', label);
  muteBtn.setAttribute('aria-label', label);
}

async function doFullscreen(app) {
  try {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
    } else {
      await $('#stage').requestFullscreen();
    }
  } catch (err) {
    const msg = err && err.message ? err.message : err;
    toastWarn('全屏切换失败', String(msg));
    return;
  }
  // 切全屏后容器宽高要晃一下才稳，稍等 120ms 再重画
  setTimeout(() => app.presenter.redrawAfterResize(), 120);
}
