export const SessionState = Object.freeze({
  IDLE: 'idle',
  BOOTING: 'booting',
  CALIBRATING: 'calibrating',
  RUNNING: 'running',
  PAUSED: 'paused',
  REPORT: 'report',
  ERROR: 'error',
});

export const SessionEvent = Object.freeze({
  START: 'start',
  BEGIN_CALIBRATION: 'beginCalibration',
  BEGIN_RUNNING: 'beginRunning',
  CALIBRATION_DONE: 'calibrationDone',
  PAUSE: 'pause',
  RESUME: 'resume',
  FINISH: 'finish',
  CANCEL: 'cancel',
  FAIL: 'fail',
  RECALIBRATE: 'recalibrate',
  SIM_ENTER: 'simEnter',
  SIM_EXIT: 'simExit',
});

const TRANSITIONS = Object.freeze({
  [SessionState.IDLE]: {
    [SessionEvent.START]: SessionState.BOOTING,
  },
  [SessionState.BOOTING]: {
    [SessionEvent.BEGIN_CALIBRATION]: SessionState.CALIBRATING,
    [SessionEvent.BEGIN_RUNNING]: SessionState.RUNNING,
    [SessionEvent.CANCEL]: SessionState.IDLE,
    [SessionEvent.FAIL]: SessionState.ERROR,
  },
  [SessionState.CALIBRATING]: {
    [SessionEvent.CALIBRATION_DONE]: SessionState.RUNNING,
    [SessionEvent.BEGIN_RUNNING]: SessionState.RUNNING,
    [SessionEvent.CANCEL]: SessionState.IDLE,
    [SessionEvent.FAIL]: SessionState.ERROR,
    [SessionEvent.SIM_ENTER]: SessionState.RUNNING,
    [SessionEvent.SIM_EXIT]: SessionState.IDLE,
  },
  [SessionState.RUNNING]: {
    [SessionEvent.PAUSE]: SessionState.PAUSED,
    [SessionEvent.FINISH]: SessionState.REPORT,
    [SessionEvent.RECALIBRATE]: SessionState.CALIBRATING,
    [SessionEvent.SIM_ENTER]: SessionState.RUNNING,
    [SessionEvent.SIM_EXIT]: SessionState.IDLE,
    [SessionEvent.FAIL]: SessionState.ERROR,
  },
  [SessionState.PAUSED]: {
    [SessionEvent.RESUME]: SessionState.RUNNING,
    [SessionEvent.FINISH]: SessionState.REPORT,
    [SessionEvent.RECALIBRATE]: SessionState.CALIBRATING,
    [SessionEvent.SIM_ENTER]: SessionState.RUNNING,
    [SessionEvent.SIM_EXIT]: SessionState.IDLE,
    [SessionEvent.FAIL]: SessionState.ERROR,
  },
  [SessionState.REPORT]: {
    [SessionEvent.START]: SessionState.BOOTING,
  },
  [SessionState.ERROR]: {
    [SessionEvent.START]: SessionState.BOOTING,
  },
});

// 进 RUNNING 必须带校准结果或走演示模式
function hasReadyPayload(payload) {
  return Boolean(payload && (payload.calibration || payload.simulated));
}

const BASE_GUARDS = Object.freeze({
  [`${SessionState.CALIBRATING}->${SessionState.RUNNING}`]: hasReadyPayload,
  [`${SessionState.BOOTING}->${SessionState.RUNNING}`]: hasReadyPayload,
});

export class SessionStateMachine {
  constructor({ initial = SessionState.IDLE, guards = {} } = {}) {
    if (!TRANSITIONS[initial]) throw new Error(`未知初始状态: ${initial}`);
    this._state = initial;
    this._guards = { ...BASE_GUARDS, ...guards };
    this._listeners = [];
    this._history = [];
  }

  send(event, payload) {
    const tbl = TRANSITIONS[this._state];
    const next = tbl ? tbl[event] : undefined;
    if (next === undefined) return false;

    const guard = this._guards[`${this._state}->${next}`];
    if (guard && !guard(payload)) return false;

    const prev = this._state;
    this._state = next;
    this._history.push({ from: prev, event, to: next });
    if (this._history.length > 64) this._history.shift();

    // 单个 listener 抛错别卡住后面的，全跑完再把第一个错抛出去
    const cbs = this._listeners.slice();
    let firstErr = null;
    for (let i = 0; i < cbs.length; i++) {
      try {
        cbs[i](prev, next, event, payload);
      } catch (err) {
        if (firstErr === null) firstErr = err;
        console.error('[SessionStateMachine] onChange 钩子异常：', err);
      }
    }
    if (firstErr !== null) throw firstErr;
    return true;
  }

  can(event, payload) {
    const tbl = TRANSITIONS[this._state];
    if (!tbl || !(event in tbl)) return false;
    const guard = this._guards[`${this._state}->${tbl[event]}`];
    return guard ? guard(payload) : true;
  }

  onChange(listener) {
    this._listeners.push(listener);
    return () => {
      const idx = this._listeners.indexOf(listener);
      if (idx >= 0) this._listeners.splice(idx, 1);
    };
  }

  is(...states) {
    return states.includes(this._state);
  }

  get state() {
    return this._state;
  }

  get history() {
    return this._history.slice();
  }

  static get transitions() {
    return TRANSITIONS;
  }
}
