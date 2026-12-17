/* ==========================================================================
   Echos — procedural interaction sound design
   --------------------------------------------------------------------------
   Real-time WebAudio synthesis only: no sample files, no network, no deps.

   Coverage strategy (so app.js / core.js stay untouched):
     1. Document/window capture listeners classify every user gesture and play
        the right sound (buttons, lid, disc, deck, search, login, progress,
        zoom, keyboard shortcuts, drags, drops, hover ...).
     2. A MutationObserver watches app.js' own DOM state (data-scene,
        data-view, .is-open, .is-on, deck data-state, overlay is-open, theme)
        so transitions that app.js performs asynchronously (lid closing,
        return-to-shelf, auto-advance, ...) still get a sound exactly once.
     3. window.EchosSound.play(name) is exposed for explicit hooks if needed.

   Silence rule for natural auto-advance:
     - an `ended` event on <audio id="audio"> opens a suppression window, and
     - any deck transition that happens WITHOUT a recent user gesture is
       treated as automatic (ticker-driven nextTrackAuto) and suppressed.
     Nothing is scheduled from the automatic path (track / playStart / pause).
   ========================================================================== */
(function () {
  'use strict';
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (window.EchosSound) return;

  var VERSION = '1.0.0';
  var settings = { volume: 0.62, hover: true };

  /* ---------- runtime state ---------- */
  var ctx = null;
  var master = null;
  var noiseBuffer = null;
  var activeVoices = 0;
  var MAX_VOICES = 34;
  var humStarted = false;
  var userGestured = false;
  var lastGestureAt = -1e9;
  var endedAt = -1e9;
  var autoMuteUntil = 0;
  var lastHoverAt = -1e9;
  var lastZoomAt = -1e9;
  var lastScrubAt = -1e9;
  var lastVolumeAt = -1e9;
  var lastKeyAt = -1e9;
  var lastSeekAt = -1e9;
  var lastDragEndAt = -1e9;
  var lastShakeAt = -1e9;
  var drag = { active: false, started: false, kind: '', over: false };
  var lastPlayed = {};
  var lastAnyPlay = -1e9;
  var autoAdvancePending = false;
  var lastSnap = null;
  var observer = null;
  var flushTimer = 0;
  var history = [];
  var MAX_HISTORY = 48;

  function q(sel, root) { return (root || document).querySelector(sel); }
  function now() { return performance.now(); }
  function rand(a, b) { return a + Math.random() * (b - a); }
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }

  function note(name, ok) {
    history.push({ t: Math.round(now()), name: name, ok: ok !== false });
    if (history.length > MAX_HISTORY) history.shift();
  }

  /* ==========================================================================
     AUDIO GRAPH
     ========================================================================== */
  function makeNoiseBuffer(ac) {
    var len = Math.floor(ac.sampleRate * 1.5);
    var buf = ac.createBuffer(1, len, ac.sampleRate);
    var data = buf.getChannelData(0);
    var last = 0;
    for (var i = 0; i < len; i++) {
      var white = Math.random() * 2 - 1;
      /* a little crinkle on top of white noise reads as plastic / paper friction */
      last = (last + white * 0.42) * 0.7;
      data[i] = clamp(white * 0.62 + last * 0.5, -1, 1);
    }
    return buf;
  }

  function ensureContext() {
    if (ctx) return ctx;
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try { ctx = new AC({ latencyHint: 'interactive' }); }
    catch (e) { try { ctx = new AC(); } catch (e2) { ctx = null; return null; } }
    var comp = ctx.createDynamicsCompressor();
    try {
      comp.threshold.value = -22;
      comp.knee.value = 22;
      comp.ratio.value = 5;
      comp.attack.value = 0.002;
      comp.release.value = 0.18;
    } catch (e) { /* older implementations */ }
    master = ctx.createGain();
    master.gain.value = settings.volume;
    master.connect(comp);
    comp.connect(ctx.destination);
    noiseBuffer = makeNoiseBuffer(ctx);
    return ctx;
  }

  /* a whisper-quiet motor ambience under the player — the room tone of a hi-fi */
  function startHum() {
    if (!ctx || !master || humStarted) return;
    humStarted = true;
    try {
      var g = ctx.createGain();
      g.gain.value = 0.0042;
      var lp = ctx.createBiquadFilter();
      lp.type = 'lowpass'; lp.frequency.value = 140; lp.Q.value = 0.4;
      var o1 = ctx.createOscillator(); o1.type = 'sine'; o1.frequency.value = 58;
      var o2 = ctx.createOscillator(); o2.type = 'triangle'; o2.frequency.value = 116;
      var g2 = ctx.createGain(); g2.gain.value = 0.32;
      o1.connect(lp); o2.connect(g2); g2.connect(lp); lp.connect(g); g.connect(master);
      o1.start(); o2.start();
    } catch (e) { /* ignore */ }
  }

  function connectOut(pan) {
    if (pan && ctx.createStereoPanner) {
      try {
        var p = ctx.createStereoPanner();
        p.pan.value = clamp(pan, -1, 1);
        p.connect(master);
        return p;
      } catch (e) { /* fall through */ }
    }
    return master;
  }

  function track(node, dur) {
    activeVoices++;
    var done = false;
    function finish() { if (done) return; done = true; activeVoices = Math.max(0, activeVoices - 1); }
    try { node.onended = finish; } catch (e) {}
    window.setTimeout(finish, Math.max(60, (dur + 0.14) * 1000));
  }

  /* ---------- primitives ---------- */

  /* filtered noise burst: friction, plastic, air */
  function noise(o) {
    if (!ctx || !noiseBuffer) return;
    var dur = o.dur || 0.05;
    var gain = o.gain == null ? 0.02 : o.gain;
    if (gain <= 0.00015) return;
    var t0 = ctx.currentTime + (o.t || 0);
    var src = ctx.createBufferSource();
    src.buffer = noiseBuffer;
    src.loop = true;
    src.playbackRate.value = o.rate || 1;
    var flt = ctx.createBiquadFilter();
    flt.type = o.type || 'bandpass';
    var f0 = Math.max(30, o.freq || 1200);
    flt.frequency.setValueAtTime(f0, t0);
    if (o.freqEnd && o.freqEnd !== f0) {
      flt.frequency.exponentialRampToValueAtTime(Math.max(30, o.freqEnd), t0 + (o.sweep || dur));
    }
    flt.Q.value = o.q == null ? 1 : o.q;
    var g = ctx.createGain();
    var atk = Math.min(o.attack == null ? 0.002 : o.attack, dur * 0.7);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(gain, t0 + Math.max(0.001, atk));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(flt); flt.connect(g); g.connect(connectOut(o.pan));
    src.start(t0, Math.random() * 1.2);
    src.stop(t0 + dur + 0.03);
    track(src, dur + 0.03);
  }

  /* oscillator blip: mechanical body, motor, chime */
  function tone(o) {
    if (!ctx) return;
    var dur = o.dur || 0.08;
    var gain = o.gain == null ? 0.02 : o.gain;
    if (gain <= 0.00015) return;
    var t0 = ctx.currentTime + (o.t || 0);
    var osc = ctx.createOscillator();
    osc.type = o.type || 'sine';
    var f0 = Math.max(20, o.freq || 440);
    osc.frequency.setValueAtTime(f0, t0);
    if (o.freqEnd && o.freqEnd !== f0) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.freqEnd), t0 + (o.glide || dur));
    }
    var g = ctx.createGain();
    var atk = Math.min(o.attack == null ? 0.004 : o.attack, dur * 0.8);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(gain, t0 + Math.max(0.001, atk));
    if (o.hold) g.gain.setValueAtTime(gain, t0 + Math.max(0.001, atk) + o.hold);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    var tail = osc;
    if (o.lowpass) {
      var lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = o.lowpass;
      lp.Q.value = 0.5;
      osc.connect(lp);
      tail = lp;
    }
    tail.connect(g); g.connect(connectOut(o.pan));
    osc.start(t0); osc.stop(t0 + dur + 0.03);
    track(osc, dur + 0.03);
  }

  /* small plastic click (buttons, keys, clicks) */
  function tick(o) {
    o = o || {};
    var s = o.strength == null ? 1 : o.strength;
    var t = o.t || 0;
    var pan = o.pan;
    noise({ t: t, dur: 0.026, gain: 0.05 * s, type: 'bandpass', freq: (o.freq || 2100) * rand(0.94, 1.06), q: 0.95, attack: 0.0008, pan: pan });
    noise({ t: t, dur: 0.012, gain: 0.017 * s, type: 'highpass', freq: 3600, q: 0.7, attack: 0.0006, pan: pan });
    tone({ t: t, dur: 0.034, type: 'triangle', freq: (o.body || 172) * rand(0.95, 1.06), freqEnd: (o.body || 172) * 0.6, gain: 0.027 * s, attack: 0.0012, lowpass: 900, pan: pan });
  }

  /* hollow box thock (lid, disc, case) */
  function thock(o) {
    o = o || {};
    var s = o.strength == null ? 1 : o.strength;
    var t = o.t || 0;
    tone({ t: t, dur: o.dur || 0.085, type: 'triangle', freq: o.low || 110, freqEnd: (o.low || 110) * 0.56, gain: 0.044 * s, attack: 0.002, lowpass: o.lowpass || 520, pan: o.pan });
    noise({ t: t, dur: 0.035, gain: 0.028 * s, type: 'bandpass', freq: o.noiseFreq || 420, q: 0.9, attack: 0.002, pan: o.pan });
  }

  /* tiny glass/acrylic ring (CD edge, case catch) */
  function ping(o) {
    o = o || {};
    var f = o.freq || 1568;
    var g = o.gain == null ? 0.006 : o.gain;
    tone({ t: o.t || 0, dur: o.dur || 0.32, type: 'sine', freq: f, gain: g, attack: 0.006, pan: o.pan, lowpass: 5000 });
    tone({ t: (o.t || 0) + 0.004, dur: (o.dur || 0.32) * 0.8, type: 'sine', freq: f * 2.01, gain: g * 0.32, attack: 0.006, pan: o.pan });
  }

  /* ==========================================================================
     RECIPES  (name -> scheduler; every gain kept low & short on purpose)
     ========================================================================== */
  var recipes = {};
  function def(name, fn) { recipes[name] = fn; }

  /* --- generic UI --- */
  def('click', function () { tick({ strength: 1 }); });
  def('hover', function () {
    noise({ dur: 0.016, gain: 0.0072, type: 'bandpass', freq: rand(2500, 3100), q: 1.1, attack: 0.0007 });
    tone({ dur: 0.022, type: 'triangle', freq: rand(330, 360), freqEnd: 260, gain: 0.004, attack: 0.001, lowpass: 900 });
  });
  def('menu', function () {
    tick({ strength: 0.8, freq: 2350, body: 205 });
    noise({ t: 0.004, dur: 0.09, gain: 0.009, type: 'bandpass', freq: 1500, freqEnd: 900, q: 0.7, attack: 0.012 });
    tone({ t: 0.004, dur: 0.07, type: 'sine', freq: 300, freqEnd: 230, gain: 0.0055, attack: 0.004 });
  });
  def('nav', function () {
    tick({ strength: 0.55, freq: 2000, body: 150 });
    noise({ t: 0.01, dur: 0.17, gain: 0.011, type: 'bandpass', freq: 700, freqEnd: 1500, sweep: 0.16, q: 0.8, attack: 0.04 });
    tone({ t: 0.02, dur: 0.09, type: 'sine', freq: 200, freqEnd: 260, gain: 0.006, attack: 0.01, lowpass: 900 });
  });
  def('layout', function () {
    tick({ strength: 0.6, freq: 2200, body: 160 });
    noise({ t: 0.015, dur: 0.06, gain: 0.011, type: 'bandpass', freq: 950, q: 1.4, attack: 0.006 });
    tick({ t: 0.085, strength: 0.75, freq: 2000, body: 150 });
    thock({ t: 0.09, strength: 0.35, low: 130, dur: 0.06 });
  });
  def('theme', function () {
    tick({ strength: 0.7, freq: 2300, body: 190 });
    ping({ t: 0.02, freq: 1174.7, gain: 0.006, dur: 0.28 });
    ping({ t: 0.1, freq: 1568, gain: 0.0045, dur: 0.3 });
    noise({ t: 0.01, dur: 0.03, gain: 0.004, type: 'highpass', freq: 5200, q: 0.6, attack: 0.004 });
  });
  def('mute', function () {
    tick({ strength: 0.75, freq: 2300, body: 180 });
    noise({ t: 0.015, dur: 0.05, gain: 0.006, type: 'bandpass', freq: 2600, q: 1.2, attack: 0.004 });
  });
  def('fullscreenOn', function () {
    noise({ dur: 0.14, gain: 0.009, type: 'bandpass', freq: 700, freqEnd: 2400, sweep: 0.12, q: 0.9, attack: 0.04 });
    tick({ strength: 0.6, freq: 2200, body: 170 });
    ping({ t: 0.11, freq: 1318.5, gain: 0.0032, dur: 0.22 });
  });
  def('fullscreenOff', function () {
    noise({ dur: 0.14, gain: 0.009, type: 'bandpass', freq: 2200, freqEnd: 650, sweep: 0.12, q: 0.9, attack: 0.02 });
    tick({ strength: 0.55, freq: 2000, body: 150 });
    ping({ t: 0.05, freq: 880, gain: 0.0028, dur: 0.22 });
  });

  /* --- keyboard --- */
  def('key', function () {
    tick({ strength: 0.42, freq: rand(2350, 2750), body: rand(190, 225) });
    noise({ t: 0.005, dur: 0.02, gain: 0.007, type: 'bandpass', freq: 1800, q: 1.1, attack: 0.001 });
  });

  /* --- search --- */
  def('searchOpen', function () {
    tick({ strength: 0.75, freq: 2300, body: 190 });
    noise({ t: 0.01, dur: 0.2, gain: 0.013, type: 'bandpass', freq: 600, freqEnd: 2200, sweep: 0.19, q: 0.8, attack: 0.05 });
    ping({ t: 0.13, freq: 1318.5, gain: 0.004, dur: 0.2 });
  });
  def('searchClose', function () {
    tick({ strength: 0.6, freq: 1900, body: 150 });
    noise({ t: 0.005, dur: 0.18, gain: 0.011, type: 'bandpass', freq: 1800, freqEnd: 500, sweep: 0.16, q: 0.8, attack: 0.015 });
    ping({ t: 0.02, freq: 880, gain: 0.003, dur: 0.18 });
  });
  def('submit', function () {
    tick({ strength: 1, freq: 2200, body: 178 });
    tick({ t: 0.07, strength: 0.6, freq: 2700, body: 210 });
    noise({ t: 0.005, dur: 0.05, gain: 0.008, type: 'bandpass', freq: 1200, q: 1 });
  });
  def('refresh', function () {
    tick({ strength: 0.45, freq: 2500, body: 205 });
    tick({ t: 0.05, strength: 0.5, freq: 2600, body: 205 });
    tick({ t: 0.1, strength: 0.55, freq: 2450, body: 195 });
    noise({ t: 0.02, dur: 0.13, gain: 0.006, type: 'bandpass', freq: 3000, q: 0.9, attack: 0.03 });
  });
  def('resultAdd', function () {
    tick({ strength: 1, freq: 2200, body: 185 });
    thock({ t: 0.01, strength: 0.35, low: 150, dur: 0.06 });
    ping({ t: 0.035, freq: 1568, gain: 0.0035, dur: 0.26 });
  });
  def('resultAdded', function () {
    tick({ strength: 0.85, freq: 2500, body: 200 });
    ping({ t: 0.03, freq: 1760, gain: 0.005, dur: 0.3 });
    noise({ t: 0.02, dur: 0.045, gain: 0.007, type: 'bandpass', freq: 3400, q: 1.3, attack: 0.003 });
  });
  def('resultRestore', function () {
    thock({ strength: 0.5, low: 130, dur: 0.07 });
    ping({ t: 0.02, freq: 1318.5, gain: 0.0045, dur: 0.26 });
    ping({ t: 0.1, freq: 1046.5, gain: 0.0035, dur: 0.28 });
    tick({ t: 0.01, strength: 0.55, freq: 2300, body: 180 });
  });

  /* --- login --- */
  def('loginOpen', function () {
    tick({ strength: 0.7, freq: 2300, body: 170 });
    noise({ t: 0.01, dur: 0.1, gain: 0.008, type: 'bandpass', freq: 1200, freqEnd: 1700, q: 0.8, attack: 0.02 });
    ping({ t: 0.09, freq: 1174.7, gain: 0.0032, dur: 0.22 });
  });
  def('loginClose', function () {
    tick({ strength: 0.6, freq: 2000, body: 150 });
    noise({ t: 0.005, dur: 0.09, gain: 0.008, type: 'bandpass', freq: 1300, freqEnd: 600, q: 0.8, attack: 0.012 });
    thock({ t: 0.07, strength: 0.3, low: 140, dur: 0.06 });
  });
  def('logout', function () {
    tick({ strength: 0.8, freq: 2100, body: 170 });
    ping({ t: 0.03, freq: 1046.5, gain: 0.0035, dur: 0.24 });
    ping({ t: 0.13, freq: 783.99, gain: 0.003, dur: 0.28 });
  });

  /* --- CD case & discs --- */
  def('openInspect', function () {
    tick({ strength: 0.9, freq: 2100, body: 160 });
    noise({ t: 0.03, dur: 0.22, gain: 0.012, type: 'bandpass', freq: 700, freqEnd: 1600, sweep: 0.2, q: 0.85, attack: 0.04 });
    ping({ t: 0.17, freq: 1568, gain: 0.0035, dur: 0.3 });
  });
  def('caseReturn', function () {
    thock({ t: 0, strength: 0.9, low: 120, dur: 0.09 });
    noise({ t: 0.04, dur: 0.24, gain: 0.013, type: 'bandpass', freq: 900, freqEnd: 400, sweep: 0.22, q: 0.7, attack: 0.035 });
    tick({ t: 0.22, strength: 0.5, freq: 1900, body: 140 });
    ping({ t: 0.25, freq: 1174.7, gain: 0.0028, dur: 0.26 });
  });
  def('lidOpen', function () {
    thock({ t: 0, strength: 0.55, low: 150, dur: 0.06 });
    noise({ t: 0.01, dur: 0.15, gain: 0.012, type: 'bandpass', freq: 600, freqEnd: 1300, sweep: 0.14, q: 0.8, attack: 0.03 });
    ping({ t: 0.1, freq: 1568, gain: 0.0026, dur: 0.26 });
    tick({ t: 0.13, strength: 0.35, freq: 2300, body: 180 });
  });
  def('lidClose', function () {
    thock({ t: 0, strength: 1.05, low: 105, dur: 0.1, lowpass: 480, noiseFreq: 380 });
    tick({ t: 0.005, strength: 0.55, freq: 1900, body: 150 });
    noise({ t: 0, dur: 0.045, gain: 0.008, type: 'lowpass', freq: 3000, q: 0.6, attack: 0.003 });
    ping({ t: 0.02, freq: 1174.7, gain: 0.003, dur: 0.3 });
    tick({ t: 0.085, strength: 0.3, freq: 2100, body: 165 });
  });
  def('discOut', function () {
    tick({ strength: 0.8, freq: 2200, body: 180 });
    noise({ t: 0.02, dur: 0.2, gain: 0.014, type: 'bandpass', freq: 700, freqEnd: 1700, sweep: 0.18, q: 1.2, attack: 0.03 });
    noise({ t: 0.12, dur: 0.05, gain: 0.006, type: 'bandpass', freq: 2600, q: 1.5, attack: 0.006 });
    ping({ t: 0.18, freq: 1760, gain: 0.0036, dur: 0.3 });
  });
  def('discReturn', function () {
    tick({ strength: 0.7, freq: 2000, body: 170 });
    noise({ t: 0.02, dur: 0.2, gain: 0.013, type: 'bandpass', freq: 1600, freqEnd: 650, sweep: 0.18, q: 1.1, attack: 0.025 });
    thock({ t: 0.17, strength: 0.6, low: 135, dur: 0.07, noiseFreq: 520 });
    ping({ t: 0.18, freq: 1568, gain: 0.003, dur: 0.26 });
  });
  def('remove', function () {
    thock({ strength: 0.7, low: 120, dur: 0.08, noiseFreq: 420 });
    tick({ t: 0.02, strength: 0.55, freq: 1800, body: 140 });
    noise({ t: 0.03, dur: 0.18, gain: 0.01, type: 'bandpass', freq: 900, freqEnd: 450, q: 0.8, attack: 0.03 });
  });
  def('discLift', function () {
    tick({ strength: 0.85, freq: 2250, body: 180 });
    noise({ t: 0.02, dur: 0.12, gain: 0.01, type: 'bandpass', freq: 500, freqEnd: 1200, sweep: 0.1, q: 0.8, attack: 0.03 });
    tone({ t: 0.02, dur: 0.06, type: 'sine', freq: 420, freqEnd: 520, gain: 0.0055, attack: 0.01, lowpass: 1400 });
  });
  def('discDropCase', function () {
    noise({ t: 0, dur: 0.12, gain: 0.011, type: 'bandpass', freq: 1400, freqEnd: 700, sweep: 0.1, q: 0.9, attack: 0.02 });
    thock({ t: 0.055, strength: 0.65, low: 120, dur: 0.08, noiseFreq: 460 });
    tick({ t: 0.065, strength: 0.45, freq: 2300, body: 190 });
    ping({ t: 0.1, freq: 1568, gain: 0.0034, dur: 0.28 });
  });
  def('discDropOnDeck', function () {
    thock({ t: 0, strength: 0.9, low: 120, dur: 0.085, lowpass: 520 });
    noise({ t: 0, dur: 0.08, gain: 0.011, type: 'bandpass', freq: 520, freqEnd: 260, q: 0.9, attack: 0.004 });
    tick({ t: 0.008, strength: 0.3, freq: 2200, body: 190 });
    ping({ t: 0.03, freq: 1318.5, gain: 0.003, dur: 0.3 });
  });
  def('discSeat', function () {
    thock({ t: 0, strength: 1, low: 100, dur: 0.1, noiseFreq: 360 });
    tick({ t: 0.005, strength: 0.6, freq: 1900, body: 150 });
    noise({ t: 0, dur: 0.05, gain: 0.01, type: 'bandpass', freq: 420, q: 0.9, attack: 0.004 });
    ping({ t: 0.03, freq: 1568, gain: 0.0034, dur: 0.3 });
    ping({ t: 0.11, freq: 1174.7, gain: 0.0026, dur: 0.3 });
  });
  def('packAll', function () {
    noise({ dur: 0.26, gain: 0.012, type: 'bandpass', freq: 900, freqEnd: 450, sweep: 0.24, q: 0.7, attack: 0.04 });
    tick({ strength: 0.5, freq: 2000, body: 160 });
    thock({ t: 0.24, strength: 0.55, low: 115, dur: 0.085 });
    tick({ t: 0.25, strength: 0.4, freq: 2100, body: 170 });
  });

  /* --- dragging --- */
  def('dragStart', function () {
    tick({ strength: 0.8, freq: 2300, body: 185 });
    noise({ t: 0.01, dur: 0.1, gain: 0.009, type: 'bandpass', freq: 600, freqEnd: 1100, sweep: 0.08, q: 0.8, attack: 0.02 });
    tone({ t: 0.02, dur: 0.06, type: 'sine', freq: 380, freqEnd: 470, gain: 0.005, attack: 0.008, lowpass: 1300 });
  });
  def('dragDrop', function () {
    thock({ t: 0, strength: 0.8, low: 120, dur: 0.08 });
    noise({ t: 0, dur: 0.09, gain: 0.009, type: 'bandpass', freq: 900, freqEnd: 500, q: 0.8, attack: 0.01 });
    tick({ t: 0.01, strength: 0.45, freq: 2100, body: 180 });
  });
  def('dragOver', function () {
    tone({ dur: 0.02, type: 'sine', freq: 880, gain: 0.006, attack: 0.003 });
    noise({ dur: 0.014, gain: 0.0055, type: 'bandpass', freq: 2600, q: 1.4, attack: 0.001 });
  });

  /* --- player --- */
  def('playStart', function () {
    tick({ strength: 0.55, freq: 2300, body: 190 });
    noise({ t: 0.02, dur: 0.34, gain: 0.009, type: 'bandpass', freq: 260, freqEnd: 620, sweep: 0.3, q: 0.8, attack: 0.12 });
    tone({ t: 0.03, dur: 0.36, type: 'triangle', freq: 36, freqEnd: 58, gain: 0.011, glide: 0.32, attack: 0.12, lowpass: 160 });
  });
  def('resume', function () {
    tick({ strength: 0.45, freq: 1900, body: 150 });
    noise({ t: 0.01, dur: 0.26, gain: 0.007, type: 'bandpass', freq: 280, freqEnd: 560, sweep: 0.22, q: 0.8, attack: 0.1 });
    tone({ t: 0.02, dur: 0.28, type: 'triangle', freq: 38, freqEnd: 56, gain: 0.009, glide: 0.24, attack: 0.1, lowpass: 160 });
  });
  def('pause', function () {
    thock({ t: 0, strength: 0.5, low: 130, dur: 0.07 });
    noise({ t: 0.01, dur: 0.28, gain: 0.007, type: 'bandpass', freq: 560, freqEnd: 220, sweep: 0.24, q: 0.8, attack: 0.03 });
    tone({ t: 0.02, dur: 0.26, type: 'triangle', freq: 56, freqEnd: 30, gain: 0.008, glide: 0.22, attack: 0.02, lowpass: 150 });
  });
  def('next', function () {
    tick({ strength: 0.75, freq: 2200, body: 170 });
    noise({ t: 0.015, dur: 0.09, gain: 0.009, type: 'bandpass', freq: 1100, q: 0.9, attack: 0.01 });
    thock({ t: 0.1, strength: 0.45, low: 140, dur: 0.065 });
    tick({ t: 0.105, strength: 0.4, freq: 2500, body: 190 });
  });
  def('prev', function () {
    tick({ strength: 0.7, freq: 2000, body: 170 });
    noise({ t: 0.015, dur: 0.1, gain: 0.009, type: 'bandpass', freq: 1600, freqEnd: 800, sweep: 0.08, q: 0.9, attack: 0.01 });
    thock({ t: 0.11, strength: 0.45, low: 140, dur: 0.065 });
    tick({ t: 0.115, strength: 0.4, freq: 2300, body: 190 });
  });
  def('track', function () {
    tick({ strength: 0.6, freq: 2100, body: 160 });
    noise({ t: 0.02, dur: 0.07, gain: 0.008, type: 'bandpass', freq: 900, q: 0.9, attack: 0.012 });
    tick({ t: 0.115, strength: 0.5, freq: 2300, body: 180 });
    thock({ t: 0.12, strength: 0.4, low: 140, dur: 0.06 });
  });
  def('scrub', function () {
    tick({ strength: 0.32, freq: 2300, body: 195 });
    noise({ dur: 0.02, gain: 0.004, type: 'bandpass', freq: 3200, q: 1.6, attack: 0.001 });
  });
  def('seek', function () {
    tick({ strength: 0.8, freq: 2200, body: 170 });
    noise({ t: 0.015, dur: 0.07, gain: 0.008, type: 'bandpass', freq: 1400, freqEnd: 900, q: 0.9, attack: 0.012 });
    thock({ t: 0.085, strength: 0.4, low: 140, dur: 0.06 });
  });
  def('volume', function () {
    tick({ strength: 0.3, freq: 2600, body: 210 });
    noise({ dur: 0.014, gain: 0.004, type: 'bandpass', freq: 3400, q: 1.4, attack: 0.001 });
  });

  /* --- shelf / camera / inspection zoom --- */
  def('zoom', function () {
    tick({ strength: 0.26, freq: 2800, body: 250 });
    noise({ dur: 0.012, gain: 0.004, type: 'bandpass', freq: 3600, q: 1.5, attack: 0.001 });
  });
  def('zoomIn', function () {
    noise({ dur: 0.03, gain: 0.006, type: 'bandpass', freq: 1400, freqEnd: 2800, sweep: 0.025, q: 1.2, attack: 0.006 });
    tone({ dur: 0.035, type: 'sine', freq: 520, freqEnd: 700, gain: 0.004, attack: 0.004 });
  });
  def('zoomOut', function () {
    noise({ dur: 0.03, gain: 0.006, type: 'bandpass', freq: 2400, freqEnd: 1200, sweep: 0.025, q: 1.2, attack: 0.005 });
    tone({ dur: 0.035, type: 'sine', freq: 620, freqEnd: 460, gain: 0.004, attack: 0.004 });
  });
  def('settle', function () {
    tick({ strength: 0.55, freq: 1900, body: 140 });
    thock({ t: 0.05, strength: 0.65, low: 110, dur: 0.09 });
    noise({ t: 0.03, dur: 0.14, gain: 0.008, type: 'bandpass', freq: 800, freqEnd: 400, q: 0.7, attack: 0.02 });
  });

  /* --- liner notes reader --- */
  def('linerOpen', function () {
    noise({ dur: 0.24, gain: 0.011, type: 'bandpass', freq: 1200, freqEnd: 2600, sweep: 0.22, q: 0.7, attack: 0.055 });
    tick({ t: 0.04, strength: 0.45, freq: 2400, body: 190 });
    noise({ t: 0.14, dur: 0.14, gain: 0.007, type: 'bandpass', freq: 3000, q: 0.8, attack: 0.045 });
    ping({ t: 0.2, freq: 1318.5, gain: 0.0026, dur: 0.26 });
  });
  def('linerClose', function () {
    noise({ dur: 0.2, gain: 0.01, type: 'bandpass', freq: 2400, freqEnd: 900, sweep: 0.18, q: 0.7, attack: 0.025 });
    tick({ t: 0.01, strength: 0.42, freq: 2000, body: 170 });
    thock({ t: 0.17, strength: 0.38, low: 140, dur: 0.075, noiseFreq: 500 });
  });

  /* ==========================================================================
     SILENCE RULE FOR NATURAL AUTO-ADVANCE
     A natural end of the track (audio `ended`, or the app's own ticker-driven
     advance with no recent user gesture) opens a short suppression window.
     Nothing is scheduled for track / playStart / pause on that path.
     ========================================================================== */
  var postAutoGuard = 0;          /* set on audio `ended` (ms timestamp) */

  function onAudioEnded(e) {
    var t = e && e.target;
    if (!t || (t.id !== 'audio' && !(t.classList && t.classList.contains('echos-audio')))) return;
    var at = now();
    endedAt = at;
    autoMuteUntil = Math.max(autoMuteUntil, at + 2600);
    postAutoGuard = at;
    var pre = lastSnap || snap();
    if (pre.scene === 'playing' && pre.deckState === 'playing') autoAdvancePending = true;
    note('auto:ended', false);
  }

  /* ==========================================================================
     DOM STATE SNAPSHOTS (what the app's own code does, observed not hooked)
     ========================================================================== */
  function snap() {
    var app = q('#app');
    var caseEl = q('.inspect-case');
    var deck = q('#deck');
    var deckDisc = q('#deckDisc');
    var sortMenu = q('#sortMenu');
    var layoutMenu = q('#layoutMenu');
    var returnPrompt = q('#returnPrompt');
    var discOutEl = q('#discOut');
    var active = document.activeElement;
    var addBtns = document.querySelectorAll('#searchResults .result-add');
    var resultAdded = 0;
    for (var i = 0; i < addBtns.length; i++) {
      if (addBtns[i].classList.contains('is-added')) resultAdded++;
    }
    var liner = q('#linerLayer');
    return {
      scene: app ? (app.dataset.scene || '') : '',
      view: app ? (app.dataset.view || '') : '',
      theme: document.documentElement.getAttribute('data-theme') || '',
      caseOpen: !!(caseEl && caseEl.classList.contains('is-open')),
      discOut: !!(discOutEl && discOutEl.classList.contains('is-visible')),
      isOn: !!(deckDisc && deckDisc.classList.contains('is-on')),
      deckState: deck ? (deck.dataset.state || '') : '',
      searchOpen: !!(q('#searchLayer') && q('#searchLayer').classList.contains('is-open')),
      loginOpen: !!(q('#loginLayer') && q('#loginLayer').classList.contains('is-open')),
      linerOpen: !!(liner && liner.classList.contains('is-open')),
      fs: !!(document.fullscreenElement || document.webkitFullscreenElement),
      menuOpen: !!((sortMenu && !sortMenu.hidden) || (layoutMenu && !layoutMenu.hidden)),
      returnVisible: !!(returnPrompt && !returnPrompt.hidden && returnPrompt.classList.contains('is-visible')),
      resultTotal: addBtns.length,
      resultAdded: resultAdded,
      active: active ? (active.id || active.tagName || '') : ''
    };
  }

  function scheduleFlush() {
    if (flushTimer) return;
    flushTimer = window.setTimeout(flush, 22);
  }

  function flush() {
    flushTimer = 0;
    var prev = lastSnap;
    var next = snap();
    lastSnap = next;
    if (!prev) return;
    var t = now();
    /* a track change with no recent gesture is an automatic advance, even if
       the `ended` event was missed (ticker / demo engine) */
    if (prev.deckState === 'playing' && next.deckState === 'loading' && (t - lastGestureAt) > 320) {
      autoAdvancePending = true;
      autoMuteUntil = Math.max(autoMuteUntil, t + 2600);
      postAutoGuard = t;
      note('auto:advance', false);
    }
    if (autoAdvancePending) {
      if (next.deckState !== 'loading') {
        autoAdvancePending = false;
        autoMuteUntil = Math.max(autoMuteUntil, now() + 450);
        postAutoGuard = now();
        note('auto:settled', false);
      }
      return;
    }
    if (t < autoMuteUntil) return;
    handleTransitions(prev, next);
    handleFineTransitions(prev, next);
  }

  /* coarse state: overlays, theme, fullscreen, scenes and views */
  function handleTransitions(a, b) {
    var t = now();
    var gestureAge = t - lastGestureAt;

    if (!a.searchOpen && b.searchOpen) playAuto('searchOpen');
    else if (a.searchOpen && !b.searchOpen) {
      var closedByAdd = b.resultAdded > a.resultAdded && a.resultTotal === b.resultTotal && b.resultTotal > 0;
      if (!closedByAdd) playAuto('searchClose');
    }
    if (!a.loginOpen && b.loginOpen) playAuto('loginOpen');
    else if (a.loginOpen && !b.loginOpen) playAuto('loginClose');
    if (!a.linerOpen && b.linerOpen) playAuto('linerOpen');
    else if (a.linerOpen && !b.linerOpen) playAuto('linerClose');
    if (!a.menuOpen && b.menuOpen) playAuto('menu');
    else if (a.menuOpen && !b.menuOpen) {
      /* closed by an outside click or Escape; stay quiet if something specific
         already played for this gesture */
      if (gestureAge < 280 && t - lastAnyPlay > 70) playAuto('click');
    }
    if (a.theme !== b.theme) playAuto('theme');
    if (a.fs !== b.fs) playAuto(b.fs ? 'fullscreenOn' : 'fullscreenOff');

    if (a.scene === b.scene) {
      if (a.view !== b.view && (b.scene === 'shelf' || b.scene === 'wall')) playAuto('nav');
      return;
    }
    if (a.scene === 'shelf' && b.scene === 'wall') playAuto('nav');
    else if (a.scene === 'wall' && b.scene === 'shelf') playAuto('nav');
    else if (b.scene === 'inspect') playAuto('openInspect');
    else if (a.scene === 'inspect' && (b.scene === 'shelf' || b.scene === 'wall')) {
      playAuto('caseReturn');
      if (b.view !== a.view) playAuto('nav');
    } else if (a.scene === 'playing' && (b.scene === 'shelf' || b.scene === 'wall')) {
      playAuto('caseReturn');
      if (b.view !== a.view && b.view !== 'shelf') playAuto('nav');
    }
    /* inspect -> playing: the disc landing on the platter is fired by the
       isOn transition in handleFineTransitions (after the ~700ms flight), so
       the drop sound and the seat sound never stack on the same frame. */
  }

  /* fine state: lid, tray disc, platter disc, deck transport, search results */
  function handleFineTransitions(a, b) {
    if (a.caseOpen !== b.caseOpen) {
      if (b.caseOpen) playAuto('lidOpen'); else playAuto('lidClose');
    }
    if (a.discOut !== b.discOut) {
      if (b.discOut) playAuto('discOut'); else playAuto('discReturn');
    }
    if (a.isOn !== b.isOn) {
      if (b.isOn) playAuto('discSeat'); else playAuto('discLift');
    }
    if (a.deckState !== b.deckState) {
      if (a.deckState === 'paused' && b.deckState === 'playing') playAuto('resume');
      else if (a.deckState === 'playing' && b.deckState === 'paused') {
        /* a pause with no recent gesture is the app auto-pausing (drag start of
           the platter disc, pack-away, track end): keep it silent */
        if (now() - lastGestureAt > 900) {
          autoMuteUntil = Math.max(autoMuteUntil, now() + 500);
          note('auto:pause', false);
        } else playAuto('pause');
      } else if (a.deckState === 'loading' && b.deckState === 'playing') playAuto('playStart');
      else if (a.deckState === 'playing' && b.deckState === 'loading') playAuto('track');
    }
    if (b.resultAdded > a.resultAdded && a.resultTotal === b.resultTotal && b.resultTotal > 0) {
      playAuto('resultAdded');
    }
  }

  /* ==========================================================================
     PUBLIC PLAY + TRANSIENT DEDUPE
     Every sound fires at most once per window, whether it came from the click
     classifier, a keyboard shortcut, or the state observer.
     ========================================================================== */
  var DEDUPE = {
    openInspect: 900, caseReturn: 1600, lidOpen: 1000, lidClose: 1000,
    searchOpen: 700, searchClose: 700, loginOpen: 700, loginClose: 700,
    menu: 500, theme: 1200, nav: 800, layout: 500,
    discSeat: 2000, discLift: 900, discOut: 900, discReturn: 900,
    playStart: 900, track: 800, resume: 700, pause: 700, next: 500, prev: 500,
    resultAdded: 80, linerOpen: 700, linerClose: 700,
    fullscreenOn: 900, fullscreenOff: 900
  };
  function markPlayed(name) { lastPlayed[name] = now(); }

  function play(name, opts) {
    opts = opts || {};
    var r = recipes[name];
    if (!r) return false;
    var t = now();
    if (!userGestured) { note(name, false); return false; }
    if (t < autoMuteUntil) { note(name, false); return false; }
    var ac = ensureContext();
    if (!ac) { note(name, false); return false; }
    var started = function () {
      lastPlayed[name] = now();
      lastAnyPlay = now();
    };
    if (ac.state === 'suspended') {
      /* first gesture: resume, then run the recipe once the context is live */
      var p = null;
      try { p = ac.resume(); } catch (e) { /* ignore */ }
      var retried = false;
      var run = function () {
        if (retried) return;
        retried = true;
        if (now() - t > 320) { note(name, false); return; }
        if (ac.state !== 'running') { note(name, false); return; }
        try { r(opts); } catch (e) { note(name, false); return; }
        started();
        note(name, true);
      };
      if (p && typeof p.then === 'function') p.then(run, function () { note(name, false); });
      else note(name, false);
      return false;
    }
    if (ac.state !== 'running') { note(name, false); return false; }
    try { r(opts); } catch (e) { note(name, false); return false; }
    started();
    note(name, true);
    return true;
  }

  /* firing-guard for explicit app.js hooks: never doubles a delegated sound */
  function once(name, ms) {
    var t = lastPlayed[name];
    if (t != null && now() - t < (ms || DEDUPE[name] || 150)) return false;
    return play(name);
  }

  function playAuto(name, opts) {
    var t = lastPlayed[name];
    if (t != null && now() - t < (DEDUPE[name] || 150)) { note(name, false); return false; }
    return play(name, opts);
  }

  function playCaseReturn() {
    play('caseReturn');
    markPlayed('caseReturn');
    markPlayed('lidClose');
  }

  function setVolume(v) {
    v = clamp(Number(v) || 0, 0, 1);
    settings.volume = v;
    if (master && ctx) {
      try { master.gain.setTargetAtTime(v, ctx.currentTime, 0.025); } catch (e) { master.gain.value = v; }
    }
    return v;
  }

  function markGesture() {
    lastGestureAt = now();
    userGestured = true;
    autoMuteUntil = 0;
    var ac = ensureContext();
    if (!ac) return;
    startHum();
    if (ac.state === 'suspended') {
      try {
        var p = ac.resume();
        if (p && typeof p.catch === 'function') p.catch(function () {});
      } catch (e) { /* ignore */ }
    }
  }

  /* ==========================================================================
     CLICK CLASSIFIER (window capture on `click`; see also pointer drag below)
     ========================================================================== */
  function isLidClick(e) {
    if (e.target && e.target.closest && e.target.closest('.insp-lid')) return true;
    if (!e.target || !e.clientX && !e.clientY) return false;
    var pre = snap();
    if (!pre.caseOpen || !e.target.closest || !e.target.closest('#inspectRig')) return false;
    if (typeof document.elementsFromPoint !== 'function') return false;
    var stack = document.elementsFromPoint(e.clientX, e.clientY);
    for (var i = 0; i < stack.length; i++) {
      var el = stack[i];
      if (!el.closest) continue;
      if (el.closest('.insp-lid')) return true;
      if (el.closest('.in-tray') || el.closest('#discOut') || el.closest('.deck') || el.closest('.info-panel') || el.closest('.dock')) return false;
    }
    return false;
  }

  function isDisabled(el) {
    if (!el || !el.closest) return false;
    var b = el.closest('button');
    return !!(b && (b.disabled || b.getAttribute('aria-disabled') === 'true'));
  }

  function lidClickSound(pre) {
    if (pre.caseOpen) {
      if (pre.discOut) { play('discReturn'); markPlayed('discReturn'); }
      else { play('lidClose'); markPlayed('lidClose'); }
    } else {
      play('lidOpen');
      markPlayed('lidOpen');
    }
  }

  function onClickCapture(e) {
    markGesture();
    if (now() - lastDragEndAt < 380) return;
    var t = e.target;
    if (!t || !t.closest) return;
    if (isDisabled(t)) return;
    var pre = lastSnap || snap();
    var inInsp = pre.scene === 'inspect' || pre.scene === 'playing';

    /* the tray disc is a drag handle; taps on it do nothing in app.js */
    if (t.closest('.in-tray, .tray-hub, .tray-well, .tray-notch, #trayDisc')) return;

    if ((inInsp || pre.caseOpen) && isLidClick(e)) { lidClickSound(pre); return; }

    if (t.closest('#returnPrompt, #returnBtn, .return-prompt')) { playCaseReturn(); return; }

    if (t.closest('#fullscreenBtn, [data-fullscreen]')) {
      play(pre.fs ? 'fullscreenOff' : 'fullscreenOn');
      markPlayed(pre.fs ? 'fullscreenOff' : 'fullscreenOn');
      return;
    }

    var dock = t.closest('[data-dock-action]');
    if (dock) {
      var act = dock.getAttribute('data-dock-action');
      if (act === 'open-lid') { lidClickSound(pre); return; }
      if (act === 'play') { play('click'); return; }
      if (act === 'back') {
        if (pre.scene === 'inspect') playCaseReturn();
        else play('click');
        return;
      }
      if (act === 'remove') {
        play('remove');
        markPlayed('caseReturn');
        markPlayed('lidClose');
        return;
      }
      play('click');
      return;
    }

    if (t.closest('[data-close-search]')) { play('searchClose'); markPlayed('searchClose'); return; }
    if (t.closest('#searchBtn, #emptySearchBtn, #wallSearchBtn')) { play('searchOpen'); markPlayed('searchOpen'); return; }
    if (t.closest('[data-close-login]')) { play('loginClose'); markPlayed('loginClose'); return; }
    if (t.closest('#accountBtn')) {
      play(pre.loginOpen ? 'loginClose' : 'loginOpen');
      markPlayed(pre.loginOpen ? 'loginClose' : 'loginOpen');
      return;
    }
    if (t.closest('#loginRefresh')) { play('refresh'); return; }
    if (t.closest('#logoutBtn')) { play('logout'); return; }
    if (t.closest('[data-close-liner]')) { play('linerClose'); markPlayed('linerClose'); return; }
    if (t.closest('#panelDescMore, #panelDesc[data-reader="true"]')) { play('linerOpen'); markPlayed('linerOpen'); return; }

    /* search result actions (they are buttons; keep them in front of generic) */
    var add = t.closest('#searchResults .result-add, .result-add[data-add-id], [data-restore]');
    if (add) {
      if (add.classList.contains('is-restore') || add.hasAttribute('data-restore')) {
        play('resultRestore');
        markPlayed('resultRestore');
        markPlayed('resultAdded');   /* restoring closes the search: one clean sound */
      } else if (!add.classList.contains('is-added') && !add.disabled) {
        play('resultAdd');
        markPlayed('resultAdd');
      }
      return;
    }

    /* suggestion chips run the search directly (no form submit event): same sound as a submit */
    if (t.closest('#searchSuggest [data-q]')) { play('submit'); markPlayed('submit'); return; }

    if (t.closest('#progress')) return;  /* pointer handlers below play seek / scrub */

    if (t.closest('#prevBtn')) {
      if (pre.scene === 'playing') {
        if (currentSeconds() > 3.05) { play('seek'); markPlayed('track'); }
        else { play('prev'); markPlayed('track'); markPlayed('prev'); }
      } else play('click');
      return;
    }
    if (t.closest('#nextBtn')) {
      if (pre.scene === 'playing') { play('next'); markPlayed('track'); markPlayed('next'); }
      else play('click');
      return;
    }
    if (t.closest('#sortBtn, #layoutBtn')) { play('menu'); markPlayed('menu'); return; }
    if (t.closest('.sort-wrap .menu-item, .layout-wrap .menu-item, #sortMenu .menu-item, #layoutMenu .menu-item')) {
      if (t.closest('[data-layout]')) { play('layout'); markPlayed('layout'); }
      else play('click');
      return;
    }

    if (t.closest('#themeBtn')) { play('theme'); markPlayed('theme'); return; }
    if (t.closest('.seg-btn[data-view]')) { play('nav'); markPlayed('nav'); return; }

    if (t.closest('#brandHome')) {
      if (pre.scene === 'inspect') { playCaseReturn(); return; }
      if (pre.scene === 'playing') {
        if (pre.returnVisible) { playCaseReturn(); return; }
        play('packAll');
        markPlayed('pause');
        markPlayed('discLift');
        markPlayed('lidClose');
        markPlayed('caseReturn');
        return;
      }
      play('nav');
      markPlayed('nav');
      return;
    }

    if (t.closest('#playBtn, #playBig, .play-big')) {
      if (pre.scene === 'playing') {
        if (pre.deckState === 'playing') { play('pause'); markPlayed('pause'); }
        else if (pre.deckState === 'paused') { play('resume'); markPlayed('resume'); }
        else play('click');
      } else play('click');
      return;
    }

    if (t.closest('#muteBtn')) { play('mute'); return; }

    /* clicking anywhere on the deck (or its platter disc) toggles play/pause */
    if (t.closest('#deck')) {
      if (pre.scene === 'playing') {
        if (pre.deckState === 'playing') { play('pause'); markPlayed('pause'); }
        else if (pre.deckState === 'paused') { play('resume'); markPlayed('resume'); }
        else play('click');
      } else play('click');
      return;
    }

    if (t.closest('#packAllBtn')) {
      play('packAll');
      markPlayed('pause');
      markPlayed('discLift');
      markPlayed('lidClose');
      markPlayed('caseReturn');
      return;
    }

    var trackBtn = t.closest('#panelTracks [data-track-index], .panel-track');
    if (trackBtn) {
      var li = trackBtn.closest('.track-item');
      var isCurrent = !!(li && li.classList.contains('is-active'));
      if (pre.scene === 'playing' && isCurrent) {
        if (pre.deckState === 'playing') { play('pause'); markPlayed('pause'); }
        else if (pre.deckState === 'paused') { play('resume'); markPlayed('resume'); }
        else play('click');
      } else if (pre.scene === 'playing') {
        play('track');
        markPlayed('track');
      } else play('click');
      return;
    }

    if (t.closest('#emptyRestoreBtn, #wallRestoreBtn')) { play('resultRestore'); markPlayed('resultRestore'); markPlayed('resultAdded'); return; }
    if (t.closest('.wall-tile')) { play('openInspect'); markPlayed('openInspect'); return; }
    if (t.closest('.slot')) { play('openInspect'); markPlayed('openInspect'); return; }

    /* wire the click to the submit action for the search form button (the form
       `submit` event plays it once) */
    if (t.closest('button[type="submit"], input[type="submit"]')) {
      if (t.closest('#searchForm')) return;
      play('click');
      return;
    }

    if (t.closest('button, a[href], [role="button"], [role="switch"], [role="option"], [role="menuitem"]')) {
      play('click');
      return;
    }
  }

  /* current playback seconds, read from the progress slider's aria text */
  function currentSeconds() {
    var p = q('#progress');
    if (!p) return 0;
    var txt = p.getAttribute('aria-valuetext') || '';
    var m = /(\d+):(\d{2})/.exec(txt);
    if (m) return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
    var v = parseFloat(p.getAttribute('aria-valuenow'));
    return isNaN(v) ? 0 : v;
  }

  function onSubmit(e) {
    markGesture();
    if (e.target && e.target.id === 'searchForm') play('submit');
  }

  function onInput(e) {
    markGesture();
    var t = e.target;
    if (!t) return;
    var n = now();
    if (t.id === 'volume') {
      if (n - lastVolumeAt < 55) return;
      lastVolumeAt = n;
      play('volume');
    } else if (t.id === 'searchInput') {
      if (n - lastKeyAt < 45) return;
      lastKeyAt = n;
      play('key');
    }
  }

  /* keyboard shortcuts: the app handles them on window bubble, so we read the
     same key in capture and compare the pre-key state after the app ran */
  function afterKey(e, pre) {
    var t = e.target;
    var key = e.key || '';
    var scene = pre.scene;
    if (key === 'Escape') {
      if (pre.loginOpen) { play('loginClose'); markPlayed('loginClose'); return; }
      if (pre.searchOpen) { play('searchClose'); markPlayed('searchClose'); return; }
      if (pre.linerOpen) return;          /* extras.js handles it; observer plays */
      if (pre.menuOpen) return;           /* observer plays a soft click */
      if (scene === 'inspect') {
        if (pre.caseOpen) {
          if (pre.discOut) { play('discReturn'); markPlayed('discReturn'); }
          else { play('lidClose'); markPlayed('lidClose'); }
        } else playCaseReturn();
        return;
      }
      if (scene === 'playing') {
        if (pre.returnVisible) playCaseReturn();
        else if (pre.caseOpen && !pre.isOn) { play('lidClose'); markPlayed('lidClose'); }
      }
      return;
    }
    var editable = t && t.closest && t.closest('input, textarea, select, [contenteditable="true"]');
    if (editable) return;                 /* typing sounds come from `input` */
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    var onCtrl = !!(t && t.closest && t.closest('button, a, input, select, textarea, [role="slider"], [contenteditable="true"]'));
    var n = now();

    if (key === ' ' || key === 'Spacebar') {
      if (onCtrl) return;
      if (scene === 'playing') {
        if (pre.deckState === 'playing') { play('pause'); markPlayed('pause'); }
        else if (pre.deckState === 'paused') { play('resume'); markPlayed('resume'); }
      } else if (scene === 'inspect') play('click');
      return;
    }

    if (key === 't' || key === 'T') { if (!onCtrl) { play('theme'); markPlayed('theme'); } return; }
    if (key === 'm' || key === 'M') { if (!onCtrl) play('mute'); return; }

    if (scene === 'shelf') {
      if (key === 'l' || key === 'L') { play('layout'); markPlayed('layout'); return; }
      if (key === '/' || ((e.ctrlKey || e.metaKey) && (key === 'k' || key === 'K'))) {
        play('searchOpen'); markPlayed('searchOpen'); return;
      }
      if (key === 'ArrowLeft' || key === 'ArrowRight' || key === 'ArrowUp' || key === 'ArrowDown') {
        if (n - lastSeekAt > 70) { lastSeekAt = n; play('scrub'); }
        return;
      }
      if (key === '+' || key === '=') { play('zoomIn'); return; }
      if (key === '-' || key === '_') { play('zoomOut'); return; }
      if (key === '0') { play('settle'); return; }
    }

    if (scene === 'playing') {
      if (!onCtrl && (key === 'n' || key === 'N')) { play('next'); markPlayed('track'); markPlayed('next'); return; }
      if (!onCtrl && (key === 'p' || key === 'P')) {
        if (currentSeconds() > 3.05) { play('seek'); markPlayed('track'); }
        else { play('prev'); markPlayed('track'); markPlayed('prev'); }
        return;
      }
      var seekable = !onCtrl || !!(t && t.closest && t.closest('#progress'));
      if (seekable && (key === 'ArrowRight' || key === 'ArrowLeft' || key === 'Home' || key === 'End')) {
        if (n - lastSeekAt > 55) { lastSeekAt = n; play('seek'); }
        markPlayed('track');
        return;
      }
    }
  }

  function onKeyDownCapture(e) {
    markGesture();
    if (e.repeat) return;
    var pre = lastSnap || snap();
    var key = e.key || '';
    /* only keys the app (or extras) actually reacts to should make a sound */
    var relevant = key === 'Escape' || key === ' ' || key === 'Spacebar' || key === 't' || key === 'T' ||
      key === 'm' || key === 'M' || key === 'l' || key === 'L' || key === 'n' || key === 'N' ||
      key === 'p' || key === 'P' || key === 'ArrowLeft' || key === 'ArrowRight' || key === 'Home' || key === 'End' ||
      key === '/' || key === '+' || key === '-' || key === '0';
    if (!relevant) return;
    window.setTimeout(function () { afterKey(e, pre); }, 0);
  }

  function onWheel(e) {
    markGesture();
    var t = e.target;
    if (!t || !t.closest) return;
    if (t.closest('#infoPanel, #panelTracks, .login-card, .login-layer, .search-results, .search-scroll, .sort-menu, .layout-menu, .search-layer, #linerLayer')) return;
    var pre = lastSnap || snap();
    var n = now();
    if (n - lastZoomAt < 70) return;
    if (pre.scene === 'shelf' && t.closest('#shelfScene, #shelf')) {
      lastZoomAt = n;
      play('zoom');
    } else if (pre.scene === 'inspect' && t.closest('#inspectLayer')) {
      lastZoomAt = n;
      play('zoom');
    }
  }

  var HOVER_SEL = 'button:not(:disabled), a[href], [role="button"], [role="switch"], [role="option"], [role="menuitem"], .slot, .wall-tile, [data-track-index], .insp-lid, #panelDesc[data-reader="true"], #panelDescMore';
  function isHoverable(el) {
    return !!(el && el.closest && el.closest(HOVER_SEL));
  }
  function onPointerOver(e) {
    if (!settings.hover || !userGestured) return;
    var t = e.target;
    if (!t || !t.closest) return;
    var el = t.closest(HOVER_SEL);
    if (!el || isDisabled(el)) { hoverEl = null; return; }
    if (el === hoverEl) return;
    hoverEl = el;
    var n = now();
    if (n - lastHoverAt < 70) return;
    if (drag.active || document.body.classList.contains('is-rotating')) return;
    if (n < autoMuteUntil) return;
    lastHoverAt = n;
    play('hover');
  }
  var hoverEl = null;

  /* ==========================================================================
     POINTER: drags of the CD, progress scrubbing, hover
     ========================================================================== */
  function pointerTargetKind(e) {
    var t = e.target;
    if (!t || !t.closest) return '';
    var pre = lastSnap || snap();
    if (t.closest('.in-tray, .tray-hub, .tray-well, .tray-notch')) return pre.caseOpen ? 'tray' : '';
    if (t.closest('.deckDisc, #deckDisc')) return pre.scene === 'playing' ? 'deckDisc' : '';
    return '';
  }

  function onPointerDownCapture(e) {
    markGesture();
    lastDragEndAt = -1e9;
    var t = e.target;
    if (t && t.closest && t.closest('#progress')) {
      scrub.active = true;
      scrub.lastAt = 0;
      return;
    }
    scrub.active = false;
    if (e.button != null && e.button !== 0) return;
    var kind = pointerTargetKind(e);
    if (!kind) return;
    drag.pre = lastSnap || snap();
    drag.active = true;
    drag.started = false;
    drag.kind = kind;
    drag.over = false;
  }

  var scrub = { active: false, lastAt: 0 };

  function pointIn(sel, x, y, pad) {
    var el = q(sel);
    if (!el) return false;
    var r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    return x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad;
  }

  function overTarget(x, y) {
    if (!drag.active) return false;
    if (drag.kind === 'tray') return pointIn('#deck', x, y, 18);
    if (drag.kind === 'deckDisc') return pointIn('.insp-base', x, y, 20) || pointIn('.insp-lid', x, y, 20);
    return false;
  }

  function onPointerMoveCapture(e) {
    if (scrub.active) {
      var sn = now();
      if (sn - scrub.lastAt > 75) {
        scrub.lastAt = sn;
        play('scrub');
      }
      return;
    }
    if (!drag.active) return;
    var n = now();
    if (!drag.started) {
      drag.started = true;
      drag.sx = e.clientX; drag.sy = e.clientY;
      drag.lastAt = 0; drag.overAt = 0;
      play('dragStart');
      if (drag.kind === 'deckDisc' && drag.pre && drag.pre.deckState === 'playing') markPlayed('pause');
    }
    if (n - drag.lastAt > 85) {
      drag.lastAt = n;
      noise({ dur: 0.014, gain: 0.0028, type: 'bandpass', freq: 2300 + Math.random() * 600, q: 1.5, attack: 0.001 });
    }
    var over = overTarget(e.clientX, e.clientY);
    if (over !== drag.over) {
      drag.over = over;
      if (over && n - drag.overAt > 150) {
        drag.overAt = n;
        play('dragOver');
      }
    }
  }

  function onPointerUpCapture(e) {
    if (scrub.active) {
      scrub.active = false;
      if (e.type === 'pointerup') { play('seek'); markPlayed('track'); }
      return;
    }
    if (!drag.active) return;
    var started = drag.started;
    var kind = drag.kind;
    var x = e.clientX, y = e.clientY;
    drag.active = false;
    drag.started = false;
    drag.kind = '';
    drag.over = false;
    if (!started) return;
    lastDragEndAt = now();
    if (e.type === 'pointercancel') return;
    /* recompute what the pointer is over from the final coordinates */
    var overDeck = pointIn('#deck', x, y, 18);
    var overCase = pointIn('.insp-base', x, y, 20) || pointIn('.insp-lid', x, y, 20);
    if (kind === 'tray') {
      if (overDeck) {
        play('discDropOnDeck');
      } else {
        play('discDropCase');
        markPlayed('discReturn');
      }
    } else if (kind === 'deckDisc') {
      if (overCase) {
        play('discDropCase');
        markPlayed('discLift');
        markPlayed('lidClose');
      } else {
        play('dragDrop');
      }
    }
  }

  function onFullscreenChange() {
    if (!userGestured) return;
    var fs = !!(document.fullscreenElement || document.webkitFullscreenElement);
    playAuto(fs ? 'fullscreenOn' : 'fullscreenOff');
  }

  /* ==========================================================================
     BINDINGS + PUBLIC API
     ========================================================================== */
  function bind() {
    window.addEventListener('pointerdown', onPointerDownCapture, true);
    window.addEventListener('pointermove', onPointerMoveCapture, true);
    window.addEventListener('pointerup', onPointerUpCapture, true);
    window.addEventListener('pointercancel', onPointerUpCapture, true);
    window.addEventListener('click', onClickCapture, true);
    window.addEventListener('keydown', onKeyDownCapture, true);
    window.addEventListener('wheel', onWheel, { passive: true, capture: true });
    window.addEventListener('pointerover', onPointerOver, true);
    document.addEventListener('submit', onSubmit, true);
    document.addEventListener('input', onInput, true);
    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', onFullscreenChange);
    /* audio `ended` — the only reliable natural-end signal for real tracks;
       also catches the ticker advancing with no gesture */
    var audio = q('#audio');
    if (audio) audio.addEventListener('ended', onAudioEnded);
    document.addEventListener('ended', onAudioEnded, true);
    var root = document.documentElement;
    if (root && typeof MutationObserver !== 'undefined') {
      observer = new MutationObserver(function () { scheduleFlush(); });
      observer.observe(root, {
        subtree: true, childList: true, attributes: true,
        attributeFilter: ['class', 'hidden', 'data-scene', 'data-view', 'data-theme', 'data-state', 'aria-hidden']
      });
    }
    lastSnap = snap();
  }

  window.EchosSound = {
    version: VERSION,
    play: play,
    once: once,
    list: function () { return Object.keys(recipes); },
    has: function (name) { return !!recipes[name]; },
    setVolume: setVolume,
    volume: function () { return settings.volume; },
    setHover: function (on) { settings.hover = !!on; return settings.hover; },
    isSuppressed: function () { return now() < autoMuteUntil; },
    endedAt: function () { return endedAt; },
    lastGestureAt: function () { return lastGestureAt; },
    unlock: markGesture,
    stats: function () {
      var ac = ctx || null;
      return {
        version: VERSION,
        context: ac ? ac.state : 'none',
        sampleRate: ac ? ac.sampleRate : 0,
        activeVoices: activeVoices,
        userGestured: userGestured,
        suppressed: now() < autoMuteUntil,
        suppressRemainMs: Math.max(0, Math.round(autoMuteUntil - now())),
        endedAgoMs: endedAt > 0 ? Math.round(now() - endedAt) : null,
        autoAdvancePending: autoAdvancePending,
        hover: settings.hover,
        volume: settings.volume,
        recent: history.slice(-10)
      };
    }
  };

  bind();
})();
