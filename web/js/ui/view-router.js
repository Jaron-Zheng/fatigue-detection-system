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
      const a = e.target.closest('a[data-goto]');
      if (!a) return;
      e.preventDefault();
      this.gotoView(a.dataset.goto);
    });

    document.addEventListener('fullscreenchange', () => {
      setTimeout(() => app.presenter.redrawAfterResize(), 120);
    });

    document.addEventListener('keydown', (e) => {
      const tag = e.target.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || e.code !== 'Space') return;
      const inWork = document.querySelector('#viewWork.active') !== null;
      if (inWork && (app.state === SessionState.RUNNING || app.state === SessionState.PAUSED)) {
        e.preventDefault();
        app.togglePause();
      }
    });

    // 切到别的 tab 时如果正在跑，先暂停省点电；togglePause 会重置 _autoPaused，顺序不能反
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && app.state === SessionState.RUNNING) {
        app.togglePause();
        app._autoPaused = true;
      } else if (!document.hidden && app._autoPaused && app.state === SessionState.PAUSED) {
        app._autoPaused = false;
        app.togglePause();
        toast('已自动继续检测', '刚才页面在后台被暂停，现在已恢复；如需暂停请点「暂停」', 'info', 3200);
      }
    });

    const cur = document.querySelector('.view.active');
    if (cur) syncNav(cur.id);
  }

  switchView(id) {
    const app = this.app;
    const fromId = this._currentView;
    if (fromId === id) return;

    const order = ['viewHome', 'viewWork', 'viewReport'];
    const nav = document.querySelector('.gn-links');
    if (nav) {
      nav.classList.remove('dir-prev', 'dir-next');
      nav.classList.add(order.indexOf(id) >= order.indexOf(fromId) ? 'dir-next' : 'dir-prev');
      setTimeout(() => nav.classList.remove('dir-prev', 'dir-next'), 500);
    }

    const views = document.querySelectorAll('.view');
    for (let i = 0; i < views.length; i++) {
      views[i].classList.toggle('active', views[i].id === id);
    }
    syncNav(id);

    // 刚显隐切完还拿不到尺寸，放下一帧再重算画布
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

  gotoView(id) {
    const app = this.app;
    const el = document.getElementById(id);
    if (!el || !el.classList.contains('view')) return;

    let dst = id;
    const busy = [
      SessionState.BOOTING,
      SessionState.CALIBRATING,
      SessionState.RUNNING,
      SessionState.PAUSED,
    ];
    if (dst === 'viewReport' && busy.includes(app.state)) {
      toast('检测进行中', '本次检测结束后会自动生成报告，已回到工作台', 'info', 3200);
      dst = 'viewWork';
    }
    if (dst === 'viewWork' && app.state === SessionState.REPORT) {
      toast('本次检测已结束', '报告已生成，可在此查看或导出；要开始新一轮，请点「再次检测」', 'info', 3600);
      dst = 'viewReport';
    }

    this.switchView(dst);
    if (dst === 'viewWork' && app.state === SessionState.IDLE) app.showIdleStage();

    requestAnimationFrame(() => {
      refreshMotion(el);
      if (dst === 'viewHome') runCountUp(el);
    });
    window.scrollTo({ top: 0, behavior: 'auto' });
  }
}

function syncNav(viewId) {
  document.querySelectorAll('.gn-links a[data-goto]').forEach((a) => {
    if (a.dataset.goto === viewId) {
      a.setAttribute('aria-current', 'page');
    } else {
      a.removeAttribute('aria-current');
    }
  });
}
