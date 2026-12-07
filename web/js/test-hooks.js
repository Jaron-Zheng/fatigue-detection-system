import { isLocalEnv } from './core/face-engine.js';

export function installTestHooks(app, State) {
  // 线上静态部署不挂调试钩子
  if (!isLocalEnv()) return;

  window.__fatigue = {
    app,
    State,
    get state() {
      return app.state;
    },
    get score() {
      const f = app.lastFusion;
      return f ? f.score : null;
    },
    get level() {
      const f = app.lastFusion;
      return f ? f.level : null;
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
      // 跑自动化别出声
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

    fastForward(ms) {
      if (app.sim.t0 !== null) app.sim.t0 -= ms;
      return app.sim.phaseName;
    },
  };
}

function fmtErr(e) {
  return String(e.message || e);
}
