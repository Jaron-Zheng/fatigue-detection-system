// 三视图（概览 / 工作台 / 报告）切换、键盘快捷键与后台自动暂停
import { $ } from '../util/dom.js';
import { SessionState } from '../core/session-state-machine.js';
import { refreshMotion, runCountUp } from './motion.js';
import { toast } from './toast.js';

export class ViewRouter {
  constructor(app) {
    this.app = app;
    this._currentView = 'viewHome';
  }

  bind() {
    const app = this.app;

    $('#brandLink').addEventListener('click', (e) => {
      e.preventDefault();
      this.gotoView('viewHome');
    });

    document.addEventListener('click', (e) => {
      const link = e.target.closest('a[data-goto]');
      if (!link) return;
      e.preventDefault();
      this.gotoView(link.dataset.goto);
    });

    document.addEventListener('fullscreenchange', () => {
      setTimeout(() => app.presenter.redrawAfterResize(), 120);
    });

    // 工作台激活时按空格切暂停/继续，在输入框或下拉框里打字时放行
    document.addEventListener('keydown', (e) => {
      if (e.code !== 'Space') return;
      if (/^(INPUT|SELECT|TEXTAREA|BUTTON|A|SUMMARY)$/.test(e.target.tagName)) return;
      if (document.body.classList.contains('sheet-open')) return;
      const onWork = document.querySelector('#viewWork.active') !== null;
      if (!onWork) return;
      if (app.state === SessionState.RUNNING || app.state === SessionState.PAUSED) {
        e.preventDefault();
        app.togglePause();
      }
    });

    // 切走标签页时暂停省电；注意 togglePause 内部会清 _autoPaused，赋值顺序别颠倒
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        if (app.state === SessionState.RUNNING) {
          app.togglePause();
          app._autoPaused = true;
        }
        return;
      }
      if (app._autoPaused && app.state === SessionState.PAUSED) {
        app._autoPaused = false;
        app.togglePause();
        toast('已自动继续检测', '刚才页面在后台被暂停，现在已恢复；如需暂停请点“暂停”', 'info', 3200);
      }
    });

    const activeView = document.querySelector('.view.active');
    if (activeView) syncNav(activeView.id);
  }

  switchView(id) {
    const app = this.app;
    const prevId = this._currentView;
    if (prevId === id) return;

    const seq = ['viewHome', 'viewWork', 'viewReport'];
    const navBox = document.querySelector('.gn-links');
    if (navBox) {
      const dirCls = seq.indexOf(id) >= seq.indexOf(prevId) ? 'dir-next' : 'dir-prev';
      navBox.classList.remove('dir-prev', 'dir-next');
      navBox.classList.add(dirCls);
      setTimeout(() => navBox.classList.remove('dir-prev', 'dir-next'), 500);
    }

    const allViews = document.querySelectorAll('.view');
    for (const viewEl of allViews) {
      viewEl.classList.toggle('active', viewEl.id === id);
    }
    syncNav(id);

    // 刚切显隐布局还没算完，延到下一帧再量画布尺寸
    if (id === 'viewWork') {
      requestAnimationFrame(() => {
        app.overlay.resize();
        app.charts.resizeAll();
        app.drawCharts(performance.now());
      });
    } else if (id === 'viewReport') {
      requestAnimationFrame(() => {
        app.report.redraw();
        refreshMotion($('#viewReport'));
        runCountUp($('#viewReport'));
      });
    }

    this._currentView = id;
  }

  // 带状态守卫切视图：检测中别进报告页，结束后别回工作台
  gotoView(id) {
    const app = this.app;
    const target = document.getElementById(id);
    if (!target || !target.classList.contains('view')) return;

    let nextId = id;
    const activeStates = [SessionState.BOOTING, SessionState.CALIBRATING, SessionState.RUNNING, SessionState.PAUSED];
    if (nextId === 'viewReport' && activeStates.includes(app.state)) {
      toast('检测进行中', '本次检测结束后会自动生成报告，已回到工作台', 'info', 3200);
      nextId = 'viewWork';
    } else if (nextId === 'viewWork' && app.state === SessionState.REPORT) {
      toast('本次检测已结束', '报告已生成，可在此查看或导出；要开始新一轮，请点“再次检测”', 'info', 3600);
      nextId = 'viewReport';
    }

    this.switchView(nextId);
    if (nextId === 'viewWork' && app.state === SessionState.IDLE) app.showIdleStage();

    requestAnimationFrame(() => {
      refreshMotion(target);
      if (nextId === 'viewHome') runCountUp(target);
    });
    window.scrollTo({ top: 0, behavior: 'auto' });
  }
}

function syncNav(viewId) {
  const links = document.querySelectorAll('.gn-links a[data-goto]');
  for (const link of links) {
    if (link.dataset.goto === viewId) {
      link.setAttribute('aria-current', 'page');
    } else {
      link.removeAttribute('aria-current');
    }
  }
}
