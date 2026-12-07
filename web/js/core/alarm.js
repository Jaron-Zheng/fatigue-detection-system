import { CONFIG } from '../config.js';

export class AlarmSystem {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.lastFireAt = { awake: 0, mild: 0, moderate: 0, severe: 0 };
    this.lastLevel = 'awake';
    this.enabled = true;
    this.muted = false;
    this.fireCount = 0;
    this.fireCountByLevel = { mild: 0, moderate: 0, severe: 0 };
    this.activeSince = null;
    this._awakeSince = null;
    this.onRecovery = null;
    this.onVisualAlarm = null;
    this._speakingUntil = 0;

    // 语音列表异步回来时清掉缓存，下次重挑
    if ('speechSynthesis' in window && typeof speechSynthesis.addEventListener === 'function') {
      speechSynthesis.addEventListener('voiceschanged', () => {
        this._voice = undefined;
      });
    }
  }

  get audioReady() {
    return !!this.ctx && this.ctx.state === 'running';
  }

  setMuted(flag) {
    this.muted = flag;
    if (this.masterGain) this.masterGain.gain.value = flag ? 0 : 1;
  }

  // 必须在用户交互回调里调，不然浏览器自动播放策略会卡住 AudioContext
  async unlock() {
    try {
      if (!this.ctx) {
        const Ctor = window.AudioContext || /** @type {any} */ (window).webkitAudioContext;
        if (!Ctor) return false;
        this.ctx = new Ctor();
        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.value = 1;
        this.masterGain.connect(this.ctx.destination);
      }
      if (this.ctx.state === 'suspended') {
        // 某些环境 resume 会一直挂着不 resolve，设个 1.5s 超时兜底
        await Promise.race([
          this.ctx.resume(),
          new Promise((done) => setTimeout(done, 1500)),
        ]);
      }
      return this.ctx.state === 'running';
    } catch {
      return false;
    }
  }

  reset() {
    this.lastFireAt = { awake: 0, mild: 0, moderate: 0, severe: 0 };
    this.lastLevel = 'awake';
    this.fireCount = 0;
    this.fireCountByLevel = { mild: 0, moderate: 0, severe: 0 };
    this.activeSince = null;
    this._awakeSince = null;
    this._speakingUntil = 0;
    try {
      if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    } catch {
      // ignore
    }
  }

  test(level = 'moderate') {
    const rule = CONFIG.alarm.byLevel[level];
    if (rule && rule.beep) this.beepPattern(rule.beep);
  }

  // 分级报警：同级冷却期内只记 suppressed 不响；等级升高直接绕过冷却
  update(level, ts, reason = '') {
    const cfg = CONFIG.alarm;
    const prev = this.lastLevel;
    const changed = level !== prev;
    this.lastLevel = level;
    if (changed && level === 'awake') this._awakeSince = ts;

    if (!cfg.enabled || !this.enabled) return null;
    if (level === 'awake') return this._maybeRecover(ts);

    const rule = cfg.byLevel[level];
    if (!rule) return null;

    const lastAt = this.lastFireAt[level] || 0;
    const curRank = lvRank(level);
    const prevRank = lvRank(prev);
    const escalated = changed && curRank > prevRank;
    const escalating = changed && prevRank >= 1 && curRank > prevRank;
    const lvText = zhLevel(level);
    const tail = reason ? ' · ' + reason : '';

    if (!escalated && ts - lastAt < rule.cooldownMs) {
      return {
        type: 'alarm',
        level: level === 'severe' ? 'danger' : 'warn',
        alarmLevel: level,
        ts,
        escalated: false,
        suppressed: true,
        message: `${lvText}疲劳重复事件（冷却期内，抑制提醒）${tail}`,
      };
    }

    this.lastFireAt[level] = ts;
    this.fireCount++;
    this.fireCountByLevel[level] = (this.fireCountByLevel[level] || 0) + 1;
    if (this.activeSince == null) this.activeSince = ts;

    if (rule.beep) this.beepPattern(rule.beep);
    if (rule.speak) this.speak(rule.speak);
    if (cfg.flashEnabled && typeof this.onVisualAlarm === 'function') {
      this.onVisualAlarm(level);
    }

    return {
      type: 'alarm',
      level: level === 'severe' ? 'danger' : 'warn',
      alarmLevel: level,
      ts,
      escalated,
      escalating,
      count: this.fireCountByLevel[level],
      message: `${lvText}疲劳报警${tail}`,
    };
  }

  // gain<=0 必须提前拦掉，exponentialRampToValueAtTime 碰到 0 直接抛 RangeError
  beep({ freq = 880, durMs = 180, gain = 0.25, delayMs = 0 } = {}) {
    if (!this.ctx || !this.masterGain || this.muted || !(gain > 0)) return;
    const t0 = this.ctx.currentTime + delayMs / 1000;
    const dur = durMs / 1000;
    const osc = this.ctx.createOscillator();
    const env = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, t0);
    osc.frequency.linearRampToValueAtTime(freq * 1.06, t0 + dur);
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.exponentialRampToValueAtTime(gain, t0 + 0.012);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(env);
    env.connect(this.masterGain);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }

  // 蜂鸣用 Web Audio 现场合成三角波，不依赖音频文件
  beepPattern(spec) {
    const gap = spec.times > 2 ? 150 : 220;
    const durMs = spec.times > 2 ? 130 : 180;
    for (let i = 0; i < spec.times; i++) {
      this.beep({ freq: spec.freq, gain: spec.gain, durMs, delayMs: i * gap });
    }
  }

  speak(text) {
    if (!CONFIG.alarm.speechEnabled || this.muted || !text) return;
    if (!('speechSynthesis' in window)) return;
    const now = performance.now();
    if (now < this._speakingUntil) return;
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'zh-CN';
      const v = this._pickVoice();
      if (v) u.voice = v;
      u.rate = v && v.localService === false ? 1.05 : 1.0;
      u.pitch = 1.0;
      u.volume = 1.0;
      // 有些浏览器 onend 偶尔不触发，用字数估个上限兜住
      this._speakingUntil = now + Math.max(2000, text.length * 280);
      u.onend = () => {
        this._speakingUntil = 0;
      };
      window.speechSynthesis.speak(u);
    } catch {
      // 语音挂了不影响蜂鸣和视觉提示
    }
  }

  _maybeRecover(ts) {
    if (this.activeSince == null) return null;
    if (ts - this._awakeSince < 1200) return null;
    const dur = this._awakeSince - this.activeSince;
    this.activeSince = null;
    this._awakeSince = null;
    if (dur < 500) return null;
    const evt = {
      type: 'recovery',
      level: 'ok',
      ts,
      durationMs: dur,
      message: `已恢复清醒，本次疲劳段持续 ${Math.round(dur / 100) / 10} 秒`,
    };
    if (typeof this.onRecovery === 'function') this.onRecovery(evt);
    return evt;
  }

  _pickVoice() {
    if (this._voice === undefined) {
      this._voice = pickZhVoice();
    }
    return this._voice;
  }
}

function lvRank(lv) {
  return ['awake', 'mild', 'moderate', 'severe'].indexOf(lv);
}

function zhLevel(lv) {
  if (lv === 'severe') return '重度';
  if (lv === 'moderate') return '中度';
  return '轻度';
}

function pickZhVoice() {
  const all = window.speechSynthesis.getVoices();
  let best = null;
  let bestScore = -1;
  for (let i = 0; i < all.length; i++) {
    const v = all[i];
    if (!/^zh/i.test(v.lang || '')) continue;
    const name = (v.name || '').toLowerCase();
    let score = 0;
    if (/natural|neural/.test(name)) score += 100;
    else if (/xiaoxiao|yunxi|yunyang|晓晓|云希|云扬/.test(name)) score += 12;
    if (/^zh[-_]cn/i.test(v.lang || '')) score += 20;
    if (v.localService === false) score += 4;
    if (score > bestScore) {
      bestScore = score;
      best = v;
    }
  }
  return best;
}
