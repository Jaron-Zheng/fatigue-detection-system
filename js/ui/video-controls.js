import { $, toggleClass } from '../util/dom.js';
import { CONFIG } from '../config.js';
import { toast, toastWarn } from './toast.js';

export function bindVideoControls(app) {
  $('#btnMesh').addEventListener('click', () => {
    const on = !CONFIG.render.showMesh;
    CONFIG.render.showMesh = on;
    CONFIG.render.showContours = on;
    CONFIG.render.showIris = on;
    setPressed($('#btnMesh'), on);
    $('#swMesh').checked = on;
    if (!on) app.overlay.clear();
  });

  $('#btnMirror').addEventListener('click', () => {
    const on = !CONFIG.render.mirror;
    CONFIG.render.mirror = on;
    toggleClass(app.video, 'mirrored', on);
    setPressed($('#btnMirror'), on);
    $('#swMirror').checked = on;
  });

  $('#btnHud').addEventListener('click', () => {
    const show = !CONFIG.render.showMetricsHud;
    CONFIG.render.showMetricsHud = show;
    $('#hud').style.opacity = show ? '1' : '0';
    setPressed($('#btnHud'), show);
  });

  $('#btnFullscreen').addEventListener('click', () => doFullscreen(app));

  $('#btnMute').addEventListener('click', () => {
    const muted = !app.alarm.muted;
    app.alarm.setMuted(muted);
    syncMute(app);
    if (muted) {
      toast('已静音', '视觉报警仍然有效', 'info', 2000);
    } else {
      toast('已恢复声音', '', 'info', 2000);
    }
  });

  syncMute(app);
}

function setPressed(el, on) {
  toggleClass(el, 'is-on', on);
  el.setAttribute('aria-pressed', String(on));
}

function syncMute(app) {
  const muted = app.alarm.muted;
  const btn = $('#btnMute');
  $('#muteIcon').setAttribute('href', muted ? '#i-mute' : '#i-sound');
  toggleClass(btn, 'is-off', muted);
  btn.setAttribute('aria-pressed', String(muted));
  const tip = muted ? '报警声音：已关闭，点击开启' : '报警声音：开启，点击关闭';
  btn.setAttribute('title', tip);
  btn.setAttribute('aria-label', tip);
}

async function doFullscreen(app) {
  try {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
    } else {
      await $('#stage').requestFullscreen();
    }
  } catch (e) {
    toastWarn('全屏切换失败', String((e && e.message) || e));
    return;
  }
  // 进出全屏容器尺寸会抖一下，缓一拍再重绘
  setTimeout(() => app.presenter.redrawAfterResize(), 120);
}
