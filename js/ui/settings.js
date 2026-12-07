import { CONFIG, saveUserConfig, resetConfig } from '../config.js';
import { el, clear, $ } from '../util/dom.js';
import { INDICATOR_META } from '../core/fusion.js';
import { toastOk } from './toast.js';

const thresholdDefs = [
  ['event.microsleepMs', '微睡眠判定时长', 300, 1200, 50, ' 毫秒'],
  ['event.criticalClosureMs', '危险闭眼时长', 1000, 4000, 100, ' 毫秒'],
  ['event.yawnMinMs', '哈欠最短持续', 600, 3000, 100, ' 毫秒'],
  ['event.nodPitchVelDegPerSec', '点头角速度阈值', 25, 120, 5, '°/秒'],
  ['event.headDeviationDeg', '视线偏离角度', 10, 50, 1, '°'],
  ['calibration.earCloseRatio', '闭眼阈值系数', 0.55, 0.9, 0.01, '× 基线'],
  ['fusion.emaAlpha', 'EMA 平滑系数', 0.03, 0.5, 0.01, ''],
  ['fusion.hysteresis', '等级滞回带宽', 0, 15, 1, ' 分'],
];

const windowDefs = [
  ['window.perclosSec', 'PERCLOS 窗口', 15, 120, 5, ' 秒'],
  ['window.rateSec', '频率统计窗口', 20, 180, 10, ' 秒'],
  ['window.waveSec', '波形显示窗口', 10, 60, 5, ' 秒'],
  ['calibration.durationSec', '标定时长', 3, 20, 1, ' 秒'],
];

let simOn = false;

export class SettingsPanel {
  constructor(hooks = {}) {
    this.hooks = hooks;
    this.sheet = $('#sheet');
    this.backdrop = $('#sheetBackdrop');
    this.open = false;
    this._lastFocus = null;
    this._build();
    this._bindEvents();
    this._bindSwipe();
  }

  _build() {
    const box = $('#weightSliders');
    clear(box);
    this.weightInputs = {};

    Object.keys(CONFIG.fusion.weights).forEach((k) => {
      const info = INDICATOR_META[k];
      const v0 = CONFIG.fusion.weights[k];
      const valEl = el('span.slider-value', { text: v0.toFixed(2) });
      const inp = el('input.slider', {
        type: 'range',
        min: '0',
        max: '0.6',
        step: '0.01',
        value: String(v0),
        'aria-label': `${info.label} 权重`,
      });
      syncTrack(inp);

      inp.addEventListener('input', () => {
        const v = Number(inp.value);
        CONFIG.fusion.weights[k] = v;
        valEl.textContent = v.toFixed(2);
        syncTrack(inp);
        this._updateSum();
      });

      box.appendChild(
        el('div.slider-row', { title: info.desc }, [el('span.slider-label', { text: info.label }), valEl, inp])
      );
      this.weightInputs[k] = { input: inp, valueEl: valEl };
    });

    this.weightSumEl = el('div.t-caption', { style: { marginTop: '4px' } });
    box.appendChild(this.weightSumEl);
    this._updateSum();

    this.thresholdInputs = this._makeSliders($('#thresholdSliders'), thresholdDefs);
    this.windowInputs = this._makeSliders($('#windowSliders'), windowDefs, () => {
      if (this.hooks.onWindowChange) this.hooks.onWindowChange();
    });
  }

  _syncSwitches() {
    $('#swAlarm').checked = CONFIG.alarm.enabled;
    $('#swSpeech').checked = CONFIG.alarm.speechEnabled;
    $('#swMesh').checked = CONFIG.render.showMesh;
    $('#swMirror').checked = CONFIG.render.mirror;
    if (this.swSimulate) this.swSimulate.checked = false;
    simOn = false;

    const btns = $('#segDelegate').querySelectorAll('button');
    for (let i = 0; i < btns.length; i++) {
      btns[i].setAttribute('aria-selected', String(btns[i].dataset.v === CONFIG.capture.delegate));
    }
  }

  setCameras(devices, currentId) {
    // 代码直接改 .checked 不走 change，顺手对齐一下
    if (this.swSimulate) simOn = this.swSimulate.checked;
    clear(this.selCamera);

    if (!devices.length) {
      const msg = simOn ? '演示模式下不使用摄像头' : '未检测到摄像头，请检查连接与权限';
      this.selCamera.appendChild(el('option', { value: '', text: msg }));
      return;
    }

    devices.forEach((cam, idx) => {
      this.selCamera.appendChild(
        el('option', { value: cam.deviceId, text: cam.label || `摄像头 ${idx + 1}` })
      );
    });
    if (currentId) this.selCamera.value = currentId;
  }

