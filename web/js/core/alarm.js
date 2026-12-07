// 分级声光与语音提醒，基于 Web Audio 合成蜂鸣与浏览器 TTS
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

    // voices 异步加载完后清掉缓存，等下次播报再挑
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
    if (this.masterGain) {
      this.masterGain.gain.value = flag ? 0 : 1;
    }
  }

  // 得放进用户点击/按键回调里调，否则 autoplay 策略会把 AudioContext 挂住
  async unlock() {
    try {
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || /** @type {any} */ (window).webkitAudioContext;
        if (!AudioCtx) return false;
        this.ctx = new AudioCtx();
        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.value = 1;
        this.masterGain.connect(this.ctx.destination);
      }
      if (this.ctx.state === 'suspended') {
        // 遇到过 resume 死等不返回的环境，加个 1.5s 兜底
        await Promise.race([this.ctx.resume(), new Promise((ok) => setTimeout(ok, 1500))]);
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
      // 取消失败无所谓
    }
  }

  test(level = 'moderate') {
    const levelCfg = CONFIG.alarm.byLevel[level];
    if (!levelCfg || !levelCfg.beep) return;
    this.beepPattern(levelCfg.beep);
  }

  // 冷却期内同级只回 suppressed 记录不发声，升档的话直接放行
  update(level, ts, reason = '') {
    const alarmCfg = CONFIG.alarm;
    const prevLevel = this.lastLevel;
    const switched = level !== prevLevel;
    this.lastLevel = level;
    if (switched && level === 'awake') this._awakeSince = ts;

    if (!alarmCfg.enabled || !this.enabled) return null;
    if (level === 'awake') return this._maybeRecover(ts);

    const spec = alarmCfg.byLevel[level];
    if (!spec) return null;

    const prevFire = this.lastFireAt[level] || 0;
    const curRank = lvRank(level);
    const prevRank = lvRank(prevLevel);
    const escalated = switched && curRank > prevRank;
    const escalating = switched && prevRank >= 1 && curRank > prevRank;
    const tag = zhLevel(level);
    const suffix = reason ? ' · ' + reason : '';
    const severity = level === 'severe' ? 'danger' : 'warn';

    if (!escalated && ts - prevFire < spec.cooldownMs) {
      return {
        type: 'alarm',
        level: severity,
        alarmLevel: level,
        ts,
        escalated: false,
        suppressed: true,
        message: `${tag}疲劳重复事件（冷却期内，抑制提醒）${suffix}`,
      };
    }

    this.lastFireAt[level] = ts;
    this.fireCount++;
    this.fireCountByLevel[level] = (this.fireCountByLevel[level] || 0) + 1;
    if (this.activeSince == null) this.activeSince = ts;

    if (spec.beep) this.beepPattern(spec.beep);
    if (spec.speak) this.speak(spec.speak);
    if (alarmCfg.flashEnabled && typeof this.onVisualAlarm === 'function') {
      this.onVisualAlarm(level);
    }

    return {
      type: 'alarm',
      level: severity,
      alarmLevel: level,
      ts,
      escalated,
      escalating,
      count: this.fireCountByLevel[level],
      message: `${tag}疲劳报警${suffix}`,
    };
  }

  // 起音 12ms 淡入、尾音指数淡出，避免方波/硬切产生咔哒爆音
  // gain<=0 先挡掉，不然 exponentialRampToValueAtTime 传 0 会抛 RangeError
  beep({ freq = 880, durMs = 180, gain = 0.25, delayMs = 0 } = {}) {
    if (!this.ctx || !this.masterGain || this.muted || !(gain > 0)) return;
    const startAt = this.ctx.currentTime + delayMs / 1000;
    const sec = durMs / 1000;
    const osc = this.ctx.createOscillator();
    const amp = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, startAt);
    osc.frequency.linearRampToValueAtTime(freq * 1.06, startAt + sec);
    amp.gain.setValueAtTime(0.0001, startAt);
    amp.gain.exponentialRampToValueAtTime(gain, startAt + 0.012);
    amp.gain.exponentialRampToValueAtTime(0.0001, startAt + sec);
    osc.connect(amp);
    amp.connect(this.masterGain);
    osc.start(startAt);
    osc.stop(startAt + sec + 0.02);
  }

  // 现算三角波发声，省得挂音频资源
  beepPattern(spec) {
    const rapid = spec.times > 2;
    const step = rapid ? 150 : 220;
    const lenMs = rapid ? 130 : 180;
    for (let idx = 0; idx < spec.times; idx++) {
      this.beep({ freq: spec.freq, gain: spec.gain, durMs: lenMs, delayMs: idx * step });
    }
  }

  // 中文语音播报，正在念的时候新请求直接丢掉，免得打断叠加
  speak(text) {
    if (!CONFIG.alarm.speechEnabled || this.muted || !text || !('speechSynthesis' in window)) return;
    const tsNow = performance.now();
    if (tsNow < this._speakingUntil) return;
    try {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = 'zh-CN';
      const voice = this._pickVoice();
      if (voice) utterance.voice = voice;
      utterance.rate = voice && voice.localService === false ? 1.05 : 1.0;
      utterance.pitch = 1.0;
      utterance.volume = 1.0;
      // onend 偶尔丢回调，按字数估算个最晚结束时间
      this._speakingUntil = tsNow + Math.max(2000, text.length * 280);
      utterance.onend = () => {
        this._speakingUntil = 0;
      };
      window.speechSynthesis.speak(utterance);
    } catch {
      // TTS 报错别连累蜂鸣和闪烁
    }
  }

  // 回到清醒满 1.2s 才发恢复通知，避免分数刚掉下来又弹回去时反复提示
  _maybeRecover(ts) {
    if (this.activeSince == null || ts - this._awakeSince < 1200) return null;
    const span = this._awakeSince - this.activeSince;
    this.activeSince = null;
    this._awakeSince = null;
    if (span < 500) return null;
    const recovery = {
      type: 'recovery',
      level: 'ok',
      ts,
      durationMs: span,
      message: `已恢复清醒，本次疲劳段持续 ${Math.round(span / 100) / 10} 秒`,
    };
    if (typeof this.onRecovery === 'function') this.onRecovery(recovery);
    return recovery;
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
  return lv === 'severe' ? '重度' : lv === 'moderate' ? '中度' : '轻度';
}

// 优先挑自然/神经中文语音，没有的话按 zh-CN 和云端语音顺位兜底
function pickZhVoice() {
  const list = window.speechSynthesis.getVoices();
  let best = null;
  let topScore = -1;
  for (const item of list) {
    if (!/^zh/i.test(item.lang || '')) continue;
    const voiceName = (item.name || '').toLowerCase();
    let score = 0;
    if (/natural|neural/.test(voiceName)) score += 100;
    else if (/xiaoxiao|yunxi|yunyang|晓晓|云希|云扬/.test(voiceName)) score += 12;
    if (/^zh[-_]cn/i.test(item.lang || '')) score += 20;
    if (item.localService === false) score += 4;
    if (score > topScore) {
      topScore = score;
      best = item;
    }
  }
  return best;
}
