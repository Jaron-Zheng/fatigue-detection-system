// 检测会话有限状态机：集中约束合法状态流转和前置守卫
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

// 切进 RUNNING 前必须已有校准数据，或是处于演示模式
function hasReadyPayload(payload) {
  if (!payload) return false;
  return Boolean(payload.calibration || payload.simulated);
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

  /**
   * 派发一次状态迁移
   * 当前状态不认该事件或守卫没放行时返回 false
   */
  send(event, payload) {
    const row = TRANSITIONS[this._state];
    const nextState = row ? row[event] : undefined;
    if (nextState === undefined) return false;

    const guard = this._guards[`${this._state}->${nextState}`];
    if (guard && !guard(payload)) return false;

    const prevState = this._state;
    this._state = nextState;
    this._history.push({ from: prevState, event, to: nextState });
    if (this._history.length > 64) this._history.shift();

    // 某个回调炸了不能影响后面的，全部执行完再把首个异常抛出来
    const snapshot = this._listeners.slice();
    let firstErr = null;
    for (const fn of snapshot) {
      try {
        fn(prevState, nextState, event, payload);
      } catch (err) {
        if (firstErr === null) firstErr = err;
        console.error('[ssm] onChange listener failed:', err);
      }
    }
    if (firstErr !== null) throw firstErr;
    return true;
  }

  // 只探测能不能迁，不动内部状态
  can(event, payload) {
    const row = TRANSITIONS[this._state];
    if (!row || !(event in row)) return false;
    const nextState = row[event];
    const guard = this._guards[`${this._state}->${nextState}`];
    return guard ? guard(payload) : true;
  }

  // 订阅状态变化，返回的回调用来退订
  onChange(listener) {
    this._listeners.push(listener);
    return () => {
      const pos = this._listeners.indexOf(listener);
      if (pos >= 0) this._listeners.splice(pos, 1);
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
