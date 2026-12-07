// 顶栏与全局外观控制：深浅色主题、专业模式开关及跨标签页配置同步
import { $, toggleClass } from '../util/dom.js';
import { CONFIG, loadUserConfig, resetConfig } from '../config.js';
import { toast } from './toast.js';

export class AppChrome {
  static THEME_CYCLE = ['auto', 'dark', 'light'];
  static THEME_LABEL = { auto: '跟随系统', dark: '深色', light: '浅色' };

  static isDarkEffective() {
    const mode = document.documentElement.dataset.theme;
    if (mode === 'dark') return true;
    return mode === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches;
  }

  constructor({ video, onThemeChanged, onLayoutChanged }) {
    this.video = video;
    this._onTheme = onThemeChanged;
    this._onLayout = onLayoutChanged;
  }

  initTheme() {
    const stored = localStorage.getItem('fatigue.theme');
    document.documentElement.dataset.theme = stored === 'light' || stored === 'dark' ? stored : 'auto';
    this._updateThemeBtn();

    if (!this._mediaQ) {
      const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
      this._mediaQ = mediaQuery;
      const handleChange = () => {
        if (document.documentElement.dataset.theme === 'auto') {
          this._updateThemeBtn();
          setTimeout(() => this._onTheme(), 60);
        }
      };
      // 旧版 Safari 的 MediaQueryList 只支持 addListener
      if (typeof mediaQuery.addEventListener === 'function') mediaQuery.addEventListener('change', handleChange);
      else if (typeof mediaQuery.addListener === 'function') mediaQuery.addListener(handleChange);
    }
  }

  toggleTheme() {
    const cycle = AppChrome.THEME_CYCLE;
    const pos = cycle.indexOf(document.documentElement.dataset.theme);
    const nextIdx = pos < 0 ? 0 : (pos + 1) % cycle.length;
    this.setTheme(cycle[nextIdx], true);
  }

  setTheme(mode, notify = false) {
    const next = AppChrome.THEME_CYCLE.includes(mode) ? mode : 'auto';
    document.documentElement.dataset.theme = next;
    try {
      // 选 auto 就删掉记录，让 CSS 的 prefers-color-scheme 接管
      if (next === 'auto') localStorage.removeItem('fatigue.theme');
      else localStorage.setItem('fatigue.theme', next);
    } catch {
      // 无痕模式或存储满了会抛错，忽略掉只在当前页生效
    }
    this._updateThemeBtn();
    if (notify) {
      const label = AppChrome.THEME_LABEL[next];
      const extra = next === 'auto' ? `（当前系统为${AppChrome.isDarkEffective() ? '深色' : '浅色'}）` : '';
      const hint = next === 'auto' ? '将随系统深浅色自动切换' : '再点一次可继续切换';
      toast(`主题：${label}${extra}`, hint, 'info', 2200);
    }
    // 等 60ms 让 CSS 变量过渡生效，canvas 才能读到新主题色
    setTimeout(() => this._onTheme(), 60);
  }

  _updateThemeBtn() {
    const mode = document.documentElement.dataset.theme;
    const icon = mode === 'auto' ? '#i-theme-auto' : mode === 'dark' ? '#i-moon' : '#i-sun';
    const iconEl = $('#themeIcon');
    if (iconEl) iconEl.setAttribute('href', icon);

    const btn = $('#btnTheme');
    if (!btn) return;
    const title = `主题：${AppChrome.THEME_LABEL[mode] || '跟随系统'}（点击切换）`;
    btn.setAttribute('title', title);
    btn.setAttribute('aria-label', title);
  }

  initProMode() {
    const stored = localStorage.getItem('fatigue.proMode');
    const enabled = stored === null ? true : stored === '1';
    this._setPro(enabled, false);
  }

  toggleProMode() {
    const next = !document.body.classList.contains('pro-mode');
    try {
      localStorage.setItem('fatigue.proMode', next ? '1' : '0');
    } catch {
      // 存不进 localStorage 就算了
    }
    this._setPro(next, true);
  }

  _setPro(on, notify) {
    document.body.classList.toggle('pro-mode', on);
    const el = $('#btnProMode');
    if (el) {
      toggleClass(el, 'is-on', on);
      el.setAttribute('aria-pressed', String(on));
    }
    // 切专业模式会显隐一整批图表卡片，延一帧再触发画布重算尺寸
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

  // 别的标签页改了主题、专业模式或参数时，这边跟着刷
  bindCrossTabSync(onConfigReloaded) {
    window.addEventListener('storage', (e) => {
      switch (e.key) {
        case 'fatigue.theme': {
          const val = e.newValue;
          // 这里只改 DOM，千万别调 setTheme 写回 storage，会循环触发
          document.documentElement.dataset.theme = val === 'light' || val === 'dark' ? val : 'auto';
          this._updateThemeBtn();
          setTimeout(() => this._onTheme(), 60);
          break;
        }
        case 'fatigue.proMode':
          this._setPro(e.newValue === '1', false);
          break;
        case 'fatigue.config.v1':
          if (e.newValue === null) resetConfig();
          else loadUserConfig();
          this.syncButtonStates();
          if (onConfigReloaded) onConfigReloaded();
          toast('设置已在其他窗口更新', '本页参数已同步为最新值', 'info', 3200);
          break;
      }
    });
  }

  syncButtonStates() {
    const items = [
      ['#btnMesh', CONFIG.render.showMesh],
      ['#btnMirror', CONFIG.render.mirror],
      ['#btnHud', CONFIG.render.showMetricsHud],
    ];
    for (let i = 0; i < items.length; i++) {
      const [sel, active] = items[i];
      const node = $(sel);
      if (!node) continue;
      toggleClass(node, 'is-on', active);
      node.setAttribute('aria-pressed', String(active));
    }
    toggleClass(this.video, 'mirrored', CONFIG.render.mirror);
    $('#hud').style.opacity = CONFIG.render.showMetricsHud ? '1' : '0';
  }

  renderEnv() {}
}
