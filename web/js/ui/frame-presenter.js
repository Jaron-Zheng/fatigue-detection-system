import { CONFIG, MIN_CAPTURE_FPS } from '../config.js';
import { FusionEngine } from '../core/fusion.js';
import { toastWarn } from './toast.js';

export class FramePresenter {
  constructor(app) {
    this.app = app;
    this.frameTimes = [];
    this.fps = 0;
    this.lastChartAt = 0;
    this.lowFpsWarnedAt = 0;
    this.lastExplainAt = 0;
    this.lastReason = null;
    this.stageEl = document.getElementById('stage');
  }

  trackFps(now) {
    const ts = this.frameTimes;
    ts.push(now);
    while (ts.length > 30) ts.shift();
    if (ts.length > 2) {
      const span = ts[ts.length - 1] - ts[0];
      if (span > 0) this.fps = ((ts.length - 1) * 1000) / span;
      else this.fps = 0;
    }
    return this.fps;
  }

  checkFrameRateHealth(now) {
    if (!this.app.isRunning() || this.frameTimes.length < 20) return;
    const goal = Math.max(MIN_CAPTURE_FPS, CONFIG.capture.targetFps);
    if (this.fps >= goal * 0.5) return;
    if (now - this.lowFpsWarnedAt < 30000) return;
    this.lowFpsWarnedAt = now;
    toastWarn(
      '帧率偏低',
      `当前 ${this.fps.toFixed(1)} FPS（目标 ${goal}）。PERCLOS 等时间窗指标精度会下降，建议关闭其他占用 GPU 的程序，或在设置中改用 CPU 委托。`,
      6500
    );
  }

  drawOverlay(feat, state) {
    const ctx = this.app;
    if (!CONFIG.render.showMesh && !CONFIG.render.showContours) {
      ctx.overlay.clear();
      return;
    }
    if (ctx.simulate) {
      ctx.overlay.drawSynthetic(feat, state);
      return;
    }
    ctx.overlay.draw(feat, state, {
      vw: ctx.video.videoWidth,
      vh: ctx.video.videoHeight,
    });
  }

  redrawAfterResize() {
    const ctx = this.app;
    ctx.overlay.resize();
    const metrics = ctx.lastInd;
    const score = ctx.lastFusion;
    this.drawOverlay(ctx.lastFeat, {
      closed: Boolean(metrics && metrics.eyeState === 'closed'),
      mouthOpen: Boolean(metrics && metrics.mouthOpenMs > 0),
      level: score ? score.level : 'awake',
    });
  }

  present(feat, ind, fusion, now) {
    const ctx = this.app;
    const overlayState = {
      closed: ind.eyeState === 'closed',
      mouthOpen: ind.mouthOpenMs > 0,
      level: fusion.level,
    };
    this.drawOverlay(feat, overlayState);

    // 演示模式没有真实采集帧率，传 NaN 让 HUD 掉回占位符
    const fpsVal = ctx.simulate ? NaN : this.fps;
    ctx.dash.updateHud(feat, ind, fpsVal, now);
    this._setStageCls(fusion);
    const lostMs = ind.facePresent ? 0 : 2000;
    ctx.dash.setFaceState(ind.facePresent, lostMs);
    ctx.dash.setQualityState(ind);

    // 解释文案大约 15Hz 刷一次就够了，没必要每帧都拼
    const shouldExplain = this.lastReason === null || now - this.lastExplainAt >= 66;
    if (shouldExplain) {
      this.lastExplainAt = now;
      this.lastReason = FusionEngine.explain(fusion, ind);
    }
    ctx.dash.updateScore(fusion, ind, this.lastReason);
    ctx.dash.updateMetrics(ind, fusion, now);

    if (now - this.lastChartAt > 180) {
      this.lastChartAt = now;
      ctx.drawCharts(now);
      ctx.dash.updateEngineInfo({
        avgMs: ctx.simulate ? 0 : ctx.engine.avgInferMs,
        delegate: ctx.simulate ? '模拟' : ctx.engine.delegate || '--',
      });
    }
  }

  _setStageCls(fusion) {
    const el = this.stageEl;
    if (!el) return;
    const lvl = fusion.unreliable ? null : fusion.level;
    el.classList.toggle('level-warn', lvl === 'moderate' || lvl === 'severe');
    el.classList.toggle('level-danger', lvl === 'severe');
  }
}
