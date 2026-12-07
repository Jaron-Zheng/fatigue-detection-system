// 避开 rAF：切后台或被遮挡时会降到 1fps，PERCLOS 采样直接失真，用 setTimeout 控帧
import { MIN_CAPTURE_FPS } from '../config.js';

export class RenderLoop {
  /** @param {any} opts */
  constructor({ onFrame, targetFps, onError }) {
    if (typeof onFrame !== 'function') throw new Error('RenderLoop 需要 onFrame 回调');
    this._onFrame = onFrame;
    this._targetFps = typeof targetFps === 'function' ? targetFps : () => 15;
    this._onError = onError || ((err) => console.error('[render-loop] frame error:', err));
    this._running = false;
    this._timer = null;
  }

  stop() {
    this._running = false;
    if (this._timer === null) return;
    clearTimeout(this._timer);
    this._timer = null;
  }

  start() {
    if (this._running) return;
    this._running = true;
    const step = () => {
      if (!this._running) return;
      const startMs = performance.now();
      try {
        this._onFrame(startMs);
      } catch (err) {
        this._onError(err);
      }
      const gapMs = 1000 / Math.max(MIN_CAPTURE_FPS, this._targetFps());
      const spent = performance.now() - startMs;
      // 至少让出 2ms 给浏览器处理点击和重绘，推理很慢时也不至于把主线程锁死
      const waitMs = Math.max(2, gapMs - spent);
      this._timer = setTimeout(step, waitMs);
    };
    this._timer = setTimeout(step, 0);
  }

  get running() {
    return this._running;
  }
}
