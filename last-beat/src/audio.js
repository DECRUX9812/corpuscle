/* ============================================================================
   LAST BEAT — procedural heartbeat soundtrack + SFX (Web Audio, zero assets)
   ============================================================================ */
class BeatAudio {
  constructor(){
    this.ctx = null;
    this.master = null;
    this.musicGain = null;
    this.sfxGain = null;
    this.comp = null;
    this.noiseBuf = null;
    this.muted = false;
    this.running = false;
    this.paused = false;
    this.bpm = 96;
    this.epoch = 0;
    this.nextBeat = 0;
    this.timer = null;
    this.intensity = 0;
    this.droneNodes = [];
    this.flatNodes = [];
    this.volume = 0.82;
  }

  init(){
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return true;
    }
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      this.ctx = new AC({ latencyHint: 'interactive' });
      this.comp = this.ctx.createDynamicsCompressor();
      this.comp.threshold.value = -16;
      this.comp.knee.value = 22;
      this.comp.ratio.value = 5;
      this.comp.attack.value = 0.004;
      this.comp.release.value = 0.22;
      this.master = this.ctx.createGain();
      this.master.gain.value = this.muted ? 0 : this.volume;
      this.musicGain = this.ctx.createGain();
      this.musicGain.gain.value = 0.9;
      this.sfxGain = this.ctx.createGain();
      this.sfxGain.gain.value = 0.95;
      this.musicGain.connect(this.comp);
      this.sfxGain.connect(this.comp);
      this.comp.connect(this.master);
      this.master.connect(this.ctx.destination);
      // 2s white-noise buffer
      const len = Math.floor(this.ctx.sampleRate * 2);
      this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      return true;
    } catch (e) {
      this.ctx = null;
      return false;
    }
  }

  setMuted(m){
    this.muted = !!m;
    if (this.master && this.ctx) {
      const t = this.ctx.currentTime;
      this.master.gain.cancelScheduledValues(t);
      this.master.gain.setTargetAtTime(this.muted ? 0 : this.volume, t, 0.03);
    }
  }

  setIntensity(v){ this.intensity = Math.max(0, Math.min(1, v)); }

  /* ---------------- music clock ---------------- */
  startMusic(bpm, intensity = 0){
    if (!this.init()) return;
    this.stopMusic();
    this.stopFlatline();
    this.bpm = bpm;
    this.intensity = intensity;
    this.running = true;
    this.paused = false;
    this.epoch = this.ctx.currentTime + 0.03;
    this.nextBeat = 0;
    this.startDrone();
    this.startScheduler();
  }

  stopMusic(){
    this.running = false;
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    this.stopDrone();
  }

  setBpm(bpm){
    if (!this.ctx || !this.running) { this.bpm = bpm; return; }
    if (Math.abs(bpm - this.bpm) < 0.01) return;
    this.bpm = bpm;
    this.epoch = this.ctx.currentTime + 0.03;
    this.nextBeat = 0;
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    this.startScheduler();
  }

  pause(){
    if (!this.ctx) return;
    this.paused = true;
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    if (this.ctx.state === 'running') this.ctx.suspend().catch(() => {});
  }

  resume(){
    if (!this.ctx) return;
    this.paused = false;
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    if (this.running) {
      const beatDur = 60 / this.bpm;
      this.nextBeat = Math.max(0, Math.ceil((this.ctx.currentTime - this.epoch) / beatDur));
      this.startScheduler();
    }
  }

  startScheduler(){
    if (this.timer) clearInterval(this.timer);
    this.schedule();
    this.timer = setInterval(() => this.schedule(), 25);
  }

  schedule(){
    if (!this.running || this.paused || !this.ctx) return;
    const now = this.ctx.currentTime;
    const beatDur = 60 / this.bpm;
    if (this.epoch + this.nextBeat * beatDur < now - 0.5) {
      this.nextBeat = Math.max(0, Math.ceil((now - this.epoch) / beatDur));
    }
    let guard = 0;
    while (this.epoch + this.nextBeat * beatDur < now + 0.12 && guard++ < 16) {
      const t = this.epoch + this.nextBeat * beatDur;
      if (t >= now - 0.025) this.scheduleBeat(this.nextBeat, t, beatDur);
      this.nextBeat++;
    }
  }

  scheduleBeat(index, t, beatDur){
    const inBar = index % 4;
    const chordIdx = Math.floor(index / 4) % 4;
    const roots = [73.416, 58.270, 87.307, 65.406]; // D2 Bb1 F2 C2
    const chords = [
      [146.832, 174.614, 220.000], // Dm
      [116.541, 146.832, 174.614], // Bb
      [87.307, 110.000, 130.813],  // F
      [130.813, 164.814, 196.000]  // C
    ];
    const arps = [293.665, 349.228, 440.000, 523.251, 587.330, 698.456];
    const inten = this.intensity;

    // heartbeat: lub-dub
    this.thump(t, 0.62 + 0.12 * inten);
    this.thump(t + 0.135, 0.34 + 0.08 * inten, 0.9);
    // soft kick on the downbeat
    if (inBar === 0 || inBar === 2) this.kick(t, 0.34 + 0.1 * inten);
    // bass
    this.bass(t, roots[chordIdx], 0.20 + 0.05 * inten, beatDur * 0.82);
    // pad chord every bar
    if (inBar === 0) {
      for (const f of chords[chordIdx]) this.pad(t, f, 0.055 + 0.02 * inten, beatDur * 4.1);
    }
    // offbeat hat + arp
    const off = t + beatDur * 0.5;
    this.hat(off, 0.045 + 0.035 * inten);
    const arpNote = arps[(index * 2 + chordIdx) % arps.length];
    this.pluck(off, arpNote, 0.075 + 0.03 * inten, 0.22, 'triangle');
    if (inten > 0.45) {
      this.pluck(t + beatDur * 0.75, arps[(index * 3 + 2) % arps.length], 0.045, 0.14, 'sine');
    }
    if (inten > 0.75) {
      this.pluck(t + beatDur * 0.25, arps[(index * 5 + 1) % arps.length], 0.04, 0.12, 'sine');
    }
    // soft snare/clap on 2 and 4
    if (inBar === 1 || inBar === 3) this.snare(t, 0.07 + 0.04 * inten);
  }

  /* ---------------- synth voices ---------------- */
  thump(t, gain, pitch = 1){
    if (!this.ctx) return;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(72 * pitch, t);
    o.frequency.exponentialRampToValueAtTime(36 * pitch, t + 0.18);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.24);
    o.connect(g); g.connect(this.musicGain);
    o.start(t); o.stop(t + 0.27);
  }

  kick(t, gain){
    if (!this.ctx) return;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(118, t);
    o.frequency.exponentialRampToValueAtTime(42, t + 0.11);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
    o.connect(g); g.connect(this.musicGain);
    o.start(t); o.stop(t + 0.19);
  }

  bass(t, freq, gain, dur){
    if (!this.ctx) return;
    const o = this.ctx.createOscillator();
    const f = this.ctx.createBiquadFilter();
    const g = this.ctx.createGain();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(freq, t);
    f.type = 'lowpass';
    f.frequency.setValueAtTime(260, t);
    f.frequency.exponentialRampToValueAtTime(120, t + dur);
    f.Q.value = 2.5;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(f); f.connect(g); g.connect(this.musicGain);
    o.start(t); o.stop(t + dur + 0.03);
  }

  pad(t, freq, gain, dur){
    if (!this.ctx) return;
    for (let d = 0; d < 2; d++) {
      const o = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      const f = this.ctx.createBiquadFilter();
      o.type = d === 0 ? 'triangle' : 'sine';
      o.frequency.setValueAtTime(freq * (d === 0 ? 1 : 2.003), t);
      o.detune.value = d === 0 ? -4 : 5;
      f.type = 'lowpass';
      f.frequency.setValueAtTime(900, t);
      f.frequency.linearRampToValueAtTime(520, t + dur);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(gain * (d === 0 ? 1 : 0.45), t + 0.35);
      g.gain.setValueAtTime(gain * (d === 0 ? 1 : 0.45), t + dur * 0.55);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(f); f.connect(g); g.connect(this.musicGain);
      o.start(t); o.stop(t + dur + 0.05);
    }
  }

  pluck(t, freq, gain, dur, type = 'triangle'){
    if (!this.ctx) return;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    const f = this.ctx.createBiquadFilter();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    f.type = 'lowpass';
    f.frequency.setValueAtTime(Math.min(6000, freq * 5), t);
    f.frequency.exponentialRampToValueAtTime(Math.max(300, freq * 1.5), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(f); f.connect(g); g.connect(this.musicGain);
    o.start(t); o.stop(t + dur + 0.03);
  }

  noise(t, gain, dur, type, freq, q = 1, dest = null){
    if (!this.ctx || !this.noiseBuf) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const f = this.ctx.createBiquadFilter();
    f.type = type;
    f.frequency.setValueAtTime(freq, t);
    f.Q.value = q;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f); f.connect(g); g.connect(dest || this.musicGain);
    src.start(t); src.stop(t + dur + 0.03);
  }

  hat(t, gain){ this.noise(t, gain, 0.045, 'highpass', 6500, 0.7); }
  snare(t, gain){ this.noise(t, gain, 0.11, 'bandpass', 1900, 0.9); }

  startDrone(){
    if (!this.ctx) return;
    this.stopDrone();
    const t = this.ctx.currentTime;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.055, t + 1.2);
    const f = this.ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.setValueAtTime(160, t);
    f.Q.value = 1.5;
    const oscs = [];
    for (const [freq, type, det] of [[36.708, 'sawtooth', -5], [73.416, 'triangle', 4], [110.0, 'sine', 0]]) {
      const o = this.ctx.createOscillator();
      o.type = type;
      o.frequency.value = freq;
      o.detune.value = det;
      o.connect(f);
      o.start(t);
      oscs.push(o);
    }
    f.connect(g); g.connect(this.musicGain);
    this.droneNodes = { g, f, oscs };
  }

  stopDrone(){
    if (!this.droneNodes || !this.ctx) { this.droneNodes = []; return; }
    const { g, oscs } = this.droneNodes;
    const t = this.ctx.currentTime;
    try {
      g.gain.cancelScheduledValues(t);
      g.gain.setTargetAtTime(0.0001, t, 0.08);
      for (const o of oscs) o.stop(t + 0.4);
    } catch (e) {}
    this.droneNodes = [];
  }

  /* ---------------- SFX ---------------- */
  sfxUI(){
    if (!this.init()) return;
    const t = this.ctx.currentTime;
    this.pluckSfx(t, 660, 0.07, 0.08, 'sine');
    this.pluckSfx(t + 0.045, 990, 0.05, 0.1, 'sine');
  }

  pluckSfx(t, freq, gain, dur, type = 'triangle', dest = null){
    if (!this.ctx) return;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(dest || this.sfxGain);
    o.start(t); o.stop(t + dur + 0.03);
  }

  sfxCollect(pitch = 1){
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.pluckSfx(t, 880 * pitch, 0.075, 0.12, 'sine');
    this.pluckSfx(t + 0.035, 1320 * pitch, 0.055, 0.16, 'sine');
  }

  sfxPerfect(){
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    for (const [f, d] of [[587.33, 0], [880, 0.015], [1174.66, 0.03], [1760, 0.045]]) {
      this.pluckSfx(t + d, f, 0.085, 0.34, 'triangle');
    }
    this.noise(t, 0.11, 0.28, 'highpass', 1800, 0.8, this.sfxGain);
    this.thumpSfx(t, 0.28);
  }

  sfxGood(){
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.pluckSfx(t, 659.25, 0.075, 0.22, 'triangle');
    this.pluckSfx(t + 0.02, 987.77, 0.05, 0.24, 'sine');
  }

  sfxOff(){
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.noise(t, 0.07, 0.16, 'bandpass', 700, 1.2, this.sfxGain);
  }

  sfxHurt(){
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.noise(t, 0.28, 0.26, 'lowpass', 900, 0.8, this.sfxGain);
    this.thumpSfx(t, 0.42, 0.8);
    this.pluckSfx(t, 180, 0.16, 0.22, 'sawtooth');
  }

  sfxGate(){
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    [587.33, 739.99, 880, 1174.66].forEach((f, i) => this.pluckSfx(t + i * 0.045, f, 0.07, 0.3, 'triangle'));
  }

  sfxShatter(){
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.noise(t, 0.16, 0.18, 'highpass', 2400, 0.8, this.sfxGain);
    this.thumpSfx(t, 0.2, 1.1);
  }

  thumpSfx(t, gain, pitch = 1){
    if (!this.ctx) return;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(82 * pitch, t);
    o.frequency.exponentialRampToValueAtTime(38 * pitch, t + 0.2);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
    o.connect(g); g.connect(this.sfxGain);
    o.start(t); o.stop(t + 0.31);
  }

  sfxFinaleHit(){
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.thumpSfx(t, 0.5, 0.85);
    [293.66, 440, 587.33, 880, 1174.66].forEach((f, i) => this.pluckSfx(t + i * 0.018, f, 0.085, 0.55, 'triangle'));
    this.noise(t, 0.14, 0.35, 'highpass', 1400, 0.7, this.sfxGain);
  }

  sfxFinaleMiss(){
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.pluckSfx(t, 110, 0.16, 0.3, 'sawtooth');
    this.pluckSfx(t + 0.02, 116.5, 0.12, 0.3, 'sawtooth');
    this.noise(t, 0.12, 0.2, 'lowpass', 500, 0.8, this.sfxGain);
  }

  sfxDeath(){
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.thumpSfx(t, 0.55, 0.7);
    this.noise(t, 0.22, 0.7, 'lowpass', 420, 0.7, this.sfxGain);
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(220, t);
    o.frequency.exponentialRampToValueAtTime(55, t + 1.1);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.16, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 1.3);
    o.connect(g); g.connect(this.sfxGain);
    o.start(t); o.stop(t + 1.35);
    this.startFlatline();
  }

  startFlatline(){
    if (!this.ctx) return;
    this.stopFlatline();
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(880, t);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.045, t + 0.15);
    o.connect(g); g.connect(this.sfxGain);
    o.start(t);
    this.flatNodes = { o, g };
  }

  stopFlatline(){
    if (!this.flatNodes || !this.ctx) { this.flatNodes = []; return; }
    const { o, g } = this.flatNodes;
    const t = this.ctx.currentTime;
    try {
      g.gain.cancelScheduledValues(t);
      g.gain.setTargetAtTime(0.0001, t, 0.05);
      o.stop(t + 0.25);
    } catch (e) {}
    this.flatNodes = [];
  }

  sfxWin(){
    if (!this.ctx) return;
    this.stopFlatline();
    const t = this.ctx.currentTime;
    // D major swell
    [146.83, 185.0, 220.0, 293.66, 369.99, 440.0, 587.33].forEach((f, i) => {
      const o = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      const fl = this.ctx.createBiquadFilter();
      o.type = i < 3 ? 'triangle' : 'sine';
      o.frequency.setValueAtTime(f, t + i * 0.04);
      fl.type = 'lowpass';
      fl.frequency.setValueAtTime(1800, t);
      fl.frequency.linearRampToValueAtTime(600, t + 3.2);
      g.gain.setValueAtTime(0.0001, t + i * 0.04);
      g.gain.linearRampToValueAtTime(0.085, t + i * 0.04 + 0.18);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 3.6);
      o.connect(fl); fl.connect(g); g.connect(this.sfxGain);
      o.start(t + i * 0.04); o.stop(t + 3.7);
    });
    [587.33, 739.99, 880, 1174.66, 1479.98, 1760].forEach((f, i) => {
      this.pluckSfx(t + 0.35 + i * 0.09, f, 0.06, 0.7, 'triangle');
    });
    this.noise(t, 0.12, 1.2, 'highpass', 1200, 0.7, this.sfxGain);
  }

  riser(duration = 1.6){
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.setValueAtTime(240, t);
    f.frequency.exponentialRampToValueAtTime(3600, t + duration);
    f.Q.value = 1.1;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.12, t + duration * 0.75);
    g.gain.exponentialRampToValueAtTime(0.0001, t + duration);
    src.connect(f); f.connect(g); g.connect(this.sfxGain);
    src.start(t); src.stop(t + duration + 0.05);
  }
}
