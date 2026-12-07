// 本地调试与自动化验证钩子，挂到 window.__fatigue 上
import { isLocalEnv } from './core/face-engine.js';

export function installTestHooks(app, State) {
  // 只在本地调试环境暴露，线上静态托管不挂
  if (!isLocalEnv()) return;

  window.__fatigue = {
    app,
    State,
    get state() {
      return app.state;
    },
    get score() {
      const fusion = app.lastFusion;
      return fusion ? fusion.score : null;
    },
    get level() {
      const fusion = app.lastFusion;
      return fusion ? fusion.level : null;
    },
    get indicators() {
      return app.lastInd;
    },
    get fusion() {
      return app.lastFusion;
    },
    get engineReady() {
      return app.engine.ready;
    },
    get engineError() {
      return app.engine.initError ? fmtErr(app.engine.initError) : null;
    },
    get alarmFireCount() {
      return app.alarm.fireCount;
    },
    get eventTotals() {
      return app.lastInd ? app.lastInd.totals : null;
    },
    get simPhase() {
      return app.sim.phaseName;
    },
    get preflight() {
      return app.preflight;
    },

    async startSimulation() {
      app.simulate = true;
      app.sim.reset();
      if (app.settings.swSimulate) app.settings.swSimulate.checked = true;
      // 自动测试时关掉提示音
      app.alarm.setMuted(true);
      await app.start(true);
      return app.state;
    },

    async initEngineOnly() {
      try {
        await app._bootEngine();
        return { ok: true, delegate: app.engine.delegate };
      } catch (e) {
        return { ok: false, error: fmtErr(e) };
      }
    },

    stop: () => app.stop(),

    // 直接往前挪起点时间，比真等两分钟省事
    fastForward(ms) {
      if (app.sim.t0 !== null) app.sim.t0 -= ms;
      return app.sim.phaseName;
    },
  };
}

function fmtErr(err) {
  return String(err.message || err);
}
