import { $, setText, svgIcon } from '../util/dom.js';
import { CONFIG } from '../config.js';

const bootSteps = [
  { key: 'runtime', label: '加载推理运行时' },
  { key: 'wasm', label: '初始化 WebAssembly' },
  { key: 'model', label: '下载人脸关键点模型' },
  { key: 'infer', label: '创建推理引擎' },
];

export class SessionStage {
  constructor() {
    this.overlay = $('#stageOverlay');
    this.ring = $('#calibRing');
    this.bar = $('#calibBar');
    this.num = $('#calibNum');
    this.title = $('#overlayTitle');
    this.text = $('#overlayText');
    this.actions = $('#overlayActions');
    this.stepsEl = $('#bootSteps');
    this._flashing = false;
    this._timer = null;
  }

  showIdle(onStart) {
    this._showPanel(
      '准备就绪',
      `开启摄像头后，系统会先进行约 ${CONFIG.calibration.durationSec} 秒个人基线校准，随后进入实时检测。`
    );
    this._makeBtn({
      className: 'btn btn-secondary',
      text: '开始检测',
      icon: 'i-play',
      onClick: onStart,
    });
  }

  showBoot() {
    this._showPanel(
      '正在准备视觉引擎',
      '模型和摄像头均在本机启动，不会上传任何影像数据。',
      { translucent: true, steps: true }
    );
    this._buildSteps(null);
  }

  updateBootStep(step, status, detail = '') {
    if (!this.stepsEl || this.stepsEl.hidden) return;

    const rows = this.stepsEl.children;
    for (let i = 0; i < rows.length; i++) {
      rows[i].classList.remove('is-active', 'is-done', 'is-failed');
      const d = rows[i].querySelector('.boot-step-detail');
      if (d) d.textContent = '';
    }

    let hit = false;
    for (const s of bootSteps) {
      const li = this.stepsEl.querySelector(`[data-key="${s.key}"]`);
      if (!li) continue;
      if (s.key === step) {
        hit = true;
        const cls = status === 'done' ? 'is-done' : status === 'failed' ? 'is-failed' : 'is-active';
        li.classList.add(cls);
        const d = li.querySelector('.boot-step-detail');
        if (d && detail) d.textContent = detail;
      } else if (!hit) {
        li.classList.add('is-done');
      }
    }
  }

  showCalibrating(onSkip) {
    this._showPanel('正在校准睁眼基准', calibTip(), { ring: true, translucent: true });
    this._makeBtn({
      className: 'btn btn-secondary btn-sm',
      id: 'btnSkipCalib',
      text: '跳过，直接开始',
      icon: 'i-play',
      title: '使用通用固定阈值。不同人的眼型存在差异，建议尽量完成校准',
      onClick: onSkip,
    });
  }

  updateCalibProgress(progress, faceOk) {
    const rest = 1 - progress;
    const len = 2 * Math.PI * 52;
    this.bar.style.strokeDashoffset = String(len * rest);

    const sec = Math.max(0, Math.ceil(CONFIG.calibration.durationSec * rest));
    setText(this.num, String(sec));
    setText(
      this.text,
      faceOk
        ? calibTip()
        : '还没看到你的脸，倒计时已暂停。请让面部完整进入画面，光线不要太暗。'
    );
  }

  showCalibrated() {
    this._showPanel('校准完成', '开始检测', { translucent: true });
    this._flashing = true;
    clearTimeout(this._timer);
    this._timer = setTimeout(() => {
      this._flashing = false;
      this._timer = null;
      this.overlay.hidden = true;
      this.ring.hidden = true;
    }, 800);
  }

  showPaused() {
    this._showPanel('检测已暂停', '按空格键或点「继续」恢复检测。暂停期间不计入统计。');
  }

  showError(message, { onRetry, onSimulate }) {
    this._showPanel('无法开始检测', message);
    this._makeBtn({
      className: 'btn btn-secondary',
      text: '重试',
      icon: 'i-rotate-ccw',
      onClick: onRetry,
    });
    this._makeBtn({
      className: 'btn btn-secondary',
      text: '改用演示模式',
      icon: 'i-eye',
      onClick: onSimulate,
    });
  }

  // 校准刚完的那一下短提示别被外头 hide 提前掐掉
  hide() {
    if (this._flashing) return;
    this.overlay.hidden = true;
    this.ring.hidden = true;
    if (this.stepsEl) this.stepsEl.hidden = true;
  }

  _showPanel(heading, body, opts = {}) {
    const { ring = false, translucent = false, steps = false } = opts;
    this._stopFlash();
    this.overlay.hidden = false;
    this.overlay.classList.toggle('is-translucent', translucent);
    this.ring.hidden = !ring;
    setText(this.title, heading);
    setText(this.text, body);
    this.actions.innerHTML = '';
    if (this.stepsEl) this.stepsEl.hidden = !steps;
  }

  _makeBtn(cfg) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = cfg.className;
    if (cfg.id) btn.id = cfg.id;
    if (cfg.title) btn.title = cfg.title;

    if (cfg.icon) {
      btn.appendChild(svgIcon(cfg.icon));
      btn.appendChild(document.createTextNode(cfg.text));
    } else {
      btn.textContent = cfg.text;
    }

    btn.addEventListener('click', cfg.onClick);
    this.actions.appendChild(btn);
    return btn;
  }

  _buildSteps(curKey) {
    if (!this.stepsEl) return;
    this.stepsEl.innerHTML = '';

    for (let i = 0; i < bootSteps.length; i++) {
      const s = bootSteps[i];
      const li = document.createElement('li');
      li.className = 'boot-step';
      li.dataset.key = s.key;
      if (curKey === s.key) li.classList.add('is-active');

      const dot = document.createElement('span');
      dot.className = 'boot-step-dot';
      const lbl = document.createElement('span');
      lbl.className = 'boot-step-label';
      lbl.textContent = s.label;
      const det = document.createElement('span');
      det.className = 'boot-step-detail';

      li.append(dot, lbl, det);
      this.stepsEl.appendChild(li);
    }
  }

  _stopFlash() {
    this._flashing = false;
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
  }
}

function calibTip() {
  return `请正视摄像头，保持自然睁眼（约 ${CONFIG.calibration.durationSec} 秒）。系统正在记录你平时睁眼的样子，作为判断闭眼的个人标准。`;
}