  show() {
    this._lastFocus = document.activeElement;
    this.open = true;
    this.sheet.classList.add('open');
    this.sheet.classList.add('was-open');
    this.backdrop.classList.add('open');
    this.backdrop.classList.add('was-open');
    this.sheet.setAttribute('aria-hidden', 'false');

    const first = this.sheet.querySelector('button, input, select');
    if (first) first.focus();
  }

  hide() {
    this.open = false;
    this.sheet.classList.remove('open');
    this.backdrop.classList.remove('open');
    this.sheet.setAttribute('aria-hidden', 'true');
    if (this._lastFocus && this._lastFocus.focus) this._lastFocus.focus();
  }

  _makeSliders(box, items, cb) {
    clear(box);
    const map = {};

    for (const item of items) {
      const [path, label, lo, hi, step, unit] = item;
      const cur = getByPath(CONFIG, path);
      const digits = step < 1 ? 2 : 0;
      const valEl = el('span.slider-value', { text: `${Number(cur).toFixed(digits)}${unit}` });
      const inp = el('input.slider', {
        type: 'range',
        min: String(lo),
        max: String(hi),
        step: String(step),
        value: String(cur),
        'aria-label': label,
      });
      syncTrack(inp);

      inp.addEventListener('input', () => {
        const v = Number(inp.value);
        setByPath(CONFIG, path, v);
        valEl.textContent = `${v.toFixed(digits)}${unit}`;
        syncTrack(inp);
        if (cb) cb();
      });

      box.appendChild(el('div.slider-row', {}, [el('span.slider-label', { text: label }), valEl, inp]));
      map[path] = { input: inp, valueEl: valEl, unit, digits };
    }

    return map;
  }

  _updateSum() {
    const vals = Object.values(CONFIG.fusion.weights);
    let sum = 0;
    for (let i = 0; i < vals.length; i++) sum += vals[i];
    this.weightSumEl.textContent = `权重合计 ${sum.toFixed(2)}，计算时会自动归一化（各项 ÷ 合计）。`;
  }

