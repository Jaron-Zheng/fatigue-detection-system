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
    const arr = this.frameTimes;
    arr.push(now);
    while (arr.length > 30) arr.shift();
    if (arr.length > 2) {
      const dt = arr[arr.length - 1] - arr[0];
      this.fps = dt > 0 ? ((arr.length - 1) * 1000) / dt : 0;
    }
    return this.fps;
  }

  checkFrameRateHealth(now) {
    if (!this.app.isRunning() || this.frameTimes.length < 20) return;
    const target = Math.max(MIN_CAPTURE_FPS, CONFIG.capture.targetFps);
    if (this.fps < target * 0.5 && now - this.lowFpsWarnedAt >= 30000) {
      this.lowFpsWarnedAt = now;
      toastWarn(
        '帧率偏低',
        `当前 ${this.fps.toFixed(1)} FPS（目标 ${target}）。PERCLOS 等时间窗指标精度会下降，建议关闭其他占用 GPU 的程序，或在设置中改用 CPU 委托。`,
        6500
      );
    }
  }

  drawOverlay(feat, state) {
    const app = this.app;
    if (!CONFIG.render.showMesh && !CONFIG.render.showContours) {
      app.overlay.clear();
    } else if (app.simulate) {
      app.overlay.drawSynthetic(feat, state);
    } else {
      app.overlay.draw(feat, state, {
        vw: app.video.videoWidth,
        vh: app.video.videoHeight,
      });
    }
  }

  redrawAfterResize() {
    const app = this.app;
    app.overlay.resize();
    const ind = app.lastInd;
    const fus = app.lastFusion;
    this.drawOverlay(app.lastFeat, {
      closed: ind ? ind.eyeState === 'closed' : false,
      mouthOpen: ind ? ind.mouthOpenMs > 0 : false,
      level: fus ? fus.level : 'awake',
    });
  }

  present(feat, ind, fus, now) {
    const app = this.app;
    this.drawOverlay(feat, {
      closed: ind.eyeState === 'closed',
      mouthOpen: ind.mouthOpenMs > 0,
      level: fus.level,
    });

    // 合成数据没真实帧率，传 NaN 让 HUD 显示占位
    app.dash.updateHud(feat, ind, app.simulate ? NaN : this.fps, now);
    this._setStageCls(fus);
    app.dash.setFaceState(ind.facePresent, ind.facePresent ? 0 : 2000);
    app.dash.setQualityState(ind);

    // 文案按 ~15Hz 节流就行，不用每帧重拼
    if (this.lastReason === null || now - this.lastExplainAt >= 66) {
      this.lastExplainAt = now;
      this.lastReason = FusionEngine.explain(fus, ind);
    }
    app.dash.updateScore(fus, ind, this.lastReason);
    app.dash.updateMetrics(ind, fus, now);

    if (now - this.lastChartAt > 180) {
      this.lastChartAt = now;
      app.drawCharts(now);
      app.dash.updateEngineInfo({
        avgMs: app.simulate ? 0 : app.engine.avgInferMs,
        delegate: app.simulate ? '模拟' : app.engine.delegate || '--',
      });
    }
  }

  _setStageCls(fus) {
    if (!this.stageEl) return;
    const lv = fus.unreliable ? null : fus.level;
    this.stageEl.classList.toggle('level-warn', lv === 'moderate' || lv === 'severe');
    this.stageEl.classList.toggle('level-danger', lv === 'severe');
  }
}
