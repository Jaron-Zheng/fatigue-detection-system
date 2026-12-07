// 不用 rAF，切后台或窗口被遮挡时合成器会掉到 1fps，PERCLOS 会直接算歪，只能用 setTimeout 控节奏
import { MIN_CAPTURE_FPS } from '../config.js';

export class RenderLoop {
  /** @param {any} opts */
  constructor({ onFrame, targetFps, onError }) {
    if (typeof onFrame !== 'function') throw new Error('RenderLoop 需要 onFrame 回调');
    this._onFrame = onFrame;
    this._targetFps = typeof targetFps === 'function' ? targetFps : () => 15;
    this._onError = onError || ((err) => console.error('[主循环] 异常：', err));
    this._running = false;
    this._timer = null;
  }

  stop() {
    this._running = false;
    if (this._timer !== null) {
      clearTimeout(this._timer);
      this._timer = null;
    }
  }

  start() {
    if (this._running) return;
    this._running = true;
    const tick = () => {
      if (!this._running) return;
      const t0 = performance.now();
      try {
        this._onFrame(t0);
      } catch (err) {
        this._onError(err);
      }
      const interval = 1000 / Math.max(MIN_CAPTURE_FPS, this._targetFps());
      const cost = performance.now() - t0;
      this._timer = setTimeout(tick, Math.max(2, interval - cost));
    };
    this._timer = setTimeout(tick, 0);
  }

  get running() {
    return this._running;
  }
}
