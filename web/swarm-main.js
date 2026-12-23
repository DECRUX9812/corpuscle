/* ══════════════════════════════════════════════════════════════════════════
   CORPUSCLE: SWARM — game shell (plain script, no imports, no network)
   Loads swarm.wasm from the embedded base64, owns the five wasm buffers,
   runs the fixed 1/60 loop, maps pointer → focus breach, drives HUD/reticle,
   popups, banners, end screens and a small WebAudio synth.
   Contract: swarm/ABI.md
   ══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  /* ── Constants ─────────────────────────────────────────────────────────── */
  var N_RBC = 1600, N_PLT = 220, N_SWARM = 32, N_BREACH = 7, N_GAME = 16;
  var RBC_N = N_RBC * 12, PLT_N = N_PLT * 12, SWARM_N = N_SWARM * 8, BREACH_N = N_BREACH * 12;
  var B_STRIDE = 12;
  var FIXED_DT = 1 / 60;
  var MAX_STEPS = 3;
  var TOTAL_WAVES = 5;
  var COMBO_WINDOW = 5.5;          /* matches core comboTimer reset */
  var DEFAULT_SEED = 0xC0FFEE;     /* fixed default for reproducibility */
  var MUTE_KEY = 'corpuscle-swarm-mute';

  /* ── Story: THE LAST CLOT (display only; Blood's 5 waves stay untouched) ── */
  var CHAPTERS = [
    { title: 'THE FIRST TEAR', time: '03:07', mood: '',
      line: 'Impact. The endothelium splits. Seal it before the next wave hits.',
      radio: 'BP 78/44, pulse 124. O-neg\'s running. Where\'s that clot?' },
    { title: 'PRESSURE DROP', time: '03:09', mood: '',
      line: 'The first clot held. Another tear opens upstream.',
      radio: 'BP 76/42, pulse 128. O-neg is in. Keep her full.' },
    { title: 'THE CASCADE', time: '03:11', mood: '',
      line: 'Thrombin is catching. More platelets are answering.',
      radio: 'We\'re moving her to OR 2. Thirty seconds, platelets.' },
    { title: 'RUPTURE', time: '03:14', mood: 'crimson',
      line: 'A weak wall gives way. This one will be bigger.',
      radio: 'She\'s fading. BP 68/40. I need that bleed stopped.' },
    { title: 'THE LAST WALL', time: '03:17', mood: 'crimson',
      line: 'One last surge. Thirty-two platelets. This is the line.',
      radio: 'They\'re opening Bay 2. Give me everything you\'ve got.' }
  ];
  /* One-line radio ticker keyed to chapter start (index = wave - 1). */
  var WAVE_TICKER = [
    'BP 78/44, pulse 124. O-neg\'s running. Where\'s that clot?',
    'She\'s tachycardic. More leaks in the leg.',
    'We\'re prepping OR 2. Keep her pressure up.',
    'BP 68/40. I need that bleed stopped.',
    'They\'re opening Bay 2. Give me everything you\'ve got.'
  ];
  /* Patient vitals are derived display-only from blood volume (0..100):
       BP systolic  = round(56 + 0.48 * blood)
       BP diastolic = round(34 + 0.28 * blood)
       HR           = round(72 + (100 - blood) * 0.62)   */
  function deriveVitals(blood) {
    var b = clamp(blood, 0, 100);
    return { sys: Math.round(56 + 0.48 * b), dia: Math.round(34 + 0.28 * b), hr: Math.round(72 + (100 - b) * 0.62) };
  }

  /* ── Small helpers ─────────────────────────────────────────────────────── */
  function $(id) { return document.getElementById(id); }
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function fmtInt(n) {
    n = Math.round(Number(n) || 0);
    return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }
  function fmtTime(s) {
    s = Math.max(0, Math.floor(Number(s) || 0));
    var m = Math.floor(s / 60), ss = s % 60;
    return m + ':' + (ss < 10 ? '0' : '') + ss;
  }
  function fmtSeed(seed) { return '0x' + (seed >>> 0).toString(16).toUpperCase().padStart(8, '0'); }

  var mqReduce = (window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null);
  var reduceMotion = !!(mqReduce && mqReduce.matches);
  if (mqReduce) {
    try {
      if (mqReduce.addEventListener) mqReduce.addEventListener('change', function (e) { reduceMotion = !!e.matches; });
      else if (mqReduce.addListener) mqReduce.addListener(function (e) { reduceMotion = !!e.matches; });
    } catch (e) { /* ignore */ }
  }

  /* ── DOM refs ──────────────────────────────────────────────────────────── */
  var E = {
    canvas: $('swarm-canvas'), danger: $('danger-vignette'), sealFlash: $('seal-flash'),
    topActions: $('top-actions'), btnMute: $('btn-mute'), btnPause: $('btn-pause'),
    hud: $('hud'), hudWave: $('hud-wave'), waveSub: $('wave-sub'), wavePips: $('wave-pips'), hudChapter: $('hud-chapter'),
    hudScore: $('hud-score'), combo: $('combo'), hudCombo: $('hud-combo'), comboFill: $('combo-timer-fill'),
    bloodCard: $('blood-card'), bloodPct: $('blood-pct'), bloodNum: $('blood-num'), bloodBar: $('blood-bar'),
    bloodFill: $('blood-fill'), bloodNote: $('blood-note'),
    vitals: $('patient-vitals'), vitalBp: $('vital-bp'), vitalHr: $('vital-hr'),
    radioTicker: $('radio-ticker'), radioLine: $('radio-line'),
    breachCard: $('breach-card'), breachNum: $('breach-num'), breachSub: $('breach-sub'),
    reticle: $('reticle'), retLabel: $('reticle-label'),
    popups: $('popups'), banner: $('banner'), bannerK: $('banner-k'), bannerTitle: $('banner-title'), bannerSub: $('banner-sub'),
    startScreen: $('start-screen'), pauseScreen: $('pause-screen'), winScreen: $('win-screen'), loseScreen: $('lose-screen'),
    chapterCard: $('chapter-card'), chapterNo: $('chapter-no'), chapterTime: $('chapter-time'),
    chapterTitle: $('chapter-title'), chapterLine: $('chapter-line'), chapterRadioText: $('chapter-radio-text'),
    btnStoryContinue: $('btn-story-continue'),
    btnStart: $('btn-start'), btnNewDrop: $('btn-new-drop'), seedReadout: $('seed-readout'),
    btnResume: $('btn-resume'), btnRestart: $('btn-restart'), btnPauseNew: $('btn-pause-new'),
    btnAgain: $('btn-again'), btnWinNew: $('btn-win-new'), btnRetry: $('btn-retry'), btnLoseNew: $('btn-lose-new'),
    winScore: $('win-score'), winBlood: $('win-blood'), winCombo: $('win-combo'), winTime: $('win-time'),
    loseScore: $('lose-score'), loseWave: $('lose-wave'), loseSealed: $('lose-sealed'), loseCombo: $('lose-combo'),
    boot: $('boot'), fatal: $('fatal'), fatalText: $('fatal-text'),
    srStatus: $('sr-status'), srAlert: $('sr-alert')
  };

  /* ── State ─────────────────────────────────────────────────────────────── */
  var S = {
    W: null, renderer: null, ptrs: null, views: null, memBuf: null, memObserved: null,
    seed: DEFAULT_SEED, step: 0, screen: 'boot', ready: false, fatalShown: false, error: null,
    pointer: { x: (window.innerWidth || 1) / 2, y: (window.innerHeight || 1) * 0.46, has: false },
    holdPointer: false, holdKey: false, activePointerId: null,
    focus: 7, focusPos: { x: 0, y: 0 }, lastFocusForPop: null,
    ret: { x: 0, y: 0, init: false }, retFill: -1,
    shake: 0, lastNow: null, lastRenderT: null, acc: 0, dt: 0,
    prev: null, runId: 0, tickAcc: 0, heartAcc: 0, hasStarted: false,
    storyHold: false, storyWave: 1, radioText: '', radioBase: '', radioCritText: '', radioSfxAt: 0, beepAcc: 0,
    hud: {}, events: { bannerTimer: 0, flashTimer: 0, endTimer: 0 },
    frame: null
  };

  var muted = false;

  /* ══════════════════════════════════════════════════════════════════════════
     WebAudio synth — created only after a Start / explicit gesture, subtle.
     ══════════════════════════════════════════════════════════════════════════ */
  var Sfx = (function () {
    var ctx = null, master = null, comp = null, noiseBuf = null, isMuted = false;
    var AC = window.AudioContext || window.webkitAudioContext;

    function ensure() {
      if (ctx) return ctx;
      if (!AC) return null;
      try {
        ctx = new AC({ latencyHint: 'interactive' });
        comp = ctx.createDynamicsCompressor();
        try {
          comp.threshold.value = -20; comp.knee.value = 20; comp.ratio.value = 5;
          comp.attack.value = 0.004; comp.release.value = 0.2;
        } catch (e) { /* optional */ }
        master = ctx.createGain();
        master.gain.value = isMuted ? 0 : 0.6;
        master.connect(comp); comp.connect(ctx.destination);
        var len = Math.floor(ctx.sampleRate * 1.4);
        noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
        var d = noiseBuf.getChannelData(0);
        for (var i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      } catch (err) { ctx = null; master = null; noiseBuf = null; return null; }
      return ctx;
    }
    function ready() { return !!ctx && !isMuted && ctx.state !== 'closed'; }
    function tnow() { return ctx.currentTime; }

    function tone(o) {
      if (!ready()) return;
      try {
        var t0 = tnow() + (o.at || 0);
        var dur = Math.max(0.03, o.dur || 0.2);
        var osc = ctx.createOscillator(), g = ctx.createGain();
        osc.type = o.type || 'sine';
        osc.frequency.setValueAtTime(Math.max(20, o.freq), t0);
        if (o.to) osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.to), t0 + dur);
        if (o.detune) osc.detune.setValueAtTime(o.detune, t0);
        var vol = Math.max(0.0001, o.vol == null ? 0.1 : o.vol);
        var a = Math.max(0.002, o.a == null ? 0.006 : o.a);
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.linearRampToValueAtTime(vol, t0 + Math.min(a, dur * 0.8));
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
        osc.connect(g); g.connect(master);
        osc.start(t0); osc.stop(t0 + dur + 0.03);
        osc.onended = function () { try { osc.disconnect(); g.disconnect(); } catch (e) { } };
      } catch (e) { /* audio must never break gameplay */ }
    }

    function noise(o) {
      if (!ready() || !noiseBuf) return;
      try {
        var t0 = tnow() + (o.at || 0);
        var dur = Math.max(0.03, o.dur || 0.2);
        var src = ctx.createBufferSource(); src.buffer = noiseBuf; src.loop = true;
        var f = ctx.createBiquadFilter();
        f.type = o.filter || 'bandpass';
        f.frequency.setValueAtTime(Math.max(30, o.freq || 1200), t0);
        if (o.to) f.frequency.exponentialRampToValueAtTime(Math.max(30, o.to), t0 + dur);
        f.Q.value = o.q == null ? 0.8 : o.q;
        var g = ctx.createGain();
        var vol = Math.max(0.0001, o.vol == null ? 0.08 : o.vol);
        var a = Math.max(0.002, o.a == null ? 0.005 : o.a);
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.linearRampToValueAtTime(vol, t0 + Math.min(a, dur * 0.8));
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
        src.connect(f); f.connect(g); g.connect(master);
        src.start(t0); src.stop(t0 + dur + 0.03);
        src.onended = function () { try { src.disconnect(); f.disconnect(); g.disconnect(); } catch (e) { } };
      } catch (e) { /* ignore */ }
    }

    var api = {
      unlock: function () {
        var c = ensure();
        if (c && c.state === 'suspended') { try { c.resume(); } catch (e) { } }
        return c;
      },
      initMuted: function (m) { isMuted = !!m; if (ctx && master) { try { master.gain.value = isMuted ? 0 : 0.6; } catch (e) { } } },
      isMuted: function () { return isMuted; },
      state: function () { return ctx ? ctx.state : 'none'; },
      setMuted: function (m) {
        isMuted = !!m;
        if (ctx && master) {
          try { master.gain.setTargetAtTime(isMuted ? 0 : 0.6, ctx.currentTime, 0.025); }
          catch (e) { try { master.gain.value = isMuted ? 0 : 0.6; } catch (e2) { } }
        }
      },
      suspend: function () { if (ctx && ctx.state === 'running') { try { ctx.suspend(); } catch (e) { } } },
      resume: function () { if (ctx && ctx.state === 'suspended') { try { ctx.resume(); } catch (e) { } } },

      start: function () {
        if (!ready()) return;
        noise({ filter: 'bandpass', freq: 340, to: 1700, dur: 0.42, vol: 0.055, q: 0.7 });
        tone({ type: 'sine', freq: 261.6, at: 0.02, dur: 0.42, vol: 0.07 });
        tone({ type: 'sine', freq: 392, at: 0.12, dur: 0.5, vol: 0.08 });
        tone({ type: 'triangle', freq: 523.25, at: 0.2, dur: 0.55, vol: 0.055 });
      },
      blip: function (freq, vol) {
        if (!ready()) return;
        tone({ type: 'sine', freq: freq || 520, dur: 0.07, vol: vol || 0.035, a: 0.004 });
      },
      tick: function (progress) {
        if (!ready()) return;
        var p = clamp(progress || 0, 0, 1);
        tone({ type: 'sine', freq: 620 + p * 640, to: 700 + p * 760, dur: 0.055, vol: 0.034, a: 0.004 });
        noise({ filter: 'bandpass', freq: 2400 + p * 1800, dur: 0.035, vol: 0.012, q: 1.4 });
      },
      seal: function (combo) {
        if (!ready()) return;
        var c = clamp(combo || 1, 1, 5);
        tone({ type: 'sine', freq: 560, to: 150, dur: 0.14, vol: 0.34, a: 0.003 });
        noise({ filter: 'bandpass', freq: 2100, to: 520, dur: 0.11, vol: 0.13, q: 1.1 });
        var semis = [0, 2, 4, 7, 9, 12][Math.min(c - 1, 5)];
        var base = 392 * Math.pow(2, semis / 12);
        tone({ type: 'triangle', freq: base, at: 0.02, dur: 0.62, vol: 0.105, a: 0.01 });
        tone({ type: 'sine', freq: base * 1.25, at: 0.055, dur: 0.58, vol: 0.08 });
        tone({ type: 'sine', freq: base * 1.5, at: 0.09, dur: 0.66, vol: 0.065 });
        if (c >= 3) tone({ type: 'sine', freq: base * 2, at: 0.12, dur: 0.55, vol: 0.05 });
        if (c >= 4) tone({ type: 'triangle', freq: base * 3, at: 0.16, dur: 0.42, vol: 0.028 });
      },
      alarm: function () {
        if (!ready()) return;
        var ats = [0, 0.17];
        for (var i = 0; i < ats.length; i++) {
          tone({ type: 'triangle', freq: 196, to: 148, at: ats[i], dur: 0.16, vol: 0.15, a: 0.012 });
          noise({ filter: 'lowpass', freq: 620, at: ats[i], dur: 0.14, vol: 0.04, q: 0.7 });
        }
      },
      waveUp: function (wave) {
        if (!ready()) return;
        var w = clamp(wave || 1, 1, 5);
        var root = 261.6 * Math.pow(2, ((w - 1) / 12) * 0.5);
        var steps = [0, 4, 7, 12];
        for (var i = 0; i < steps.length; i++) {
          var f = root * Math.pow(2, steps[i] / 12);
          tone({ type: 'sine', freq: f, at: i * 0.075, dur: 0.36, vol: 0.082, a: 0.012 });
          tone({ type: 'triangle', freq: f * 2, at: i * 0.075 + 0.01, dur: 0.24, vol: 0.024, a: 0.008 });
        }
        noise({ filter: 'highpass', freq: 1400, to: 3200, dur: 0.4, vol: 0.024, q: 0.5 });
      },
      waveClear: function () {
        if (!ready()) return;
        tone({ type: 'sine', freq: 523.25, dur: 0.5, vol: 0.07, a: 0.012 });
        tone({ type: 'sine', freq: 783.99, at: 0.1, dur: 0.6, vol: 0.06, a: 0.012 });
        tone({ type: 'triangle', freq: 1046.5, at: 0.19, dur: 0.55, vol: 0.032, a: 0.01 });
        noise({ filter: 'bandpass', freq: 600, to: 2600, dur: 0.5, vol: 0.026, q: 0.6 });
      },
      rupture: function () {
        if (!ready()) return;
        tone({ type: 'sine', freq: 120, to: 42, dur: 0.75, vol: 0.48, a: 0.004 });
        tone({ type: 'sawtooth', freq: 142, to: 78, detune: -18, dur: 0.42, vol: 0.06, a: 0.004 });
        noise({ filter: 'lowpass', freq: 1000, to: 110, dur: 0.62, vol: 0.24, q: 0.9 });
        noise({ filter: 'bandpass', freq: 1800, to: 300, dur: 0.3, vol: 0.09, q: 1.2 });
      },
      win: function () {
        if (!ready()) return;
        var notes = [523.25, 659.25, 783.99, 1046.5, 1318.5, 1567.98];
        for (var i = 0; i < notes.length; i++) {
          tone({ type: 'triangle', freq: notes[i], at: i * 0.105, dur: 1.35, vol: 0.09, a: 0.01 });
          tone({ type: 'sine', freq: notes[i] * 2, at: i * 0.105 + 0.01, dur: 0.9, vol: 0.028, a: 0.01 });
        }
        tone({ type: 'sine', freq: 130.81, at: 0.05, dur: 2.4, vol: 0.075, a: 0.3 });
        tone({ type: 'sine', freq: 196, at: 0.05, dur: 2.4, vol: 0.05, a: 0.3 });
        tone({ type: 'sine', freq: 329.63, at: 0.05, dur: 2.4, vol: 0.045, a: 0.35 });
        noise({ filter: 'highpass', freq: 3600, to: 6400, dur: 1.6, vol: 0.018, q: 0.4, a: 0.4 });
      },
      lose: function () {
        if (!ready()) return;
        var notes = [392, 329.63, 261.63, 220, 164.81, 130.81];
        for (var i = 0; i < notes.length; i++) {
          tone({ type: 'triangle', freq: notes[i], at: i * 0.19, dur: 0.95, vol: 0.105, a: 0.02 });
          tone({ type: 'sine', freq: notes[i] * 0.5, at: i * 0.19, dur: 0.9, vol: 0.065, a: 0.03 });
        }
        tone({ type: 'sine', freq: 92, to: 38, at: 0.55, dur: 1.1, vol: 0.22, a: 0.02 });
        noise({ filter: 'lowpass', freq: 500, to: 90, dur: 1.2, vol: 0.085, q: 0.6, a: 0.05 });
      },
      radio: function () {
        if (!ready()) return;
        noise({ filter: 'bandpass', freq: 2100, to: 900, dur: 0.06, vol: 0.022, q: 1.3, a: 0.003 });
        tone({ type: 'triangle', freq: 740, to: 780, dur: 0.045, vol: 0.016, a: 0.003 });
      },
      chapter: function () {
        if (!ready()) return;
        /* radio squelch + a low cinematic swell + two soft tones */
        noise({ filter: 'bandpass', freq: 520, to: 1900, dur: 0.17, vol: 0.045, q: .8 });
        noise({ filter: 'highpass', freq: 2400, to: 3600, dur: 0.09, vol: 0.02, q: .6, at: 0.02 });
        tone({ type: 'sine', freq: 98, to: 65.4, dur: 0.95, vol: 0.075, a: 0.05 });
        tone({ type: 'sine', freq: 196, at: 0.09, dur: 0.62, vol: 0.05, a: 0.02 });
        tone({ type: 'triangle', freq: 392, at: 0.09, dur: 0.55, vol: 0.032, a: 0.012 });
        tone({ type: 'sine', freq: 587.33, at: 0.2, dur: 0.62, vol: 0.028, a: 0.02 });
      },
      monitor: function (strength) {
        if (!ready()) return;
        var st = clamp(strength || 0.5, 0.25, 1);
        tone({ type: 'sine', freq: 988, dur: 0.06, vol: 0.03 * st, a: 0.004 });
        tone({ type: 'sine', freq: 988, at: 0.11, dur: 0.045, vol: 0.018 * st, a: 0.004 });
      },
      heartbeat: function (strength) {
        if (!ready()) return;
        var st = clamp(strength || 0.5, 0.3, 1);
        tone({ type: 'sine', freq: 62, to: 42, dur: 0.14, vol: 0.15 * st, a: 0.008 });
        tone({ type: 'sine', freq: 54, to: 38, at: 0.16, dur: 0.13, vol: 0.09 * st, a: 0.01 });
      }
    };
    return api;
  })();

  /* ══════════════════════════════════════════════════════════════════════════
     Seed + URL hash
     ══════════════════════════════════════════════════════════════════════════ */
  function parseSeedFromURL() {
    var raw = null;
    try {
      var h = (location.hash || '').replace(/^#/, '');
      var q = (location.search || '').replace(/^\?/, '');
      var mh = /(?:^|&)seed=([^&]+)/i.exec(h);
      var mq = /(?:^|&)seed=([^&]+)/i.exec(q);
      if (mq) raw = mq[1]; else if (mh) raw = mh[1];
    } catch (e) { return null; }
    if (raw == null) return null;
    try { raw = decodeURIComponent(raw); } catch (e) { }
    var n;
    if (/^0x[0-9a-f]+$/i.test(raw)) n = parseInt(raw, 16);
    else if (/^[0-9]+$/.test(raw)) n = parseInt(raw, 10);
    else {
      n = 2166136261;
      for (var i = 0; i < raw.length; i++) { n ^= raw.charCodeAt(i); n = Math.imul(n, 16777619); }
      n = n >>> 0;
    }
    if (!Number.isFinite(n)) return null;
    return (Math.trunc(n) >>> 0);
  }

  function writeSeedHash() {
    var want = '#seed=' + (S.seed >>> 0);
    try {
      if (location.hash !== want) history.replaceState(null, '', want);
    } catch (e) {
      try { location.hash = want; } catch (e2) { }
    }
  }

  function updateSeedLabels() {
    var txt = fmtSeed(S.seed);
    var slots = document.querySelectorAll('.seed-slot');
    for (var i = 0; i < slots.length; i++) {
      if (slots[i].textContent !== txt) slots[i].textContent = txt;
    }
  }

  function setSeed(seed, opts) {
    opts = opts || {};
    var n = Number(seed);
    if (!Number.isFinite(n)) n = DEFAULT_SEED;
    S.seed = (Math.trunc(n) >>> 0);
    updateSeedLabels();
    if (opts.sync !== false) writeSeedHash();
    return S.seed;
  }

  function randomSeed() {
    try {
      if (window.crypto && crypto.getRandomValues) {
        var a = new Uint32Array(1);
        crypto.getRandomValues(a);
        return (a[0] >>> 0) || 1;
      }
    } catch (e) { }
    return ((Math.random() * 0xffffffff) >>> 0) || 1;
  }

  /* ══════════════════════════════════════════════════════════════════════════
     WebAssembly: load, allocate five buffers, bind views
     ══════════════════════════════════════════════════════════════════════════ */
  async function loadWasm() {
    var el = $('swarm-wasm-data');
    var data = el ? String(el.textContent || '').replace(/\s+/g, '') : '';
    if (!data) throw new Error('The embedded WebAssembly module is empty. Build swarm.html with build.py.');
    var raw = atob(data);
    var bytes = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    var res = await WebAssembly.instantiate(bytes, {});
    var W = res && res.instance ? res.instance.exports : (res && res.exports);
    if (!W) throw new Error('WebAssembly returned no exports.');
    if (typeof W.__wasm_call_ctors === 'function') W.__wasm_call_ctors();
    var need = ['memory', 'blood_alloc', 'swarm_init', 'swarm_step'];
    for (var k = 0; k < need.length; k++) {
      if (!W[need[k]]) throw new Error('swarm.wasm is missing the export "' + need[k] + '".');
    }
    return W;
  }

  function allocFloats(W, n) {
    var ptr = W.blood_alloc(n * 4, 16) >>> 0;
    if (!ptr) throw new Error('WebAssembly buffer allocation failed.');
    return { ptr: ptr, n: n };
  }

  function sliceArgs() {
    var p = S.ptrs;
    return [p.rbc.ptr, p.rbc.n, p.plt.ptr, p.plt.n, p.swarm.ptr, p.swarm.n,
      p.breach.ptr, p.breach.n, p.game.ptr, p.game.n];
  }

  function refreshViews() {
    if (!S.W || !S.ptrs) return S.views;
    var buf = S.W.memory.buffer, p = S.ptrs;
    if (buf !== S.memBuf || !S.views) {
      S.memBuf = buf;
      S.views = {
        rbc: new Float32Array(buf, p.rbc.ptr, p.rbc.n),
        plt: new Float32Array(buf, p.plt.ptr, p.plt.n),
        swarm: new Float32Array(buf, p.swarm.ptr, p.swarm.n),
        breach: new Float32Array(buf, p.breach.ptr, p.breach.n),
        game: new Float32Array(buf, p.game.ptr, p.game.n)
      };
    }
    return S.views;
  }

  function createRenderer() {
    if (!window.SwarmRenderer || typeof window.SwarmRenderer.create !== 'function') {
      throw new Error('The 3D renderer script did not load.');
    }
    var R = window.SwarmRenderer.create(E.canvas, {});
    if (!R || R.ok === false || typeof R.render !== 'function' || typeof R.project !== 'function') {
      throw new Error('WebGL2 could not start the 3D renderer.');
    }
    return R;
  }

  /* ══════════════════════════════════════════════════════════════════════════
     Projection, focus and hold
     ══════════════════════════════════════════════════════════════════════════ */
  function projectWorld(x, y, z) {
    var R = S.renderer;
    if (!R) return null;
    var p;
    try { p = R.project(x, y, z); } catch (e) { return null; }
    if (!p || p.visible === false) return null;
    var nx = +p.x, ny = +p.y;
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) return null;
    return { x: nx * window.innerWidth, y: ny * window.innerHeight };
  }

  function projectBreach(i) {
    if (!S.views) return null;
    var b = S.views.breach, o = i * B_STRIDE;
    return projectWorld(b[o], b[o + 1], b[o + 2]);
  }

  /* Generous targeting radius: ≈130 CSS px at 1080p, scales with the smaller viewport edge. */
  function focusRadius() {
    return clamp(0.12 * Math.min(window.innerWidth, window.innerHeight), 64, 132);
  }

  function computeFocus(px, py, stickyIndex) {
    var v = refreshViews();
    if (!v) return { index: 7, x: px, y: py };
    var b = v.breach, rad = focusRadius();
    var best = 7, bestD = Infinity, bx = px, by = py;
    for (var i = 0; i < N_BREACH; i++) {
      var o = i * B_STRIDE;
      if ((b[o + 3] | 0) !== 1) continue; /* only bleeding breaches are sealable */
      var p = projectWorld(b[o], b[o + 1], b[o + 2]);
      if (!p) continue;
      var dx = p.x - px, dy = p.y - py;
      var d = Math.sqrt(dx * dx + dy * dy);
      if (i === stickyIndex) d -= rad * 0.08; /* slight stickiness to the current target */
      if (d <= rad && d < bestD) { bestD = d; best = i; bx = p.x; by = p.y; }
    }
    return { index: best, x: bx, y: by };
  }

  function holdActive() { return !!(S.holdPointer || S.holdKey); }

  /* ══════════════════════════════════════════════════════════════════════════
     Live regions, popups, flashes, banners
     ══════════════════════════════════════════════════════════════════════════ */
  function announce(msg, urgent) {
    var el = urgent ? E.srAlert : E.srStatus;
    if (!el) return;
    try {
      clearTimeout(el._swT);
      el._swT = setTimeout(function () { el.textContent = ''; setTimeout(function () { el.textContent = msg; }, 20); }, 20);
    } catch (e) { el.textContent = msg; }
  }

  function clearTransientUI() {
    clearTimeout(S.events.bannerTimer);
    clearTimeout(S.events.flashTimer);
    if (E.popups) E.popups.textContent = '';
    if (E.banner) { E.banner.classList.remove('show'); E.banner.hidden = true; }
    if (E.sealFlash) E.sealFlash.classList.remove('go');
  }

  function popX(x, pad) { pad = pad == null ? 92 : pad; return clamp(x, pad, Math.max(pad, window.innerWidth - pad)); }
  function popY(y, padTop, padBot) { padTop = padTop == null ? 86 : padTop; padBot = padBot == null ? 100 : padBot; return clamp(y, padTop, Math.max(padTop, window.innerHeight - padBot)); }

  function spawnPop(kind, x, y, main, sub) {
    var layer = E.popups;
    if (!layer) return;
    while (layer.children.length >= 16) layer.removeChild(layer.firstElementChild);
    var el = document.createElement('div');
    el.className = 'pop ' + kind;
    el.style.left = x.toFixed(1) + 'px';
    el.style.top = y.toFixed(1) + 'px';
    var m = document.createElement('span');
    m.className = 'pop-main';
    m.textContent = main;
    el.appendChild(m);
    if (sub) {
      var s = document.createElement('span');
      s.className = 'pop-sub';
      s.textContent = sub;
      el.appendChild(s);
    }
    layer.appendChild(el);
    setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 1420);
  }

  function sealFlash(x, y) {
    var f = E.sealFlash;
    var fx = clamp(x, 0, window.innerWidth), fy = clamp(y, 0, window.innerHeight);
    if (f) {
      f.style.setProperty('--fx', (fx / Math.max(1, window.innerWidth) * 100).toFixed(1) + '%');
      f.style.setProperty('--fy', (fy / Math.max(1, window.innerHeight) * 100).toFixed(1) + '%');
      f.classList.remove('go');
      void f.offsetWidth;
      f.classList.add('go');
      clearTimeout(S.events.flashTimer);
      S.events.flashTimer = setTimeout(function () { f.classList.remove('go'); }, 560);
    }
    if (E.popups) {
      while (E.popups.children.length >= 20) E.popups.removeChild(E.popups.firstElementChild);
      var b = document.createElement('span');
      b.className = 'burst';
      b.style.left = fx.toFixed(1) + 'px';
      b.style.top = fy.toFixed(1) + 'px';
      E.popups.appendChild(b);
      setTimeout(function () { if (b.parentNode) b.parentNode.removeChild(b); }, 760);
    }
  }

  function showBanner(kind, kicker, title, sub, ms) {
    if (!E.banner) return;
    clearTimeout(S.events.bannerTimer);
    E.banner.dataset.kind = kind || 'wave';
    E.bannerK.textContent = kicker || '';
    E.bannerTitle.textContent = title || '';
    E.bannerSub.textContent = sub || '';
    E.banner.hidden = false;
    E.banner.classList.remove('show');
    void E.banner.offsetWidth;
    E.banner.classList.add('show');
    S.events.bannerTimer = setTimeout(function () {
      E.banner.classList.remove('show');
      E.banner.hidden = true;
    }, ms || 2150);
  }

  function bumpScore() {
    if (!E.hudScore) return;
    E.hudScore.classList.remove('bump');
    void E.hudScore.offsetWidth;
    E.hudScore.classList.add('bump');
  }
  function bumpCombo() {
    if (!E.combo) return;
    E.combo.classList.remove('pulse');
    void E.combo.offsetWidth;
    E.combo.classList.add('pulse');
  }

  /* ══════════════════════════════════════════════════════════════════════════
     Story shell (v2) — chapter cards, hold, radio ticker, epilogue triggers
     ══════════════════════════════════════════════════════════════════════════ */
  function chapterFor(wave) { return CHAPTERS[clamp(wave | 0, 1, TOTAL_WAVES) - 1]; }

  function setRadio(text, opts) {
    opts = opts || {};
    if (!text || S.radioText === text) return;
    S.radioText = text;
    if (E.radioLine) E.radioLine.textContent = text;
    if (!opts.silent) {
      if (E.radioTicker) {
        E.radioTicker.classList.remove('swap');
        void E.radioTicker.offsetWidth;
        E.radioTicker.classList.add('swap');
      }
      var now = performance.now();
      if (now - S.radioSfxAt > 1100) { S.radioSfxAt = now; Sfx.radio(); }
    }
  }
  /* Event/wave lines lose to the critical low-blood line while it is active. */
  function radioEvent(text) {
    if (!text) return;
    S.radioBase = text;
    if (!S.radioCritText) setRadio(text);
  }
  function radioReset() {
    S.radioBase = ''; S.radioCritText = ''; S.radioText = '';
    if (E.radioLine) E.radioLine.textContent = WAVE_TICKER[0];
    if (E.radioTicker) E.radioTicker.classList.remove('swap');
  }

  function syncStoryVisibility() {
    var show = !!(S.storyHold && S.screen === 'playing');
    if (E.chapterCard) E.chapterCard.hidden = !show;
    if (show) document.body.dataset.story = '1';
    else document.body.removeAttribute('data-story');
  }

  function enterStory(wave) {
    wave = clamp(wave | 0, 1, TOTAL_WAVES);
    var ch = chapterFor(wave);
    S.storyHold = true;
    S.storyWave = wave;
    S.acc = 0;
    S.holdPointer = false; S.holdKey = false; S.activePointerId = null;
    S.tickAcc = 0; S.heartAcc = 0; S.beepAcc = 0;
    S.focus = 7;
    if (E.chapterCard) {
      if (E.chapterNo) E.chapterNo.textContent = 'CHAPTER ' + wave + ' / ' + TOTAL_WAVES;
      if (E.chapterTime) E.chapterTime.textContent = ch.time;
      if (E.chapterTitle) E.chapterTitle.textContent = ch.title;
      if (E.chapterLine) E.chapterLine.textContent = ch.line;
      if (E.chapterRadioText) E.chapterRadioText.textContent = ch.radio;
      E.chapterCard.dataset.mood = ch.mood || '';
      E.chapterCard.dataset.wave = String(wave);
    }
    syncStoryVisibility();
    radioEvent(WAVE_TICKER[wave - 1]);
    Sfx.chapter();
    announce('Chapter ' + wave + ' of ' + TOTAL_WAVES + '. ' + ch.title + ', ' + ch.time + '. ' + ch.line +
      ' Radio: ' + ch.radio + ' Press Enter or Space to continue.', false);
    if (E.btnStoryContinue) {
      setTimeout(function () {
        if (!S.storyHold || S.screen !== 'playing' || !E.btnStoryContinue) return;
        try { E.btnStoryContinue.focus({ preventScroll: true }); } catch (e) { }
      }, 60);
    }
  }

  function dismissStory(user) {
    if (!S.storyHold) return false;
    S.storyHold = false;
    syncStoryVisibility();
    S.acc = 0; S.lastNow = null;
    var ae = document.activeElement;
    if (ae && ae.id === 'btn-story-continue') { try { ae.blur(); } catch (e) { } }
    if (user) Sfx.blip(660, 0.04);
    if (S.screen === 'playing') {
      var w = S.storyWave || (S.views ? (S.views.game[1] | 0) : 1);
      var ch = chapterFor(w);
      announce('Chapter ' + w + ' of ' + TOTAL_WAVES + ', ' + ch.title + '. Wave ' + w + ' begins.', false);
    }
    return true;
  }

  /* ══════════════════════════════════════════════════════════════════════════
     Event detection — purely display: reads game[] + breach[] after each step
     ══════════════════════════════════════════════════════════════════════════ */
  function snap(g, b) {
    var bs = new Array(N_BREACH);
    for (var i = 0; i < N_BREACH; i++) bs[i] = b[i * B_STRIDE + 3] | 0;
    return {
      phase: g[0] | 0, wave: g[1] | 0, score: g[2] || 0, combo: g[3] | 0, comboTimer: g[4] || 0,
      blood: g[5] == null ? 100 : g[5], elapsed: g[6] || 0, sealed: g[7] | 0, active: g[8] | 0,
      waveClock: g[9] || 0, waveSpawned: g[10] | 0, waveState: g[11] | 0, maxCombo: g[12] | 0,
      waveCount: g[15] | 0, breachState: bs
    };
  }

  function processEvents() {
    var v = refreshViews();
    if (!v) return;
    var g = v.game, b = v.breach;
    var P = S.prev;
    if (!P) { S.prev = snap(g, b); return; }

    var phase = g[0] | 0, wave = g[1] | 0, score = g[2] || 0, combo = g[3] | 0;
    var blood = g[5] == null ? 100 : g[5], sealed = g[7] | 0, active = g[8] | 0;
    var waveState = g[11] | 0, waveCount = g[15] | 0;

    /* 1) New breaches spawning on the wall */
    for (var i = 0; i < N_BREACH; i++) {
      var o = i * B_STRIDE;
      var st = b[o + 3] | 0;
      if (st === 1 && P.breachState[i] !== 1) {
        var p = projectBreach(i);
        var x = p ? p.x : window.innerWidth * 0.5;
        var y = p ? p.y : window.innerHeight * 0.42;
        var size = b[o + 6] || 1;
        if (size > 1.4) {
          spawnPop('breach big', popX(x, 130), popY(y, 140, 150), 'RUPTURE', 'FINAL BREACH · SEAL IT FIRST');
        } else {
          spawnPop('breach', popX(x, 86), popY(y, 120, 130), 'BREACH', 'HOLD TO SEAL');
        }
        Sfx.alarm();
        S.shake = Math.min(1, S.shake + (size > 1.4 ? 0.5 : 0.14));
        if (size > 1.4) {
          showBanner('rupture', 'WAVE 5 · FINAL BREACH', 'RUPTURE!', 'LEAKS HARDER · SEALS SLOWER', 2350);
          Sfx.rupture();
          announce('Rupture! The final breach is bleeding hard and seals slowly.', true);
        }
      }
    }

    /* 2) Sealed breaches — popups, flash, chord, score bump */
    if (sealed > P.sealed) {
      var n = sealed - P.sealed;
      var gain = Math.round(score - P.score);
      var ref = S.lastFocusForPop;
      var sp = (ref && ref.index === S.focus) ? projectBreach(ref.index) : null;
      if (!sp) sp = ref ? { x: ref.x, y: ref.y } : { x: S.pointer.x, y: S.pointer.y };
      var hot = combo >= 3;
      var pxx = popX(sp.x, 118), pyy = popY(sp.y - 32, 110, 130);
      var subTxt = 'SEALED' + (n > 1 ? ' ×' + n : '') + (combo > 1 ? ' · COMBO ×' + combo : '');
      spawnPop('seal' + (hot ? ' hot' : ''), pxx, pyy, '+' + fmtInt(Math.max(0, gain)), subTxt);
      if (hot) {
        spawnPop('combo', popX(sp.x, 130), popY(sp.y - 84, 96, 160), 'COMBO ×' + combo, combo >= 5 ? 'MAX PRESSURE' : 'PLATELETS FIRING');
      }
      sealFlash(sp.x, sp.y);
      Sfx.seal(combo);
      S.shake = Math.min(1, S.shake + 0.2 + 0.04 * Math.min(combo, 5));
      bumpScore();
      if (combo > 1) bumpCombo();
      if (P.sealed === 0 && sealed >= 1) radioEvent('Good. Hold that clot.');
      announce((n > 1 ? n + ' breaches sealed. ' : 'Breach sealed. ') +
        (active > 0 ? active + ' still bleeding. ' : 'The wall is clear. ') +
        'Score ' + fmtInt(score) + '.');
    }

    /* 3) Wave → chapter advanced (after intermission). Waves 2-5 freeze into a chapter card. */
    if (wave > P.wave) {
      var chWave = clamp(wave, 1, TOTAL_WAVES);
      S.storyWave = chWave;
      if (phase === 0 && wave >= 2 && S.screen === 'playing') {
        enterStory(chWave);
      } else {
        var sub = waveCount + ' BREACHES' + (wave === 5 ? ' · ONE WILL RUPTURE' : ' · SEAL THEM ALL');
        showBanner('wave', 'WAVE ' + wave + ' OF ' + TOTAL_WAVES, 'WAVE ' + wave, sub, 2100);
        Sfx.waveUp(wave);
        announce('Wave ' + wave + ' of ' + TOTAL_WAVES + '. ' + waveCount + ' breaches incoming.');
      }
    }

    /* 4) Wave cleared → intermission */
    if (P.waveState === 0 && waveState === 1 && phase === 0) {
      showBanner('clear', 'PLATELETS AT WORK', 'WAVE ' + wave + ' CLEARED', '+7% BLOOD · REPAIRING THE VESSEL', 2000);
      Sfx.waveClear();
      announce('Wave ' + wave + ' cleared. Blood repairing.');
    }

    /* 5) Run finished */
    if (phase !== 0 && P.phase === 0) {
      if (phase === 1) endRun('won');
      else if (phase === 2) endRun('lost');
    }

    /* 6) Low blood thresholds */
    if (phase === 0) {
      var ths = [50, 25, 12];
      for (var t = 0; t < ths.length; t++) {
        if (blood < ths[t] && P.blood >= ths[t]) {
          announce('Blood volume below ' + ths[t] + ' percent.', ths[t] <= 25);
          if (ths[t] <= 25) S.shake = Math.min(1, S.shake + 0.16);
        }
      }
    }

    S.prev = snap(g, b);
  }

  /* ══════════════════════════════════════════════════════════════════════════
     Simulation step
     ══════════════════════════════════════════════════════════════════════════ */
  function simStep(mode, holdOverride, focusOverride) {
    var W = S.W;
    if (!W) return 0;
    if (mode === 0 && S.storyHold) return 0; /* frozen on a chapter card */
    refreshViews();
    var hold = 0, focus = 7, fpos = null;
    if (mode === 0) {
      if (typeof focusOverride === 'number') {
        focus = clamp(focusOverride | 0, 0, 7);
        fpos = focus < 7 ? projectBreach(focus) : null;
      } else {
        var f = computeFocus(S.pointer.x, S.pointer.y, S.focus);
        focus = f.index;
        fpos = f.index < 7 ? { x: f.x, y: f.y } : null;
      }
      S.focus = focus;
      if (fpos) { S.focusPos.x = fpos.x; S.focusPos.y = fpos.y; }
      hold = holdOverride != null ? (holdOverride ? 1 : 0) : (holdActive() ? 1 : 0);
      S.lastFocusForPop = focus < 7 ? { index: focus, x: S.focusPos.x, y: S.focusPos.y } : null;
    } else {
      S.focus = 7; hold = 0; S.lastFocusForPop = null;
    }
    S.step++;
    var rc;
    try {
      rc = W.swarm_step(S.seed >>> 0, S.step >>> 0, mode | 0, hold | 0, focus | 0, 1.0, ...sliceArgs());
    } catch (err) { fatal(err); return 0; }
    if (mode === 0) processEvents();
    return rc;
  }

  /* ══════════════════════════════════════════════════════════════════════════
     Render frame (also refreshes focus + reticle target from fresh camera)
     ══════════════════════════════════════════════════════════════════════════ */
  function renderOnce(now) {
    var R = S.renderer;
    if (!R || !S.W) return;
    var v = refreshViews();
    if (!v) return;
    if (now == null) now = performance.now();
    var last = S.lastRenderT;
    S.lastRenderT = now;
    var dt = last == null ? 0.016 : clamp((now - last) / 1000, 0, 0.12);
    S.shake *= Math.exp(-dt * 6.5);
    if (S.shake < 0.002) S.shake = 0;

    var vw = window.innerWidth || 1, vh = window.innerHeight || 1;
    var parx = 0, pary = 0;
    if (S.pointer.has) {
      parx = clamp((S.pointer.x / vw - 0.5) * 2, -1, 1);
      pary = clamp((S.pointer.y / vh - 0.5) * 2, -1, 1);
    }
    var playing = S.screen === 'playing';
    var g = v.game;
    var fr = S.frame;
    if (!fr) {
      fr = S.frame = {
        rbc: v.rbc, plt: v.plt, swarm: v.swarm, breach: v.breach,
        count: { rbc: N_RBC, plt: N_PLT, swarm: N_SWARM, breach: N_BREACH },
        parallax: { x: 0, y: 0 }, hold: 0, focus: 7, blood: 1, phase: 0, shake: 0, mode: 1, story: 0
      };
    }
    fr.rbc = v.rbc; fr.plt = v.plt; fr.swarm = v.swarm; fr.breach = v.breach;
    fr.parallax.x = parx; fr.parallax.y = pary;
    fr.hold = (playing && !S.storyHold && holdActive()) ? 1 : 0;
    fr.focus = (playing && !S.storyHold) ? (S.focus | 0) : 7;
    fr.blood = clamp((g[5] == null ? 100 : g[5]) / 100, 0, 1);
    fr.phase = g[0] | 0;
    fr.mode = playing ? 0 : 1;
    fr.shake = S.shake;
    fr.story = S.storyHold ? 1 : 0;

    try { R.render(fr, now); } catch (err) { fatal(err); return; }

    /* Fresh camera: recompute focus/reticle target from the new projection. */
    if (playing && !S.storyHold) {
      var f = computeFocus(S.pointer.x, S.pointer.y, S.focus);
      S.focus = f.index;
      S.focusPos.x = f.x; S.focusPos.y = f.y;
    }
  }

  /* ══════════════════════════════════════════════════════════════════════════
     HUD + reticle + audio-reactive ticks
     ══════════════════════════════════════════════════════════════════════════ */
  function updateHud() {
    var v = S.views;
    if (!v) return;
    var g = v.game, H = S.hud;
    var phase = g[0] | 0, wave = clamp(g[1] | 0, 1, TOTAL_WAVES);
    var score = Math.round(g[2]) || 0, combo = g[3] | 0, comboT = Math.max(0, g[4] || 0);
    var blood = clamp(g[5] == null ? 100 : g[5], 0, 100);
    var active = g[8] | 0, waveState = g[11] | 0;

    if (H.wave !== wave) { E.hudWave.textContent = String(wave); H.wave = wave; }
    var ch = chapterFor(wave);
    if (H.chapter !== ch.title) { H.chapter = ch.title; if (E.hudChapter) E.hudChapter.textContent = ch.title; }

    var pipKey = '';
    for (var i = 1; i <= TOTAL_WAVES; i++) pipKey += (phase === 1 || i < wave) ? 'd' : (i === wave ? 'n' : 'u');
    if (H.pips !== pipKey) {
      H.pips = pipKey;
      var kids = E.wavePips.children;
      for (var k = 0; k < kids.length; k++) kids[k].className = pipKey.charAt(k) === 'd' ? 'done' : (pipKey.charAt(k) === 'n' ? 'now' : '');
    }

    var sub = waveState === 1 ? 'INTERMISSION · REPAIRING'
      : (wave === 5 && active > 0 ? 'FINAL WAVE · RUPTURE'
        : (active > 0 ? 'BREACHES OPEN' : 'SCANNING THE WALL'));
    if (phase === 1) sub = 'VESSEL STABILISED';
    else if (phase === 2) sub = 'FLOW STOPPED';
    if (H.sub !== sub) { E.waveSub.textContent = sub; H.sub = sub; }

    if (H.score !== score) { E.hudScore.textContent = fmtInt(score); H.score = score; }
    if (H.combo !== combo) { E.hudCombo.textContent = String(combo); H.combo = combo; }
    var comboOn = combo > 1 ? '1' : '0';
    if (H.comboOn !== comboOn) { E.combo.dataset.on = comboOn; H.comboOn = comboOn; }
    var ct = comboOn === '1' ? Math.round(clamp(comboT / COMBO_WINDOW, 0, 1) * 100) : 0;
    if (H.comboCT !== ct) { E.comboFill.style.transform = 'scaleX(' + (ct / 100).toFixed(2) + ')'; H.comboCT = ct; }

    var pct = Math.round(blood);
    if (H.blood !== pct) {
      H.blood = pct;
      if (E.bloodNum) E.bloodNum.textContent = String(pct);
      E.bloodBar.setAttribute('aria-valuenow', String(pct));
    }
    var bx = Math.round(blood * 10);
    if (H.bx !== bx) { H.bx = bx; E.bloodFill.style.transform = 'scaleX(' + (bx / 1000).toFixed(3) + ')'; }

    /* Patient vitals (display only, derived from blood volume). */
    var vit = deriveVitals(blood);
    var vk = vit.sys + '/' + vit.dia + '/' + vit.hr;
    if (H.vitals !== vk) {
      H.vitals = vk;
      if (E.vitalBp) E.vitalBp.textContent = vit.sys + '/' + vit.dia;
      if (E.vitalHr) E.vitalHr.textContent = String(vit.hr);
    }
    var vlevel = blood <= 22 ? 'crit' : (blood <= 45 ? 'warn' : 'ok');
    if (H.vlevel !== vlevel) { H.vlevel = vlevel; if (E.vitals) E.vitals.dataset.level = vlevel; }

    /* Radio ticker: critical/low blood outranks event + wave lines; no thrash. */
    var critTxt = '';
    if (S.screen === 'playing' && phase === 0 && blood < 30) critTxt = 'BP ' + vit.sys + '/' + vit.dia + ". We're losing her.";
    if (critTxt) {
      if (S.radioCritText !== critTxt) { S.radioCritText = critTxt; setRadio(critTxt); }
    } else if (S.radioCritText) {
      S.radioCritText = '';
      setRadio(S.radioBase || WAVE_TICKER[0]);
    }

    var level = blood <= 22 ? 'crit' : (blood <= 45 ? 'warn' : 'ok');
    if (H.level !== level) {
      H.level = level;
      E.bloodCard.dataset.level = level;
      E.bloodNote.textContent = level === 'crit' ? 'EXSANGUINATION IMMINENT'
        : (level === 'warn' ? 'PRESSURE FALLING · SEAL FASTER' : 'VESSEL PRESSURE NOMINAL');
    }

    var t = performance.now() / 1000;
    var dangerOp = clamp((45 - blood) / 45, 0, 1) * 0.6;
    if (level === 'crit' && !reduceMotion) dangerOp *= 0.72 + 0.28 * Math.sin(t * 6.2);
    var dangerS = dangerOp.toFixed(2);
    if (H.danger !== dangerS) { H.danger = dangerS; if (E.danger) E.danger.style.opacity = dangerS; }

    if (H.active !== active) {
      H.active = active;
      E.breachNum.textContent = String(active);
      E.breachCard.dataset.active = active > 0 ? '1' : '0';
    }
    var bsub = phase === 2 ? 'FLOW STOPPED'
      : (active === 0 ? (waveState === 1 ? 'VESSEL SEALED' : 'VESSEL INTACT')
        : (active === 1 ? 'BREACH OPEN' : 'BREACHES OPEN'));
    if (H.bsub !== bsub) { E.breachSub.textContent = bsub; H.bsub = bsub; }
  }

  function updateReticle(now, snapNow) {
    var ret = E.reticle;
    if (!ret) return;
    var playing = S.screen === 'playing' && !S.storyHold;
    if (!playing) { if (!ret.hidden) ret.hidden = true; return; }
    if (ret.hidden) ret.hidden = false;
    if (!S.views) return;
    var b = S.views.breach;

    var tx = S.pointer.x, ty = S.pointer.y;
    var f = S.focus;
    if (f < 7 && f < N_BREACH) {
      var p = projectBreach(f);
      if (p) { tx = p.x; ty = p.y; S.focusPos.x = p.x; S.focusPos.y = p.y; }
    }

    if (snapNow || !S.ret.init || reduceMotion) { S.ret.x = tx; S.ret.y = ty; S.ret.init = true; }
    else {
      var k = 0.42;
      S.ret.x += (tx - S.ret.x) * k;
      S.ret.y += (ty - S.ret.y) * k;
    }
    var vw = window.innerWidth, vh = window.innerHeight;
    var mx = Math.min(56, vw * 0.09), my = Math.min(64, vh * 0.11);
    var cx = clamp(S.ret.x, mx, Math.max(mx, vw - mx));
    var cy = clamp(S.ret.y, my, Math.max(my, vh - my - 24));
    var tf = 'translate3d(' + cx.toFixed(1) + 'px,' + cy.toFixed(1) + 'px,0)';
    if (S.hud.retTf !== tf) { S.hud.retTf = tf; ret.style.transform = tf; }

    var held = holdActive();
    var state = 'idle', fill = 0, label = '', rupture = false;
    if (f < 7 && f < N_BREACH) {
      var o = f * B_STRIDE;
      if ((b[o + 3] | 0) === 1) {
        fill = clamp(b[o + 4] || 0, 0, 1);
        rupture = (b[o + 6] || 1) > 1.4;
        state = held ? 'sealing' : 'ready';
        label = held ? 'SEALING ' + Math.round(fill * 100) + '%'
          : (rupture ? 'HOLD TO SEAL · RUPTURE' : 'HOLD TO SEAL');
      }
    }
    if (ret.dataset.state !== state) ret.dataset.state = state;
    var fq = Math.round(fill * 200) / 200;
    if (S.retFill !== fq) {
      S.retFill = fq;
      ret.style.setProperty('--fill', fq.toFixed(3));
    }
    var rup = rupture && f < 7 ? '1' : '0';
    if (ret.dataset.rupture !== rup) { if (rup === '1') ret.dataset.rupture = '1'; else ret.removeAttribute('data-rupture'); }
    if (E.retLabel && E.retLabel.textContent !== label) E.retLabel.textContent = label;
    var fid = f < 7 ? String(f) : '';
    if ((ret.dataset.focus || '') !== fid) { if (fid) ret.dataset.focus = fid; else ret.removeAttribute('data-focus'); }
  }

  function updateAudio(dt) {
    if (S.screen !== 'playing' || S.storyHold || !S.views) return;
    var b = S.views.breach, g = S.views.game, f = S.focus;
    var sealing = holdActive() && f < 7 && (b[f * B_STRIDE + 3] | 0) === 1;
    if (sealing) {
      S.tickAcc += dt || 0;
      if (S.tickAcc >= 0.075) {
        S.tickAcc = 0;
        Sfx.tick(clamp(b[f * B_STRIDE + 4] || 0, 0, 1));
      }
    } else S.tickAcc = 0;

    var blood = g[5] == null ? 100 : g[5];
    if (blood < 26) {
      var interval = 0.92 - clamp((26 - blood) / 26, 0, 1) * 0.34;
      S.heartAcc += dt || 0;
      if (S.heartAcc >= interval) {
        S.heartAcc = 0;
        Sfx.heartbeat(clamp((26 - blood) / 26, 0.35, 1));
      }
    } else S.heartAcc = 0;

    /* Subtle monitor beep when blood is low (only after Start gesture). */
    if (blood < 30) {
      var bi = 0.95 - clamp((30 - blood) / 30, 0, 1) * 0.3;
      S.beepAcc += dt || 0;
      if (S.beepAcc >= bi) { S.beepAcc = 0; Sfx.monitor(clamp((30 - blood) / 30, 0.35, 1)); }
    } else S.beepAcc = 0;
  }

  function syncUI(fromStep, dt) {
    updateHud();
    updateReticle(performance.now(), !!fromStep);
    if (!fromStep) updateAudio(dt);
  }

  /* ══════════════════════════════════════════════════════════════════════════
     Screens / run lifecycle
     ══════════════════════════════════════════════════════════════════════════ */
  function showScreen(name) {
    S.screen = name;
    document.body.dataset.screen = name;
    E.boot.hidden = name !== 'boot';
    E.startScreen.hidden = name !== 'start';
    E.pauseScreen.hidden = name !== 'paused';
    E.winScreen.hidden = name !== 'won';
    E.loseScreen.hidden = name !== 'lost';
    E.hud.hidden = !(name === 'playing' || name === 'paused');
    E.reticle.hidden = name !== 'playing';
    E.btnPause.hidden = name !== 'playing';
    syncStoryVisibility();

    var targets = { start: E.btnStart, paused: E.btnResume, won: E.btnAgain, lost: E.btnRetry };
    var target = targets[name];
    if (target) {
      setTimeout(function () {
        if (S.screen !== name) return;
        if (document.activeElement === target) return;
        try { target.focus({ preventScroll: true }); } catch (e) { try { target.focus(); } catch (e2) { } }
      }, 70);
    } else if (name === 'playing') {
      var ae = document.activeElement;
      if (ae && ae !== document.body && typeof ae.blur === 'function') { try { ae.blur(); } catch (e) { } }
    }
  }

  function initAttract() {
    if (!S.W) return;
    S.runId++;
    clearTimeout(S.events.endTimer);
    refreshViews();
    S.W.swarm_init(S.seed >>> 0, ...sliceArgs());
    refreshViews();
    S.step = 0; S.acc = 0; S.focus = 7;
    S.holdPointer = false; S.holdKey = false; S.activePointerId = null;
    S.shake = 0; S.tickAcc = 0; S.heartAcc = 0; S.beepAcc = 0;
    S.storyHold = false; S.storyWave = 1;
    radioReset();
    S.prev = snap(S.views.game, S.views.breach);
    S.hud = {};
    clearTransientUI();
    if (!S.pointer.has) { S.pointer.x = window.innerWidth / 2; S.pointer.y = window.innerHeight * 0.46; }
    S.ret.init = false;
    showScreen('start');
    renderOnce(performance.now());
    updateHud();
  }

  function startRun(seedOverride) {
    if (!S.W || !S.renderer || S.fatalShown) return false;
    S.hasStarted = true;
    Sfx.unlock();
    if (seedOverride != null) setSeed(seedOverride, { sync: true });
    S.runId++;
    clearTimeout(S.events.endTimer);
    refreshViews();
    S.W.swarm_init(S.seed >>> 0, ...sliceArgs());
    refreshViews();
    S.step = 0; S.acc = 0; S.focus = 7;
    S.holdPointer = false; S.holdKey = false; S.activePointerId = null;
    S.shake = 0; S.tickAcc = 0; S.heartAcc = 0; S.beepAcc = 0;
    S.storyHold = false; S.storyWave = 1;
    radioReset();
    S.prev = snap(S.views.game, S.views.breach);
    S.hud = {};
    clearTransientUI();
    S.pointer.x = clamp(S.pointer.x, 0, window.innerWidth);
    S.pointer.y = clamp(S.pointer.y, 0, window.innerHeight);
    S.ret.x = S.pointer.x; S.ret.y = S.pointer.y; S.ret.init = false;
    S.lastNow = null;
    showScreen('playing');
    radioEvent(WAVE_TICKER[0]);
    renderOnce(performance.now());
    updateHud();
    updateReticle(performance.now(), true);
    Sfx.start();
    announce('Chapter 1 of 5. ' + CHAPTERS[0].title + '. Wave 1 of 5, ' + (S.views.game[15] | 0) + ' breaches incoming. Aim at a breach and hold to seal.');
    return true;
  }

  function endRun(kind) {
    if (S.screen !== 'playing') return;
    S.storyHold = false;
    S.screen = kind;
    document.body.dataset.screen = kind;
    S.radioCritText = '';
    syncStoryVisibility();
    S.holdPointer = false; S.holdKey = false; S.activePointerId = null;
    S.acc = 0; S.tickAcc = 0; S.heartAcc = 0; S.beepAcc = 0;
    if (E.reticle) E.reticle.hidden = true;
    if (E.btnPause) E.btnPause.hidden = true;
    var rid = S.runId;
    var delay = kind === 'won' ? 780 : 560;
    clearTimeout(S.events.endTimer);
    S.events.endTimer = setTimeout(function () {
      if (rid !== S.runId || S.screen !== kind) return;
      finishRun(kind);
    }, delay);
  }

  function finishRun(kind) {
    var v = refreshViews();
    if (!v) return;
    var g = v.game;
    var score = Math.round(g[2]) || 0;
    var blood = Math.round(clamp(g[5] == null ? 0 : g[5], 0, 100));
    var maxCombo = Math.max(1, g[12] | 0);
    var wave = clamp(g[1] | 0, 1, TOTAL_WAVES);
    var sealed = g[7] | 0;
    var elapsed = Math.max(0, g[6] || 0);
    clearTransientUI();

    if (kind === 'won') {
      E.winScore.textContent = fmtInt(score);
      E.winBlood.textContent = blood + '%';
      E.winCombo.textContent = '×' + maxCombo;
      E.winTime.textContent = fmtTime(elapsed);
      showScreen('won');
      Sfx.win();
      announce('Hemostasis achieved. Score ' + fmtInt(score) + '. Blood remaining ' + blood + ' percent.');
    } else {
      E.loseScore.textContent = fmtInt(score);
      E.loseWave.textContent = wave + ' / ' + TOTAL_WAVES;
      E.loseSealed.textContent = String(sealed);
      E.loseCombo.textContent = '×' + maxCombo;
      showScreen('lost');
      Sfx.lose();
      announce('Exsanguinated. Reached wave ' + wave + ' of ' + TOTAL_WAVES + '. Score ' + fmtInt(score) + '.');
    }
  }

  function pause() {
    if (S.screen !== 'playing') return false;
    S.acc = 0;
    S.holdPointer = false; S.holdKey = false; S.activePointerId = null;
    S.tickAcc = 0; S.heartAcc = 0;
    Sfx.blip(360, 0.03);
    Sfx.suspend();
    showScreen('paused');
    renderOnce(performance.now());
    updateHud();
    announce('Paused.');
    return true;
  }

  function resume() {
    if (S.screen !== 'paused') return false;
    S.acc = 0; S.lastNow = null;
    Sfx.resume();
    Sfx.blip(640, 0.04);
    showScreen('playing');
    renderOnce(performance.now());
    updateHud();
    announce('Resumed.');
    return true;
  }

  /* ══════════════════════════════════════════════════════════════════════════
     Mute
     ══════════════════════════════════════════════════════════════════════════ */
  function applyMute() {
    Sfx.setMuted(muted);
    if (!E.btnMute) return;
    E.btnMute.setAttribute('aria-pressed', muted ? 'true' : 'false');
    E.btnMute.setAttribute('aria-label', muted ? 'Unmute audio' : 'Mute audio');
    E.btnMute.title = (muted ? 'Unmute audio' : 'Mute audio') + ' (M)';
  }

  function toggleMute() {
    muted = !muted;
    applyMute();
    try { localStorage.setItem(MUTE_KEY, muted ? '1' : '0'); } catch (e) { }
    if (!muted) {
      /* Audio context is only created once a run has been started (user gesture). */
      if (S.hasStarted) { Sfx.unlock(); Sfx.blip(660, 0.05); }
    } else Sfx.blip(300, 0.03);
    announce(muted ? 'Audio muted.' : 'Audio on.');
  }

  /* ══════════════════════════════════════════════════════════════════════════
     Fixed-step rAF loop
     ══════════════════════════════════════════════════════════════════════════ */
  function frameLoop(now) {
    requestAnimationFrame(frameLoop);
    if (!S.ready) return;
    if (S.lastNow == null) { S.lastNow = now; S.dt = 0; }
    var dt = (now - S.lastNow) / 1000;
    S.lastNow = now;
    if (!(dt > 0)) dt = 0;
    if (dt > 0.25) dt = 0.25;
    S.dt = dt;

    if (S.screen === 'paused' || (S.screen === 'playing' && S.storyHold)) {
      S.acc = 0;
    } else {
      S.acc += dt;
      var n = 0;
      while (S.acc >= FIXED_DT && n < MAX_STEPS) {
        if (S.screen === 'playing') {
          if (S.storyHold) { S.acc = 0; break; }
          simStep(0, null);
          if (S.storyHold) { S.acc = 0; break; } /* chapter card: freeze immediately at waveClock 0 */
          S.acc -= FIXED_DT; n++;
          if (S.screen !== 'playing') { S.acc = 0; break; }
        } else {
          simStep(1, null); /* attract behind start, ambient after win/lose */
          S.acc -= FIXED_DT; n++;
        }
      }
      if (S.acc > FIXED_DT) S.acc = 0; /* never build a backlog beyond max steps */
    }

    renderOnce(now);
    syncUI(false, dt);
  }

  /* ══════════════════════════════════════════════════════════════════════════
     Input
     ══════════════════════════════════════════════════════════════════════════ */
  function isInteractive(t) {
    return !!(t && t.closest && t.closest('button, a, input, select, textarea, [role="button"]'));
  }

  function onPointerMove(e) {
    if (e.pointerType === 'touch' && S.activePointerId != null && e.pointerId !== S.activePointerId) return;
    var x = e.clientX, y = e.clientY;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    S.pointer.x = x; S.pointer.y = y; S.pointer.has = true;
  }

  function onPointerDown(e) {
    if (S.screen !== 'playing' || S.storyHold) return;
    if (isInteractive(e.target)) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    S.pointer.x = e.clientX; S.pointer.y = e.clientY; S.pointer.has = true;
    if (S.activePointerId == null) {
      S.activePointerId = e.pointerId;
      S.holdPointer = true;
    }
    if (e.pointerType === 'touch') {
      try { E.canvas.setPointerCapture(e.pointerId); } catch (err) { }
    }
    try { e.preventDefault(); } catch (err) { }
  }

  function onPointerUp(e) {
    if (S.activePointerId == null) return;
    if (e.pointerId === S.activePointerId || e.pointerId == null) {
      S.activePointerId = null;
      S.holdPointer = false;
    }
  }

  function releaseAllHolds() {
    S.holdPointer = false;
    S.holdKey = false;
    S.activePointerId = null;
  }

  function onKeyDown(e) {
    var key = e.key;
    var tag = (e.target && e.target.tagName) || '';
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(tag)) return;

    /* Chapter card is up: Enter / Space / click CONTINUE dismiss; P pauses; Esc continues. */
    if (S.storyHold && S.screen === 'playing') {
      if (key === 'Enter' || key === ' ' || key === 'Spacebar' || e.code === 'Space') { e.preventDefault(); dismissStory(true); return; }
      if (key === 'Escape') { e.preventDefault(); dismissStory(true); return; }
      if (key === 'p' || key === 'P') { e.preventDefault(); dismissStory(false); pause(); return; }
      if (key === 'm' || key === 'M') { e.preventDefault(); toggleMute(); return; }
      return;
    }

    if (S.screen === 'start') {
      if ((key === 'Enter' || key === ' ' || e.code === 'Space') && !isInteractive(e.target)) {
        e.preventDefault();
        startRun();
      }
      return;
    }
    if (S.screen === 'playing') {
      if (key === ' ' || key === 'Spacebar' || e.code === 'Space') {
        e.preventDefault();
        S.holdKey = true;
        return;
      }
      if (key === 'p' || key === 'P' || key === 'Escape') { e.preventDefault(); pause(); return; }
      if (key === 'm' || key === 'M') { e.preventDefault(); toggleMute(); return; }
      var step = e.shiftKey ? 48 : 22;
      if (key === 'ArrowLeft' || key === 'a' || key === 'A') { e.preventDefault(); S.pointer.x = clamp(S.pointer.x - step, 0, window.innerWidth); S.pointer.y = clamp(S.pointer.y, 0, window.innerHeight); S.pointer.has = true; return; }
      if (key === 'ArrowRight' || key === 'd' || key === 'D') { e.preventDefault(); S.pointer.x = clamp(S.pointer.x + step, 0, window.innerWidth); S.pointer.y = clamp(S.pointer.y, 0, window.innerHeight); S.pointer.has = true; return; }
      if (key === 'ArrowUp' || key === 'w' || key === 'W') { e.preventDefault(); S.pointer.y = clamp(S.pointer.y - step, 0, window.innerHeight); S.pointer.x = clamp(S.pointer.x, 0, window.innerWidth); S.pointer.has = true; return; }
      if (key === 'ArrowDown' || key === 's' || key === 'S') { e.preventDefault(); S.pointer.y = clamp(S.pointer.y + step, 0, window.innerHeight); S.pointer.x = clamp(S.pointer.x, 0, window.innerWidth); S.pointer.has = true; return; }
      return;
    }
    if (S.screen === 'paused') {
      if (key === 'p' || key === 'P' || key === 'Escape') { e.preventDefault(); resume(); return; }
      if (key === 'm' || key === 'M') { e.preventDefault(); toggleMute(); return; }
      return;
    }
    if (S.screen === 'won' || S.screen === 'lost') {
      if (key === 'm' || key === 'M') { e.preventDefault(); toggleMute(); }
      return;
    }
  }

  function onKeyUp(e) {
    if (e.key === ' ' || e.key === 'Spacebar' || e.code === 'Space') S.holdKey = false;
  }

  function bindUI() {
    function on(el, fn) { if (el) el.addEventListener('click', function (e) { fn(e); }); }

    on(E.btnStart, function () { startRun(); });
    on(E.btnNewDrop, function () {
      setSeed(randomSeed(), { sync: true });
      initAttract();
      Sfx.blip(440, 0.03);
    });
    on(E.btnPause, function () { if (S.screen === 'playing') pause(); });
    on(E.btnMute, function () {
      toggleMute();
      if (S.screen === 'playing') { try { E.btnMute.blur(); } catch (e) { } }
    });
    on(E.btnStoryContinue, function () { dismissStory(true); });
    on(E.btnResume, function () { resume(); });
    on(E.btnRestart, function () { startRun(); });
    on(E.btnPauseNew, function () { startRun(randomSeed()); });
    on(E.btnAgain, function () { startRun((S.seed + 1) >>> 0); }); /* increment seed, sync hash */
    on(E.btnWinNew, function () { startRun(randomSeed()); });
    on(E.btnRetry, function () { startRun(); }); /* same seed retry */
    on(E.btnLoseNew, function () { startRun(randomSeed()); });

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerdown', onPointerDown, { passive: false });
    window.addEventListener('pointerup', onPointerUp, { passive: true });
    window.addEventListener('pointercancel', onPointerUp, { passive: true });
    window.addEventListener('blur', releaseAllHolds);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('contextmenu', function (e) {
      if (S.screen === 'playing' && !isInteractive(e.target)) e.preventDefault();
    });
    document.addEventListener('dragstart', function (e) { e.preventDefault(); });

    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', function () { setTimeout(onResize, 180); });

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) {
        releaseAllHolds();
        if (S.screen === 'playing') pause();
      }
    });
    window.addEventListener('pagehide', releaseAllHolds);
  }

  function onResize() {
    if (S.renderer && typeof S.renderer.resize === 'function') {
      try { S.renderer.resize(); } catch (e) { }
    }
    var vw = window.innerWidth, vh = window.innerHeight;
    if (!S.pointer.has) { S.pointer.x = vw / 2; S.pointer.y = vh * 0.46; }
    S.pointer.x = clamp(S.pointer.x, 0, vw); S.pointer.y = clamp(S.pointer.y, 0, vh);
    S.ret.init = false;
    renderOnce(performance.now());
    updateHud();
    updateReticle(performance.now(), true);
  }

  /* ══════════════════════════════════════════════════════════════════════════
     Fatal
     ══════════════════════════════════════════════════════════════════════════ */
  function fatal(err) {
    if (S.fatalShown) return;
    S.fatalShown = true;
    S.ready = false;
    S.error = String((err && err.message) || err || 'Unknown error');
    try { console.error('[swarm]', err); } catch (e) { }
    S.screen = 'fatal';
    try { document.body.dataset.screen = 'fatal'; } catch (e) { }
    var hideIds = ['boot', 'start-screen', 'pause-screen', 'win-screen', 'lose-screen', 'hud', 'reticle', 'banner', 'popups', 'chapter-card'];
    for (var i = 0; i < hideIds.length; i++) { var el = $(hideIds[i]); if (el) el.hidden = true; }
    if (E.btnPause) E.btnPause.hidden = true;
    if (E.fatal) E.fatal.hidden = false;
    if (E.fatalText) {
      E.fatalText.textContent = S.error + ' CORPUSCLE: SWARM needs a recent browser with WebGL 2 and WebAssembly. Try a desktop Chrome, Edge, Firefox or Safari, or open the 2D Corpuscle toy instead.';
    }
  }

  /* ══════════════════════════════════════════════════════════════════════════
     Debug hooks — window.__swarm
     ══════════════════════════════════════════════════════════════════════════ */
  function readBreaches() {
    var v = S.views;
    if (!v) return [];
    var b = v.breach, out = [];
    for (var i = 0; i < N_BREACH; i++) {
      var o = i * B_STRIDE;
      out.push({
        index: i, x: b[o], y: b[o + 1], z: b[o + 2], state: b[o + 3] | 0, clot: b[o + 4], age: b[o + 5],
        size: b[o + 6], leak: b[o + 7], angle: b[o + 8], s: b[o + 9], wave: b[o + 10] | 0
      });
    }
    return out;
  }

  function debugStory() {
    var wave = S.views ? clamp(S.views.game[1] | 0, 1, TOTAL_WAVES) : 1;
    var ch = chapterFor(wave);
    return {
      hold: !!S.storyHold, wave: wave, chapter: wave, chapterNo: 'CHAPTER ' + wave + ' / ' + TOTAL_WAVES,
      title: ch.title, time: ch.time, line: ch.line, radio: ch.radio, mood: ch.mood || '',
      visible: !!(E.chapterCard && !E.chapterCard.hidden),
      cardNo: E.chapterNo ? E.chapterNo.textContent : '', cardTitle: E.chapterTitle ? E.chapterTitle.textContent : '',
      cardTime: E.chapterTime ? E.chapterTime.textContent : '', cardLine: E.chapterLine ? E.chapterLine.textContent : '',
      cardRadio: E.chapterRadioText ? E.chapterRadioText.textContent : ''
    };
  }

  function debugState() {
    var g = S.views ? S.views.game : null;
    var dbgWave = g ? clamp(g[1] | 0, 1, TOTAL_WAVES) : 1;
    var dbgCh = chapterFor(dbgWave);
    return {
      ready: !!S.ready, error: S.error || null, screen: S.screen,
      storyHold: !!S.storyHold, chapter: dbgWave, chapterTitle: dbgCh.title,
      story: debugStory(),
      radio: (E.radioLine ? E.radioLine.textContent : '') || S.radioText,
      radioBase: S.radioBase || '', radioCritical: !!S.radioCritText,
      mode: S.screen === 'playing' ? 0 : 1, paused: S.screen === 'paused',
      seed: S.seed >>> 0, seedHex: fmtSeed(S.seed), step: S.step,
      focus: S.focus, focusPos: { x: S.focusPos.x, y: S.focusPos.y }, hold: holdActive() ? 1 : 0,
      pointer: { x: S.pointer.x, y: S.pointer.y, has: S.pointer.has },
      reticle: { x: S.ret.x, y: S.ret.y, state: E.reticle ? E.reticle.dataset.state : null, label: E.retLabel ? E.retLabel.textContent : '' },
      phase: g ? (g[0] | 0) : -1,
      rendererOk: !!S.renderer,
      rendererInfo: (S.renderer && S.renderer.info) ? S.renderer.info : null,
      muted: muted, audio: Sfx.state(),
      hud: {
        wave: E.hudWave ? E.hudWave.textContent : null, score: E.hudScore ? E.hudScore.textContent : null,
        combo: E.hudCombo ? E.hudCombo.textContent : null, blood: E.bloodNum ? E.bloodNum.textContent : null,
        breaches: E.breachNum ? E.breachNum.textContent : null, waveSub: E.waveSub ? E.waveSub.textContent : null,
        chapter: E.hudChapter ? E.hudChapter.textContent : null,
        vitals: E.vitals ? E.vitals.textContent.replace(/\s+/g, ' ').trim() : null,
        bp: E.vitalBp ? E.vitalBp.textContent : null, hr: E.vitalHr ? E.vitalHr.textContent : null,
        radio: E.radioLine ? E.radioLine.textContent : null
      },
      banner: (E.banner && !E.banner.hidden) ? E.bannerTitle.textContent : null,
      popups: E.popups ? E.popups.querySelectorAll('.pop').length : 0,
      hash: location.hash
    };
  }

  function debugStepPlay(n, opts) {
    opts = opts || {};
    if (!S.W || !S.views) return { ok: false, game: [] };
    if (S.screen !== 'playing') return { ok: false, screen: S.screen, game: Array.from(S.views.game) };
    if (S.storyHold) dismissStory(false); /* auto-play never stalls on a chapter card */
    var count = Math.max(0, n | 0);
    if (opts.pointer) {
      S.pointer.x = clamp(+opts.pointer.x || 0, 0, window.innerWidth);
      S.pointer.y = clamp(+opts.pointer.y || 0, 0, window.innerHeight);
      S.pointer.has = true;
    }
    var holdForced = opts.hold != null ? !!opts.hold : holdActive();
    var fOverride = (typeof opts.focus === 'number') ? opts.focus : undefined;
    var doRender = opts.render !== false;
    if (doRender) renderOnce(performance.now()); /* fresh camera before the first focus query */
    var done = 0;
    for (var i = 0; i < count; i++) {
      if (S.screen !== 'playing') break;
      /* A chapter card pending from the previous step is auto-dismissed BEFORE stepping,
         so auto-play loops never stall; a card raised by the final step stays pending
         (visible via __swarm.story()) until the next stepPlay call or dismissStory(). */
      if (S.storyHold) dismissStory(false);
      simStep(0, holdForced ? 1 : 0, fOverride);
      done++;
      if (S.screen === 'playing') {
        if (doRender) renderOnce(performance.now());
        syncUI(true);
      }
    }
    if (S.screen === 'playing') { renderOnce(performance.now()); syncUI(true); }
    return { ok: true, steps: done, game: Array.from(S.views.game), focus: S.focus, screen: S.screen, state: debugState(), story: debugStory() };
  }

  window.__swarm = {
    state: function () { return debugState(); },
    game: function () { return S.views ? Array.from(S.views.game) : []; },
    start: function (seed) { return (seed != null) ? startRun(seed) : startRun(); },
    stepPlay: function (n, opts) { return debugStepPlay(n, opts); },
    renderOnce: function () { renderOnce(performance.now()); return true; },
    setSeed: function (seed) {
      var s = setSeed(seed, { sync: true });
      if (S.screen === 'start' && S.W) initAttract();
      return s;
    },
    newSeed: function () {
      var s = setSeed(randomSeed(), { sync: true });
      if (S.screen === 'start' && S.W) initAttract();
      return s;
    },
    pause: function () { return pause(); },
    resume: function () { return resume(); },
    story: function () { return debugStory(); },
    dismissStory: function () { return dismissStory(false); },
    focus: function () {
      return { index: S.focus, x: S.focusPos.x, y: S.focusPos.y, radius: focusRadius(), pointer: { x: S.pointer.x, y: S.pointer.y, has: S.pointer.has } };
    },
    breaches: readBreaches,
    /* Same normalised [0..1] output as R.project; projectPx gives CSS pixels. */
    project: function (x, y, z) {
      if (!S.renderer) return null;
      try { return S.renderer.project(x, y, z); } catch (e) { return null; }
    },
    projectPx: function (x, y, z) { return projectWorld(x, y, z); }
  };
  try {
    Object.defineProperty(window.__swarm, 'renderer', { get: function () { return S.renderer; }, enumerable: true });
  } catch (e) { window.__swarm.renderer = null; }

  /* ══════════════════════════════════════════════════════════════════════════
     Boot
     ══════════════════════════════════════════════════════════════════════════ */
  async function boot() {
    try { muted = (localStorage.getItem(MUTE_KEY) === '1'); } catch (e) { muted = false; }
    Sfx.initMuted(muted);
    applyMute();
    bindUI();

    var parsed = parseSeedFromURL();
    setSeed(parsed == null ? DEFAULT_SEED : parsed, { sync: true });

    try {
      S.W = await loadWasm();
      S.ptrs = {
        rbc: allocFloats(S.W, RBC_N), plt: allocFloats(S.W, PLT_N), swarm: allocFloats(S.W, SWARM_N),
        breach: allocFloats(S.W, BREACH_N), game: allocFloats(S.W, N_GAME)
      };
      S.views = null; S.memBuf = null;
      refreshViews();
    } catch (err) { fatal(err); return; }

    try { S.renderer = createRenderer(); } catch (err) { fatal(new Error('3D renderer: ' + ((err && err.message) || err))); return; }

    /* Attract mode (mode 1) plays behind the title screen. */
    S.ready = true;
    initAttract();
    S.lastNow = null;
    renderOnce(performance.now());
    requestAnimationFrame(frameLoop);
  }

  boot().catch(function (err) { fatal(err); });
})();
