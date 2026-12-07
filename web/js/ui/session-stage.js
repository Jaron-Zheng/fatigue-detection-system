// 视频区中央遮罩层，管启动步骤条、校准进度环以及空闲/暂停/异常提示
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
    this._showPanel('正在准备视觉引擎', '模型和摄像头均在本机启动，不会上传任何影像数据。', {
      translucent: true,
      steps: true,
    });
    this._buildSteps(null);
  }

  updateBootStep(step, status, detail = '') {
    if (!this.stepsEl || this.stepsEl.hidden) return;

    for (const row of this.stepsEl.children) {
      row.classList.remove('is-active', 'is-done', 'is-failed');
      const det = row.querySelector('.boot-step-detail');
      if (det) det.textContent = '';
    }

    let seen = false;
    for (let i = 0; i < bootSteps.length; i++) {
      const cur = bootSteps[i];
      const row = this.stepsEl.querySelector(`[data-key="${cur.key}"]`);
      if (!row) continue;
      if (cur.key === step) {
        seen = true;
        let stateCls = 'is-active';
        if (status === 'done') stateCls = 'is-done';
        else if (status === 'failed') stateCls = 'is-failed';
        row.classList.add(stateCls);
        const det = row.querySelector('.boot-step-detail');
        if (det && detail) det.textContent = detail;
      } else if (!seen) {
        row.classList.add('is-done');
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
    const left = 1 - progress;
    const circ = 2 * Math.PI * 52;
    this.bar.style.strokeDashoffset = String(circ * left);

    const remSec = Math.max(0, Math.ceil(CONFIG.calibration.durationSec * left));
    const tip = faceOk ? calibTip() : '还没看到你的脸，倒计时已暂停。请让面部完整进入画面，光线不要太暗。';
    setText(this.num, String(remSec));
    setText(this.text, tip);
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
    this._showPanel('检测已暂停', '按空格键或点“继续”恢复检测。暂停期间不计入统计。');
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

  // 校准完成闪现那 800ms 别让外部 hide 给盖没了
  hide() {
    if (this._flashing) return;
    this.overlay.hidden = true;
    this.ring.hidden = true;
    if (this.stepsEl) this.stepsEl.hidden = true;
  }

  _showPanel(heading, body, opts = {}) {
    const showRing = Boolean(opts.ring);
    const dim = Boolean(opts.translucent);
    const showSteps = Boolean(opts.steps);
    this._stopFlash();
    this.overlay.hidden = false;
    this.overlay.classList.toggle('is-translucent', dim);
    this.ring.hidden = !showRing;
    setText(this.title, heading);
    setText(this.text, body);
    this.actions.innerHTML = '';
    if (this.stepsEl) this.stepsEl.hidden = !showSteps;
  }

  _makeBtn(cfg) {
    const node = document.createElement('button');
    node.type = 'button';
    node.className = cfg.className;
    if (cfg.id) node.id = cfg.id;
    if (cfg.title) node.title = cfg.title;

    if (!cfg.icon) {
      node.textContent = cfg.text;
    } else {
      node.appendChild(svgIcon(cfg.icon));
      node.appendChild(document.createTextNode(cfg.text));
    }

    node.addEventListener('click', cfg.onClick);
    this.actions.appendChild(node);
    return node;
  }

  _buildSteps(curKey) {
    if (!this.stepsEl) return;
    this.stepsEl.innerHTML = '';

    for (const item of bootSteps) {
      const row = document.createElement('li');
      row.className = 'boot-step';
      row.dataset.key = item.key;
      if (curKey === item.key) row.classList.add('is-active');

      const dotEl = document.createElement('span');
      dotEl.className = 'boot-step-dot';
      const txtEl = document.createElement('span');
      txtEl.className = 'boot-step-label';
      txtEl.textContent = item.label;
      const detEl = document.createElement('span');
      detEl.className = 'boot-step-detail';

      row.append(dotEl, txtEl, detEl);
      this.stepsEl.appendChild(row);
    }
  }

  _stopFlash() {
    this._flashing = false;
    if (!this._timer) return;
    clearTimeout(this._timer);
    this._timer = null;
  }
}

function calibTip() {
  return `请正视摄像头，保持自然睁眼（约 ${CONFIG.calibration.durationSec} 秒）。系统正在记录你平时睁眼的样子，作为判断闭眼的个人标准。`;
}
