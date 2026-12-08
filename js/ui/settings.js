// 右侧设置抽屉：报警开关、摄像头切换、演示模式与专业参数滑块
import { CONFIG, saveUserConfig, resetConfig } from '../config.js';
import { el, clear, $ } from '../util/dom.js';
import { INDICATOR_META } from '../core/fusion.js';
import { toast, toastOk } from './toast.js';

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
    this._dirty = false;
    this._dirtyHintShown = false;
    this._build();
    this._bindEvents();
    this._bindSwipe();
  }

  _build() {
    const wrap = $('#weightSliders');
    clear(wrap);
    this.weightInputs = {};

    for (const key of Object.keys(CONFIG.fusion.weights)) {
      const meta = INDICATOR_META[key];
      const initVal = CONFIG.fusion.weights[key];
      const numEl = el('span.slider-value', { text: initVal.toFixed(2) });
      const range = el('input.slider', {
        type: 'range',
        min: '0',
        max: '0.6',
        step: '0.01',
        value: String(initVal),
        'aria-label': `${meta.label} 权重`,
      });
      syncTrack(range);

      range.addEventListener('input', () => {
        const num = Number(range.value);
        CONFIG.fusion.weights[key] = num;
        numEl.textContent = num.toFixed(2);
        syncTrack(range);
        this._updateSum();
        this._setDirty(true);
      });

      wrap.appendChild(
        el('div.slider-row', { title: meta.desc }, [el('span.slider-label', { text: meta.label }), numEl, range])
      );
      this.weightInputs[key] = { input: range, valueEl: numEl };
    }

    this.weightSumEl = el('div.t-caption', { style: { marginTop: '4px' } });
    wrap.appendChild(this.weightSumEl);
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

    const segList = $('#segDelegate').querySelectorAll('button');
    for (const btn of segList) {
      btn.setAttribute('aria-selected', String(btn.dataset.v === CONFIG.capture.delegate));
    }
    this._setDirty(false);
  }

  _setDirty(flag) {
    this._dirty = !!flag;
    if (flag) this._dirtyHintShown = false;
    const badge = $('#sheetDirtyBadge');
    if (badge) badge.hidden = !this._dirty;
  }

  setCameras(devices, currentId) {
    // 外部改 .checked 不会触发 change 事件，这里同步一遍
    if (this.swSimulate) simOn = this.swSimulate.checked;
    clear(this.selCamera);

    if (!devices.length) {
      const tip = simOn ? '演示模式下不使用摄像头' : '未检测到摄像头，请检查连接与权限';
      this.selCamera.appendChild(el('option', { value: '', text: tip }));
      return;
    }

    for (let i = 0; i < devices.length; i++) {
      const dev = devices[i];
      this.selCamera.appendChild(el('option', { value: dev.deviceId, text: dev.label || `摄像头 ${i + 1}` }));
    }
    if (currentId) this.selCamera.value = currentId;
  }

  // 开抽屉前记下焦点在哪，关的时候还回去
  show() {
    this._lastFocus = document.activeElement;
    this.open = true;
    this.sheet.classList.add('open', 'was-open');
    this.backdrop.classList.add('open', 'was-open');
    document.body.classList.add('sheet-open');
    this.sheet.setAttribute('aria-hidden', 'false');

    const focusEl = this.sheet.querySelector('button, input, select');
    if (focusEl) focusEl.focus();
  }

  hide() {
    const wasOpen = this.open;
    this.open = false;
    this.sheet.classList.remove('open');
    this.backdrop.classList.remove('open');
    document.body.classList.remove('sheet-open');
    this.sheet.setAttribute('aria-hidden', 'true');
    if (this._lastFocus && this._lastFocus.focus) this._lastFocus.focus();
    if (wasOpen && this._dirty && !this._dirtyHintShown) {
      this._dirtyHintShown = true;
      toast('参数修改尚未保存', '当前修改仅本次会话有效，点“保存参数”可永久保存', 'info', 3400);
    }
  }

  _makeSliders(wrap, items, cb) {
    clear(wrap);
    const res = {};

    for (let i = 0; i < items.length; i++) {
      const [path, label, minV, maxV, step, unit] = items[i];
      const raw = getByPath(CONFIG, path);
      const digits = step < 1 ? 2 : 0;
      const numEl = el('span.slider-value', { text: `${Number(raw).toFixed(digits)}${unit}` });
      const range = el('input.slider', {
        type: 'range',
        min: String(minV),
        max: String(maxV),
        step: String(step),
        value: String(raw),
        'aria-label': label,
      });
      syncTrack(range);

      range.addEventListener('input', () => {
        const num = Number(range.value);
        setByPath(CONFIG, path, num);
        numEl.textContent = `${num.toFixed(digits)}${unit}`;
        syncTrack(range);
        this._setDirty(true);
        if (cb) cb();
      });

      wrap.appendChild(el('div.slider-row', {}, [el('span.slider-label', { text: label }), numEl, range]));
      res[path] = { input: range, valueEl: numEl, unit, digits };
    }

    return res;
  }

  _updateSum() {
    const arr = Object.values(CONFIG.fusion.weights);
    let total = 0;
    for (const v of arr) total += v;
    this.weightSumEl.textContent = `权重合计 ${total.toFixed(2)}，计算时会自动归一化（各项 ÷ 合计）。`;
  }

  _bindEvents() {
    const cb = this.hooks;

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

      // 抽屉打开时把 Tab 焦点圈在内部，免得切到背后的遮罩页面上
      const focusSel =
        'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';
      const nodes = Array.from(this.sheet.querySelectorAll(focusSel)).filter(
        (n) => !n.hidden && n.getClientRects().length > 0
      );
      if (!nodes.length) return;

      const head = nodes[0];
      const tail = nodes[nodes.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && active === head) {
        e.preventDefault();
        tail.focus();
      } else if (!e.shiftKey && active === tail) {
        e.preventDefault();
        head.focus();
      }
    };
    document.addEventListener('keydown', this._onKey);

    const alarmEl = $('#swAlarm');
    alarmEl.checked = CONFIG.alarm.enabled;
    alarmEl.addEventListener('change', () => {
      CONFIG.alarm.enabled = alarmEl.checked;
      this._setDirty(true);
    });

    const speechEl = $('#swSpeech');
    speechEl.checked = CONFIG.alarm.speechEnabled;
    speechEl.addEventListener('change', () => {
      CONFIG.alarm.speechEnabled = speechEl.checked;
      this._setDirty(true);
    });

    this.btnTestAlarm = $('#btnTestAlarm');
    this.btnTestAlarm.setAttribute('aria-expanded', 'false');
    this.btnTestAlarm.addEventListener('click', () => this._toggleTestMenu());

    const meshEl = $('#swMesh');
    meshEl.checked = CONFIG.render.showMesh;
    meshEl.addEventListener('change', () => {
      const checked = meshEl.checked;
      CONFIG.render.showMesh = checked;
      CONFIG.render.showContours = checked;
      CONFIG.render.showIris = checked;
      this._setDirty(true);
      if (cb.onRenderChange) cb.onRenderChange();
    });

    const mirrorEl = $('#swMirror');
    mirrorEl.checked = CONFIG.render.mirror;
    mirrorEl.addEventListener('change', () => {
      CONFIG.render.mirror = mirrorEl.checked;
      this._setDirty(true);
      if (cb.onRenderChange) cb.onRenderChange();
    });

    this.selCamera = $('#selCamera');
    this.selCamera.addEventListener('change', () => {
      if (cb.onCameraChange) cb.onCameraChange(this.selCamera.value);
    });

    const delegateBtns = $('#segDelegate').querySelectorAll('button');
    for (const btn of delegateBtns) {
      btn.setAttribute('aria-selected', String(btn.dataset.v === CONFIG.capture.delegate));
      btn.addEventListener('click', () => {
        delegateBtns.forEach((item) => item.setAttribute('aria-selected', 'false'));
        btn.setAttribute('aria-selected', 'true');
        CONFIG.capture.delegate = btn.dataset.v;
        if (cb.onDelegateChange) cb.onDelegateChange(btn.dataset.v);
      });
    }

    const simEl = $('#swSimulate');
    simEl.addEventListener('change', () => {
      simOn = simEl.checked;
      if (cb.onSimulateChange) cb.onSimulateChange(simEl.checked);
    });
    this.swSimulate = simEl;

    $('#btnSaveCfg').addEventListener('click', () => {
      saveUserConfig();
      this._setDirty(false);
      toastOk('参数已保存', '下次打开系统会自动沿用当前设置');
      this.hide();
    });

    $('#btnResetCfg').addEventListener('click', () => {
      resetConfig();
      this._build();
      this._syncSwitches();
      if (cb.onWindowChange) cb.onWindowChange();
      if (cb.onRenderChange) cb.onRenderChange();
      toastOk('已恢复默认参数');
    });
  }

  // 弹出轻/中/重三级试听菜单，5 秒没点就自己收起
  _toggleTestMenu() {
    if (this._testMenu) {
      this._hideTestMenu();
      return;
    }

    const trigger = this.btnTestAlarm;
    if (!trigger.parentElement.classList.contains('js-alarm-test-group')) {
      const grp = el('span.js-alarm-test-group', {
        style: { display: 'inline-flex', alignItems: 'center', gap: '6px' },
      });
      trigger.after(grp);
      grp.appendChild(trigger);
      this._testWrap = grp;
    }

    const defs = [
      ['mild', '轻度'],
      ['moderate', '中度'],
      ['severe', '重度'],
    ];
    const btns = [];
    for (const [lvl, lbl] of defs) {
      btns.push(
        el('button.btn.btn-secondary.btn-sm', {
          type: 'button',
          text: lbl,
          'aria-label': `试听${lbl}疲劳提醒声`,
          onclick: () => {
            this._hideTestMenu();
            if (this.hooks.onTestAlarm) this.hooks.onTestAlarm(lvl);
          },
        })
      );
    }
    const pop = el('span', { style: { display: 'inline-flex', gap: '4px' } }, btns);

    this._testWrap.appendChild(pop);
    this._testMenu = pop;
    trigger.setAttribute('aria-expanded', 'true');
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
    let startX = 0;
    let curX = 0;
    let active = false;

    const onStart = (e) => {
      // 只有内容滚到最上面才接管右滑关闭，免得跟纵向滚动冲突
      const body = this.sheet.querySelector('.sheet-body');
      if (body.scrollTop > 0) return;
      active = true;
      startX = e.touches[0].clientX;
      curX = startX;
      this.sheet.style.transition = 'none';
    };

    const onMove = (e) => {
      if (!active) return;
      curX = e.touches[0].clientX;
      const delta = Math.max(0, curX - startX);
      this.sheet.style.transform = `translateX(${delta}px)`;
      this.backdrop.style.opacity = String(1 - Math.min(1, delta / 200) * 0.5);
    };

    const onEnd = () => {
      if (!active) return;
      active = false;
      const delta = curX - startX;
      this.sheet.style.transition = '';
      this.backdrop.style.opacity = '';
      if (delta > 80) {
        this.hide();
        return;
      }
      this.sheet.style.transform = '';
    };

    this.sheet.addEventListener('touchstart', onStart, { passive: true });
    this.sheet.addEventListener('touchmove', onMove, { passive: true });
    this.sheet.addEventListener('touchend', onEnd);
  }
}

// 同步 CSS 变量 --pct，驱动 range 滑轨左侧高亮填充
function syncTrack(input) {
  const minV = Number(input.min);
  const maxV = Number(input.max);
  const ratio = maxV > minV ? ((Number(input.value) - minV) / (maxV - minV)) * 100 : 0;
  input.style.setProperty('--pct', `${ratio.toFixed(1)}%`);
}

function getByPath(obj, path) {
  const parts = path.split('.');
  let node = obj;
  for (const part of parts) {
    if (!node) return undefined;
    node = node[part];
  }
  return node;
}

function setByPath(obj, path, val) {
  const parts = path.split('.');
  let node = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!node || typeof node !== 'object') return;
    node = node[parts[i]];
  }
  if (!node || typeof node !== 'object') return;
  node[parts[parts.length - 1]] = val;
}