  _bindEvents() {
    const hooks = this.hooks;

    $('#btnSettings').addEventListener('click', () => this.show());
    $('#btnCloseSheet').addEventListener('click', () => this.hide());
    this.backdrop.addEventListener('click', () => this.hide());

    if (this._onKey) document.removeEventListener('keydown', this._onKey);
    this._onKey = (e) => {
      if (!this.open) return;
      if (e.key === 'Escape') {
        this.hide();
        return;
      }
      if (e.key !== 'Tab') return;

      const sel =
        'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';
      const arr = Array.from(this.sheet.querySelectorAll(sel)).filter(
        (n) => !n.hidden && n.getClientRects().length > 0
      );
      if (!arr.length) return;

      const first = arr[0];
      const last = arr[arr.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', this._onKey);

    const swAlarm = $('#swAlarm');
    swAlarm.checked = CONFIG.alarm.enabled;
    swAlarm.addEventListener('change', () => {
      CONFIG.alarm.enabled = swAlarm.checked;
    });

    const swSpeech = $('#swSpeech');
    swSpeech.checked = CONFIG.alarm.speechEnabled;
    swSpeech.addEventListener('change', () => {
      CONFIG.alarm.speechEnabled = swSpeech.checked;
    });

    this.btnTestAlarm = $('#btnTestAlarm');
    this.btnTestAlarm.setAttribute('aria-expanded', 'false');
    this.btnTestAlarm.addEventListener('click', () => this._toggleTestMenu());

    const swMesh = $('#swMesh');
    swMesh.checked = CONFIG.render.showMesh;
    swMesh.addEventListener('change', () => {
      const on = swMesh.checked;
      CONFIG.render.showMesh = on;
      CONFIG.render.showContours = on;
      CONFIG.render.showIris = on;
      if (hooks.onRenderChange) hooks.onRenderChange();
    });

    const swMirror = $('#swMirror');
    swMirror.checked = CONFIG.render.mirror;
    swMirror.addEventListener('change', () => {
      CONFIG.render.mirror = swMirror.checked;
      if (hooks.onRenderChange) hooks.onRenderChange();
    });

    this.selCamera = $('#selCamera');
    this.selCamera.addEventListener('change', () => {
      if (hooks.onCameraChange) hooks.onCameraChange(this.selCamera.value);
    });

    const segBtns = $('#segDelegate').querySelectorAll('button');
    segBtns.forEach((btn) => {
      btn.setAttribute('aria-selected', String(btn.dataset.v === CONFIG.capture.delegate));
      btn.addEventListener('click', () => {
        for (const b of segBtns) b.setAttribute('aria-selected', 'false');
        btn.setAttribute('aria-selected', 'true');
        CONFIG.capture.delegate = btn.dataset.v;
        if (hooks.onDelegateChange) hooks.onDelegateChange(btn.dataset.v);
      });
    });

    const swSim = $('#swSimulate');
    swSim.addEventListener('change', () => {
      simOn = swSim.checked;
      if (hooks.onSimulateChange) hooks.onSimulateChange(swSim.checked);
    });
    this.swSimulate = swSim;

    $('#btnSaveCfg').addEventListener('click', () => {
      saveUserConfig();
      toastOk('参数已保存', '下次打开系统会自动沿用当前设置');
      this.hide();
    });

    $('#btnResetCfg').addEventListener('click', () => {
      resetConfig();
      this._build();
      this._syncSwitches();
      if (hooks.onWindowChange) hooks.onWindowChange();
      if (hooks.onRenderChange) hooks.onRenderChange();
      toastOk('已恢复默认参数');
    });
  }

  _toggleTestMenu() {
    if (this._testMenu) {
      this._hideTestMenu();
      return;
    }

    const btn = this.btnTestAlarm;
    if (!btn.parentElement.classList.contains('js-alarm-test-group')) {
      const wrap = el('span.js-alarm-test-group', {
        style: { display: 'inline-flex', alignItems: 'center', gap: '6px' },
      });
      btn.after(wrap);
      wrap.appendChild(btn);
      this._testWrap = wrap;
    }

    const levels = [
      ['mild', '轻度'],
      ['moderate', '中度'],
      ['severe', '重度'],
    ];
    const items = levels.map(([lv, txt]) =>
      el('button.btn.btn-secondary.btn-sm', {
        type: 'button',
        text: txt,
        'aria-label': `试听${txt}疲劳提醒声`,
        onclick: () => {
          this._hideTestMenu();
          if (this.hooks.onTestAlarm) this.hooks.onTestAlarm(lv);
        },
      })
    );
    const menu = el('span', { style: { display: 'inline-flex', gap: '4px' } }, items);

    this._testWrap.appendChild(menu);
    this._testMenu = menu;
    btn.setAttribute('aria-expanded', 'true');
    this._testTimer = setTimeout(() => this._hideTestMenu(), 5000);
  }

  _hideTestMenu() {
    clearTimeout(this._testTimer);
    this._testTimer = null;
    if (this._testMenu) {
      this._testMenu.remove();
      this._testMenu = null;
    }
    if (this.btnTestAlarm) this.btnTestAlarm.setAttribute('aria-expanded', 'false');
  }

  _bindSwipe() {
    let x0 = 0;
    let x1 = 0;
    let dragging = false;

    const onStart = (e) => {
      // 滚到顶才允许右滑关，不然和上下滚动打架
      if (this.sheet.querySelector('.sheet-body').scrollTop > 0) return;
      dragging = true;
      x0 = e.touches[0].clientX;
      x1 = x0;
      this.sheet.style.transition = 'none';
    };

    const onMove = (e) => {
      if (!dragging) return;
      x1 = e.touches[0].clientX;
      const dx = Math.max(0, x1 - x0);
      this.sheet.style.transform = `translateX(${dx}px)`;
      this.backdrop.style.opacity = String(1 - Math.min(1, dx / 200) * 0.5);
    };

    const onEnd = () => {
      if (!dragging) return;
      dragging = false;
      const dx = x1 - x0;
      this.sheet.style.transition = '';
      this.backdrop.style.opacity = '';
      if (dx > 80) {
        this.hide();
      } else {
        this.sheet.style.transform = '';
      }
    };

    this.sheet.addEventListener('touchstart', onStart, { passive: true });
    this.sheet.addEventListener('touchmove', onMove, { passive: true });
    this.sheet.addEventListener('touchend', onEnd);
  }
}

function syncTrack(inp) {
  const lo = Number(inp.min);
  const hi = Number(inp.max);
  const pct = hi > lo ? ((Number(inp.value) - lo) / (hi - lo)) * 100 : 0;
  inp.style.setProperty('--pct', `${pct.toFixed(1)}%`);
}

function getByPath(obj, path) {
  const ks = path.split('.');
  let cur = obj;
  let i = 0;
  while (i < ks.length) {
    if (!cur) return undefined;
    cur = cur[ks[i++]];
  }
  return cur;
}

function setByPath(obj, path, val) {
  const ks = path.split('.');
  let cur = obj;
  for (let i = 0; i < ks.length - 1; i++) {
    if (!cur || typeof cur !== 'object') return;
    cur = cur[ks[i]];
  }
  if (cur && typeof cur === 'object') cur[ks[ks.length - 1]] = val;
}
