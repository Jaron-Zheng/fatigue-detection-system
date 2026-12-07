import { $, toggleClass } from '../util/dom.js';
import { CONFIG, loadUserConfig, resetConfig } from '../config.js';
import { toast } from './toast.js';

export class AppChrome {
  static THEME_CYCLE = ['auto', 'dark', 'light'];
  static THEME_LABEL = { auto: '跟随系统', dark: '深色', light: '浅色' };

  static isDarkEffective() {
    const cur = document.documentElement.dataset.theme;
    return cur === 'dark' || (cur === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  }

  constructor({ video, onThemeChanged, onLayoutChanged }) {
    this.video = video;
    this._onTheme = onThemeChanged;
    this._onLayout = onLayoutChanged;
  }

  initTheme() {
    const saved = localStorage.getItem('fatigue.theme');
    document.documentElement.dataset.theme = saved === 'light' || saved === 'dark' ? saved : 'auto';
    this._updateThemeBtn();

    if (!this._mediaQ) {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      this._mediaQ = mq;
      const onChange = () => {
        if (document.documentElement.dataset.theme !== 'auto') return;
        this._updateThemeBtn();
        setTimeout(() => this._onTheme(), 60);
      };
      // 老版本 Safari 没有 addEventListener
      if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onChange);
      else if (typeof mq.addListener === 'function') mq.addListener(onChange);
    }
  }

  toggleTheme() {
    const list = AppChrome.THEME_CYCLE;
    const idx = list.indexOf(document.documentElement.dataset.theme);
    const next = list[(idx < 0 ? 0 : idx + 1) % list.length];
    this.setTheme(next, true);
  }

  setTheme(mode, notify = false) {
    const target = AppChrome.THEME_CYCLE.includes(mode) ? mode : 'auto';
    document.documentElement.dataset.theme = target;
    try {
      // auto 时删键，配色交给 CSS 媒体查询
      if (target === 'auto') localStorage.removeItem('fatigue.theme');
      else localStorage.setItem('fatigue.theme', target);
    } catch {
      // 隐私模式或配额满了就只在当次生效
    }
    this._updateThemeBtn();
    if (notify) {
      const name = AppChrome.THEME_LABEL[target];
      const suffix = target === 'auto' ? `（当前系统为${AppChrome.isDarkEffective() ? '深色' : '浅色'}）` : '';
      toast(`主题：${name}${suffix}`, target === 'auto' ? '将随系统深浅色自动切换' : '再点一次可继续切换', 'info', 2200);
    }
    setTimeout(() => this._onTheme(), 60);
  }

  _updateThemeBtn() {
    const cur = document.documentElement.dataset.theme;
    let icon;
    switch (cur) {
      case 'auto':
        icon = '#i-theme-auto';
        break;
      case 'dark':
        icon = '#i-moon';
        break;
      default:
        icon = '#i-sun';
    }
    const useEl = $('#themeIcon');
    if (useEl) useEl.setAttribute('href', icon);

    const btn = $('#btnTheme');
    if (!btn) return;
    const tip = `主题：${AppChrome.THEME_LABEL[cur] || '跟随系统'}（点击切换）`;
    btn.setAttribute('title', tip);
    btn.setAttribute('aria-label', tip);
  }

  initProMode() {
    const raw = localStorage.getItem('fatigue.proMode');
    this._setPro(raw === null ? true : raw === '1', false);
  }

  toggleProMode() {
    const on = !document.body.classList.contains('pro-mode');
    try {
      localStorage.setItem('fatigue.proMode', on ? '1' : '0');
    } catch {
      // 写不进去就算了
    }
    this._setPro(on, true);
  }

  _setPro(on, notify) {
    document.body.classList.toggle('pro-mode', on);
    const btn = $('#btnProMode');
    if (btn) {
      toggleClass(btn, 'is-on', on);
      btn.setAttribute('aria-pressed', String(on));
    }
    requestAnimationFrame(() => this._onLayout());
    if (notify) {
      toast(
        on ? '专业模式已开启' : '专业模式已关闭',
        on ? '已展开全部技术指标与实验分析工具' : '界面已回到简洁视图',
        'info',
        2600
      );
    }
  }

  bindCrossTabSync(onConfigReloaded) {
    window.addEventListener('storage', (ev) => {
      if (ev.key === 'fatigue.theme') {
        const val = ev.newValue;
        // 只同步 DOM，别再写回 storage 免得死循环
        document.documentElement.dataset.theme = val === 'light' || val === 'dark' ? val : 'auto';
        this._updateThemeBtn();
        setTimeout(() => this._onTheme(), 60);
      } else if (ev.key === 'fatigue.proMode') {
        this._setPro(ev.newValue === '1', false);
      } else if (ev.key === 'fatigue.config.v1') {
        if (ev.newValue === null) resetConfig();
        else loadUserConfig();
        this.syncButtonStates();
        if (onConfigReloaded) onConfigReloaded();
        toast('设置已在其他窗口更新', '本页参数已同步为最新值', 'info', 3200);
      }
    });
  }

  syncButtonStates() {
    const pairs = [
      ['#btnMesh', CONFIG.render.showMesh],
      ['#btnMirror', CONFIG.render.mirror],
      ['#btnHud', CONFIG.render.showMetricsHud],
    ];
    for (const [sel, on] of pairs) {
      const el = $(sel);
      if (!el) continue;
      toggleClass(el, 'is-on', on);
      el.setAttribute('aria-pressed', String(on));
    }
    toggleClass(this.video, 'mirrored', CONFIG.render.mirror);
    $('#hud').style.opacity = CONFIG.render.showMetricsHud ? '1' : '0';
  }

  renderEnv() {}
}
