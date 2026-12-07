import { $, throttle, cssVar } from '../util/dom.js';
import { CONFIG } from '../config.js';
import { LineChart, levelBands, levelRefLines } from './chart.js';

export class WorkbenchCharts {
  constructor({ onResize }) {
    const spanMs = CONFIG.window.waveSec * 1000;
    const scoreCfg = {
      yMin: 0,
      yMax: 100,
      windowMs: spanMs,
      yTicks: 4,
      bands: levelBands(),
      series: [
        { key: 'raw', color: cssVar('--text-quaternary', '#aeaeb2'), width: 1.2, dash: [3, 3] },
        { key: 'score', color: cssVar('--chart-score', '#3e6ae1'), width: 2.2, fill: 'rgba(62,106,225,0.20)' },
      ],
      refLines: levelRefLines(),
    };
    const eyeCfg = {
      yMin: 0,
      yMax: 0.95,
      windowMs: spanMs,
      yTicks: 4,
      series: [
        { key: 'ear', color: cssVar('--chart-ear', '#0071e3'), width: 2, fill: 'rgba(0,113,227,0.16)' },
        { key: 'mar', color: cssVar('--chart-mar', '#9a4bd6'), width: 1.8 },
      ],
      refLines: [],
    };

    this.score = new LineChart($('#chartScore'), scoreCfg);
    this.eye = new LineChart($('#chartEye'), eyeCfg);

    window.addEventListener('resize', throttle(onResize, 140));
  }

  setWindowMs(ms) {
    this.score.opts.windowMs = ms;
    this.eye.opts.windowMs = ms;
  }

  resizeAll() {
    this.score.resize();
    this.eye.resize();
  }

  refreshColors() {
    const scoreOpts = this.score.opts;
    const scoreSeries = scoreOpts.series;
    const eyeSeries = this.eye.opts.series;
    scoreSeries[0].color = cssVar('--text-quaternary', '#aeaeb2');
    scoreSeries[1].color = cssVar('--chart-score', '#3e6ae1');
    eyeSeries[0].color = cssVar('--chart-ear', '#3e6ae1');
    eyeSeries[1].color = cssVar('--chart-mar', '#9a4bd6');
    scoreOpts.bands = levelBands();
    scoreOpts.refLines = levelRefLines();
  }

  draw(waves, calib, now) {
    this.score.render({ score: waves.score, raw: waves.raw }, now);
    if (calib) {
      const earThresh = calib.earCloseThresh;
      const marThresh = calib.marOpenThresh;
      this.eye.opts.refLines = [
        {
          y: earThresh,
          color: cssVar('--danger', '#e02b2b'),
          label: `闭眼阈值 ${earThresh.toFixed(3)}`,
        },
        {
          y: marThresh,
          color: cssVar('--chart-mar', '#9a4bd6'),
          label: `张口阈值 ${marThresh.toFixed(2)}`,
          dash: [2, 3],
        },
      ];
    }
    this.eye.render({ ear: waves.ear, mar: waves.mar }, now);
  }
}
