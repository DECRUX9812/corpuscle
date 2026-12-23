/* ============================================================================
   LAST BEAT — game logic, WebGL2 renderer, UI, share cards
   ============================================================================ */
(() => {
'use strict';

const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const lerp = (a, b, t) => a + (b - a) * t;
const rand = (a = 1, b = 0) => b + Math.random() * (a - b);
const TAU = Math.PI * 2;
const VIEW_H = 100;
const PLAYER_R = 2.45;
const FINALE_TOTAL = 10;
const FINALE_START_BEAT = 2;
const STORAGE_KEY = 'lastbeat.v1';

const ACTS = [
  { name:'THE ARTERY', sub:'Oxygen is falling. Follow the pulse.', start:0, end:6000, speed:220, bpm:96, baseH:34, narrowDepth:5, narrowFreq:0.0055, narrowPhase:0.0, drain:1.55, orbGap:78, hazGap:150, gateGap:520, intensity:0.15 },
  { name:'THE CAPILLARY', sub:'The walls are closing. They think you are a stranger.', start:6000, end:13500, speed:250, bpm:112, baseH:29, narrowDepth:8, narrowFreq:0.0075, narrowPhase:1.3, drain:1.8, orbGap:72, hazGap:125, gateGap:480, intensity:0.55 },
  { name:'THE HEART', sub:'The pacemaker is failing. Reach the SA node.', start:13500, end:22500, speed:285, bpm:128, baseH:26, narrowDepth:10, narrowFreq:0.0095, narrowPhase:2.4, drain:2.05, orbGap:66, hazGap:105, gateGap:440, intensity:0.9 }
];
const ENDLESS_VESSEL = { baseH:31, narrowDepth:8, narrowFreq:0.0075, narrowPhase:0.8 };

const STORY_EVENTS = [
  { act:0, frac:0.02, speaker:'SA NODE', text:'...can any cell hear me? The pacemaker is going dark.', dur:4.8 },
  { act:0, frac:0.30, speaker:'RBC-7', text:'I\'m still here. I\'m still carrying oxygen.', dur:4.2 },
  { act:0, frac:0.64, speaker:'SA NODE', text:'Good. Follow the pulse. Don\'t let the clots take you.', dur:4.4 },
  { act:1, frac:0.04, speaker:'SA NODE', text:'The capillaries are collapsing. The immune cells don\'t know you\'re on our side.', dur:5.2 },
  { act:1, frac:0.46, speaker:'RBC-7', text:'They\'re tearing the vessel apart... I can see the heart.', dur:4.4 },
  { act:1, frac:0.80, speaker:'SA NODE', text:'Don\'t stop. If the beat stops, everything stops.', dur:4.2 },
  { act:2, frac:0.04, speaker:'SA NODE', text:'The SA node is failing. I can\'t hold it much longer.', dur:4.4 },
  { act:2, frac:0.42, speaker:'RBC-7', text:'Then I\'ll be the beat.', dur:3.8 },
  { act:2, frac:0.76, speaker:'SA NODE', text:'Almost there. Bring me everything you have left.', dur:4.2 }
];

function actVessel(a){
  const act = ACTS[a];
  return { baseH: act.baseH, narrowDepth: act.narrowDepth, narrowFreq: act.narrowFreq, narrowPhase: act.narrowPhase };
}
function vesselY(x){
  return 50 + 10 * Math.sin(x * 0.0038 + 0.4) + 4 * Math.sin(x * 0.0091 + 1.7);
}
function vesselH(x, beatPulse = 0){
  const v = G.vessel;
  let h = v.baseH * (1 + 0.08 * Math.sin(x * 0.0045 + 0.6) + 0.04 * Math.sin(x * 0.011 + 2.0));
  const n = Math.max(0, Math.sin(x * v.narrowFreq + v.narrowPhase));
  h -= v.narrowDepth * Math.pow(n, 6);
  h *= 1 - 0.05 * beatPulse;
  return Math.max(h, 8);
}
function mulberry32(a){
  return function(){
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

/* ---------------- DOM ---------------- */
const el = {};
[
  'gl','fx','hud','actLabel','o2Fill','o2Val','scoreVal','multVal','comboVal','muteBtn','pauseBtn',
  'beatHud','beatHint','finaleHud','finalePips','finaleHint','subtitle','subSpeaker','subText','toast',
  'title','btnStory','btnEndless','btnHow','bestLine','howto','btnHowClose','actcard','actKicker','actTitle','actSub',
  'pause','btnResume','btnRestart','btnQuit','dead','deadCause','deadRank','deadRankName','deadRankLine','deadNewBest',
  'deadScore','deadTime','deadCombo','deadDist','btnRetry','btnShareDead','btnCopyDead','btnMenuDead',
  'win','winCause','winRank','winRankName','winRankLine','winNewBest','winScore','winTime','winCombo','winO2',
  'btnAgain','btnEndlessFromWin','btnShareWin','btnCopyWin','btnMenuWin','mobileSurge','shareCard'
].forEach(id => { el[id] = $(id); });
const beatDots = Array.from(document.querySelectorAll('#beatHud .beat-dots i'));
const actRule = document.querySelector('.act-rule');
const fx = el.fx.getContext('2d');

/* ---------------- WebGL ---------------- */
const gl = el.gl.getContext('webgl2', {
  antialias: false, alpha: false, depth: false, stencil: false,
  preserveDrawingBuffer: true, powerPreference: 'high-performance'
});
if (!gl) {
  document.body.innerHTML = '<div style="position:fixed;inset:0;display:flex;align-items:center;justify-content:center;padding:32px;text-align:center;font-family:Georgia,serif;color:#ffe3e8;background:#070203"><div><h1 style="font-size:48px;margin-bottom:12px">LAST BEAT</h1><p style="font-family:monospace;font-size:13px;line-height:1.7;color:#c99aa6">This game needs WebGL2. Open it in a current Chrome, Edge, Firefox, or Safari browser with hardware acceleration enabled.</p></div></div>';
  return;
}

function compileShader(type, src){
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    console.error('SHADER ERROR:', gl.getShaderInfoLog(sh));
    throw new Error('Shader compile failed');
  }
  return sh;
}
function makeProgram(vsSrc, fsSrc){
  const p = gl.createProgram();
  gl.attachShader(p, compileShader(gl.VERTEX_SHADER, vsSrc));
  gl.attachShader(p, compileShader(gl.FRAGMENT_SHADER, fsSrc));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    console.error('PROGRAM ERROR:', gl.getProgramInfoLog(p));
    throw new Error('Program link failed');
  }
  return p;
}
const progScene = makeProgram(VS_FULL, FS_SCENE);
const progParticles = makeProgram(VS_PARTICLES, FS_PARTICLES);
const progBright = makeProgram(VS_FULL, FS_BRIGHT);
const progBlur = makeProgram(VS_FULL, FS_BLUR);
const progComposite = makeProgram(VS_FULL, FS_COMPOSITE);

const U = {
  scene: {
    res: gl.getUniformLocation(progScene, 'uRes'),
    time: gl.getUniformLocation(progScene, 'uTime'),
    cam: gl.getUniformLocation(progScene, 'uCam'),
    viewH: gl.getUniformLocation(progScene, 'uViewH'),
    aspect: gl.getUniformLocation(progScene, 'uAspect'),
    beat: gl.getUniformLocation(progScene, 'uBeat'),
    beatPhase: gl.getUniformLocation(progScene, 'uBeatPhase'),
    act: gl.getUniformLocation(progScene, 'uAct'),
    mode: gl.getUniformLocation(progScene, 'uMode'),
    player: gl.getUniformLocation(progScene, 'uPlayer'),
    trail: gl.getUniformLocation(progScene, 'uTrail[0]'),
    orbs: gl.getUniformLocation(progScene, 'uOrbs[0]'),
    orbCount: gl.getUniformLocation(progScene, 'uOrbCount'),
    hazards: gl.getUniformLocation(progScene, 'uHazards[0]'),
    hazCount: gl.getUniformLocation(progScene, 'uHazCount'),
    gates: gl.getUniformLocation(progScene, 'uGates[0]'),
    gateCount: gl.getUniformLocation(progScene, 'uGateCount'),
    rings: gl.getUniformLocation(progScene, 'uRings[0]'),
    ringCount: gl.getUniformLocation(progScene, 'uRingCount'),
    heart: gl.getUniformLocation(progScene, 'uHeart'),
    finale: gl.getUniformLocation(progScene, 'uFinale'),
    vessel: gl.getUniformLocation(progScene, 'uVessel'),
    shake: gl.getUniformLocation(progScene, 'uShake'),
    hurt: gl.getUniformLocation(progScene, 'uHurt'),
    flash: gl.getUniformLocation(progScene, 'uFlash'),
    dead: gl.getUniformLocation(progScene, 'uDead'),
    win: gl.getUniformLocation(progScene, 'uWin')
  },
  particles: {
    cam: gl.getUniformLocation(progParticles, 'uCam'),
    viewH: gl.getUniformLocation(progParticles, 'uViewH'),
    aspect: gl.getUniformLocation(progParticles, 'uAspect'),
    res: gl.getUniformLocation(progParticles, 'uRes'),
    shake: gl.getUniformLocation(progParticles, 'uShake')
  },
  bright: { tex: gl.getUniformLocation(progBright, 'uTex') },
  blur: { tex: gl.getUniformLocation(progBlur, 'uTex'), dir: gl.getUniformLocation(progBlur, 'uDir') },
  composite: {
    scene: gl.getUniformLocation(progComposite, 'uScene'),
    bloom: gl.getUniformLocation(progComposite, 'uBloom'),
    res: gl.getUniformLocation(progComposite, 'uRes'),
    time: gl.getUniformLocation(progComposite, 'uTime'),
    beat: gl.getUniformLocation(progComposite, 'uBeat'),
    hurt: gl.getUniformLocation(progComposite, 'uHurt'),
    flash: gl.getUniformLocation(progComposite, 'uFlash'),
    dead: gl.getUniformLocation(progComposite, 'uDead'),
    win: gl.getUniformLocation(progComposite, 'uWin'),
    bloomStrength: gl.getUniformLocation(progComposite, 'uBloomStrength'),
    vignette: gl.getUniformLocation(progComposite, 'uVignette')
  }
};

const vaoEmpty = gl.createVertexArray();
const vaoParticles = gl.createVertexArray();
const vboParticles = gl.createBuffer();
const MAX_PARTICLES = 1400;
const particleData = new Float32Array(MAX_PARTICLES * 7);
gl.bindVertexArray(vaoParticles);
gl.bindBuffer(gl.ARRAY_BUFFER, vboParticles);
gl.bufferData(gl.ARRAY_BUFFER, particleData.byteLength, gl.DYNAMIC_DRAW);
gl.enableVertexAttribArray(0);
gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 28, 0);
gl.enableVertexAttribArray(1);
gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 28, 8);
gl.enableVertexAttribArray(2);
gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 28, 12);
gl.bindVertexArray(null);

let sceneTarget = null, bloomA = null, bloomB = null;
function makeTarget(w, h){
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return { tex, fbo, w, h };
}
function destroyTarget(t){
  if (!t) return;
  gl.deleteFramebuffer(t.fbo);
  gl.deleteTexture(t.tex);
}
function resize(){
  const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
  const cssW = Math.max(240, window.innerWidth);
  const cssH = Math.max(240, window.innerHeight);
  const cw = Math.max(240, Math.round(cssW * dpr));
  const ch = Math.max(240, Math.round(cssH * dpr));
  G.dpr = dpr;
  G.cssW = cssW;
  G.cssH = cssH;
  G.aspect = cw / ch;
  G.viewW = VIEW_H * G.aspect;
  el.gl.width = cw; el.gl.height = ch;
  el.fx.width = cw; el.fx.height = ch;
  const maxPixels = 2.2e6;
  const scale = Math.min(1, Math.sqrt(maxPixels / (cw * ch))) * (G.isMobile ? 0.72 : 0.9);
  const sw = Math.max(320, Math.round(cw * scale));
  const sh = Math.max(180, Math.round(ch * scale));
  const bw = Math.max(160, Math.round(sw / 4));
  const bh = Math.max(90, Math.round(sh / 4));
  G.sceneW = sw; G.sceneH = sh; G.bloomW = bw; G.bloomH = bh;
  destroyTarget(sceneTarget); destroyTarget(bloomA); destroyTarget(bloomB);
  sceneTarget = makeTarget(sw, sh);
  bloomA = makeTarget(bw, bh);
  bloomB = makeTarget(bw, bh);
  if (G.player) {
    const minOff = -0.34 * G.viewW, maxOff = -0.06 * G.viewW;
    G.player.pxOff = clamp(G.player.pxOff, minOff, maxOff);
    if (G.state === 'title' || G.state === 'howto') {
      G.player.pxOff = -0.16 * G.viewW;
      G.player.y = 50;
    } else {
      const px = G.camX + G.player.pxOff;
      const cy = vesselY(px), hh = vesselH(px, G.beatPulse);
      G.player.y = clamp(G.player.y, cy - hh + G.player.r + 1.5, cy + hh - G.player.r - 1.5);
    }
  }
}

/* ---------------- Game state ---------------- */
const G = {
  state: 'title',
  prevState: null,
  mode: 'story',
  time: 0,
  runTime: 0,
  beatTime: 0,
  beatPos: 0,
  beatPhase: 0,
  beatPulse: 0,
  bpm: 72,
  act: 0,
  vessel: actVessel(0),
  camX: 0,
  viewW: 100,
  aspect: 1,
  dpr: 1,
  cssW: 1280,
  cssH: 720,
  sceneW: 1280,
  sceneH: 720,
  bloomW: 320,
  bloomH: 180,
  speed: 0,
  drain: 0,
  isMobile: false,
  touch: false,
  reducedMotion: false,
  player: {
    x: 0, y: 50, pxOff: -20, vx: 0, vy: 0, r: PLAYER_R,
    surge: 0, surgeCooldown: 0, iframe: 0, surgeVis: 0, surgeQuality: 'off',
    oxygen: 100, combo: 0, bestCombo: 0, score: 0, mult: 1,
    wallScrape: false, trail: []
  },
  orbs: [],
  hazards: [],
  gates: [],
  rings: [],
  particles: [],
  floaters: [],
  heart: { x: 0, y: 50, r: 9.5, glow: 0 },
  finale: {
    active: false, startBeat: FINALE_START_BEAT, total: FINALE_TOTAL,
    hit: new Array(FINALE_TOTAL).fill(false),
    missed: new Array(FINALE_TOTAL).fill(false),
    hits: 0, misses: 0, hitFlash: 0, done: false, pips: []
  },
  storyEvents: [],
  subtitle: null,
  actCard: { timer: 0, pending: 0, lock: 0 },
  genX: 0,
  nextGateX: 900,
  endlessOrbCounter: 0,
  rng: mulberry32(1),
  trailTimer: 0,
  ambientAcc: 0,
  prevPlayerX: null,
  shake: 0, shakeX: 0, shakeY: 0,
  hurt: 0, flash: 0, deadFx: 0, winFx: 0,
  hitStop: 0,
  overlayDelay: 0,
  pendingOverlay: null,
  deathCause: '',
  result: null,
  best: { story: 0, endless: 0, combo: 0, runs: 0, muted: false },
  muted: false,
  titleAudioStarted: false,
  lastDotKey: '',
  lastScoreShown: -1,
  lastComboShown: -1,
  lastMultShown: -1,
  lastO2Shown: -1,
  lastActLabel: '',
  fps: 60,
  frameCount: 0,
  lastTime: 0,
  toastTimer: null,
  input: {
    keys: {},
    mode: 'pointer',
    pointer: { active: false, u: 0.5, v: 0.5, touch: false },
    touchMoveId: null
  }
};

const audio = new BeatAudio();

/* ---------------- Persistence ---------------- */
function loadBest(){
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const d = JSON.parse(raw);
      G.best.story = Number(d.story) || 0;
      G.best.endless = Number(d.endless) || 0;
      G.best.combo = Number(d.combo) || 0;
      G.best.runs = Number(d.runs) || 0;
      G.best.muted = !!d.muted;
    }
  } catch (e) {}
  G.muted = G.best.muted;
  audio.setMuted(G.muted);
  updateMuteButton();
}
function saveBest(){
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      story: G.best.story, endless: G.best.endless, combo: G.best.combo, runs: G.best.runs, muted: G.muted
    }));
  } catch (e) {}
}
function updateMuteButton(){
  el.muteBtn.textContent = G.muted ? '✕' : '♪';
  el.muteBtn.classList.toggle('off', G.muted);
  el.muteBtn.setAttribute('aria-label', G.muted ? 'Unmute sound' : 'Mute sound');
}
function toggleMute(){
  G.muted = !G.muted;
  audio.setMuted(G.muted);
  updateMuteButton();
  saveBest();
  showToast(G.muted ? 'SOUND OFF' : 'SOUND ON', 1100);
}
function updateBestLine(){
  if (G.best.story <= 0 && G.best.endless <= 0) {
    el.bestLine.textContent = 'NO RUNS YET — BE THE FIRST BEAT';
  } else {
    el.bestLine.textContent = 'BEST STORY — ' + G.best.story.toLocaleString('en-US') + '  ·  BEST ENDLESS — ' + G.best.endless.toLocaleString('en-US');
  }
}

/* ---------------- UI helpers ---------------- */
function showOverlay(id){
  ['title','howto','actcard','pause','dead','win'].forEach(k => {
    el[k].classList.toggle('show', k === id);
  });
}
function hideOverlays(){ showOverlay(''); }
function showToast(msg, ms = 1800){
  el.toast.textContent = msg;
  el.toast.classList.remove('hidden');
  el.toast.classList.add('show');
  if (G.toastTimer) clearTimeout(G.toastTimer);
  G.toastTimer = setTimeout(() => {
    el.toast.classList.remove('show');
    setTimeout(() => el.toast.classList.add('hidden'), 260);
  }, ms);
}
function setHudVisible(v){
  el.hud.classList.toggle('hidden', !v);
}
function setBeatHudVisible(v){
  el.beatHud.classList.toggle('hidden', !v);
}
function setFinaleHudVisible(v){
  el.finaleHud.classList.toggle('hidden', !v);
}
function setMobileSurgeVisible(v){
  el.mobileSurge.classList.toggle('show', !!v && G.touch);
}
function hideSubtitle(){
  G.subtitle = null;
  el.subtitle.classList.add('hidden');
  el.subText.textContent = '';
}
function showSubtitle(speaker, text, dur = 4.2){
  G.subtitle = { speaker, text, t: 0, dur, chars: 0 };
  el.subSpeaker.textContent = speaker;
  el.subText.textContent = '';
  el.subtitle.classList.remove('hidden');
}
function updateSubtitle(dt){
  if (!G.subtitle) return;
  const s = G.subtitle;
  s.t += dt;
  const n = Math.min(s.text.length, Math.floor(s.t * 44));
  if (n !== s.chars) {
    s.chars = n;
    el.subText.textContent = s.text.slice(0, n);
  }
  if (s.t >= s.dur) hideSubtitle();
}
function setActLabel(text){
  if (G.lastActLabel === text) return;
  G.lastActLabel = text;
  el.actLabel.textContent = text;
}

/* ---------------- Level generation ---------------- */
function addOrb(x, yOff, big = false){
  const cy = vesselY(x), hh = vesselH(x, 0);
  const lim = Math.max(4, hh - 7);
  const y = cy + clamp(yOff, -lim, lim);
  G.orbs.push({
    x, y, r: big ? 2.15 : 1.55 + G.rng() * 0.3,
    phase: G.rng() * TAU, value: big ? 10 : 6, taken: false
  });
}
function addOrbPattern(x, gap, bigEvery, counter){
  const kind = Math.floor(G.rng() * 4);
  let n = 4, spacing = 13;
  if (kind === 0) { n = 5; spacing = 12; }
  else if (kind === 1) { n = 4; spacing = 14; }
  else if (kind === 2) { n = 4; spacing = 11; }
  else { n = 3; spacing = 10; }
  const cy = vesselY(x), hh = vesselH(x, 0);
  const amp = Math.max(4, hh * 0.48);
  const base = (G.rng() * 2 - 1) * Math.max(2, hh * 0.25);
  const ph = G.rng() * TAU;
  for (let i = 0; i < n; i++) {
    const ox = x + i * spacing;
    let yOff;
    if (kind === 0) yOff = base + Math.sin(ph + i * 1.1) * amp * 0.7;
    else if (kind === 1) yOff = base + Math.sin((i / (n - 1)) * Math.PI) * amp * 0.8 - amp * 0.2;
    else if (kind === 2) yOff = base;
    else yOff = base + (i - 1) * 4.5;
    addOrb(ox, yOff, (counter + i) % bigEvery === 0);
  }
  return x + (n - 1) * spacing + gap * (0.75 + G.rng() * 0.5);
}
function findFreeY(x, r, cy, hh){
  let bestY = cy, bestScore = -1e9;
  for (let attempt = 0; attempt < 10; attempt++) {
    const lim = Math.max(2, hh - r - 4);
    const y = cy + (G.rng() * 2 - 1) * lim;
    let score = 0;
    for (const o of G.orbs) {
      if (o.taken) continue;
      if (Math.abs(o.x - x) < 18) {
        const d = Math.hypot(o.x - x, o.y - y);
        if (d < r + 5) score -= 10;
        else score += Math.min(4, d * 0.1);
      }
    }
    for (const h of G.hazards) {
      if (h.dead) continue;
      if (Math.abs(h.x - x) < 22) {
        const d = Math.hypot(h.x - x, h.y - y);
        if (d < r + h.r + 6) score -= 12;
      }
    }
    if (score > bestScore) { bestScore = score; bestY = y; }
    if (score >= 0) break;
  }
  return bestY;
}
function addHazard(x, type, r, cy, hh){
  const y = findFreeY(x, r, cy, hh);
  const h = {
    type, x, y, baseY: y, r, amp: 0, w: 0,
    phase: G.rng() * TAU, dead: false, seed: G.rng() * 10
  };
  if (type === 2) {
    h.amp = 4 + G.rng() * 5;
    h.w = 0.7 + G.rng() * 0.8;
    const lim = Math.max(0, hh - r - h.amp - 3);
    h.baseY = clamp(y, cy - lim, cy + lim);
    h.y = h.baseY;
  }
  G.hazards.push(h);
}
function addGate(x, cy, hh){
  let y = cy + (G.rng() * 2 - 1) * Math.max(2, hh * 0.32);
  for (const h of G.hazards) {
    if (h.dead) continue;
    if (Math.abs(h.x - x) < 22 && Math.abs(h.y - y) < h.r + 9) {
      y = cy - Math.sign(h.y - cy || 1) * Math.max(2, hh * 0.32);
      break;
    }
  }
  G.gates.push({ x, y, r: 7.5, hit: false, passed: false, phase: G.rng() * TAU });
}
function generateStoryLevel(){
  G.orbs = []; G.hazards = []; G.gates = [];
  G.rng = mulberry32(0x1A57BEA7);
  let orbCounter = 0;
  for (let a = 0; a < ACTS.length; a++) {
    const act = ACTS[a];
    G.vessel = actVessel(a);
    let x = act.start + 320;
    while (x < act.end - 240) {
      x = addOrbPattern(x, act.orbGap, 7, orbCounter);
      orbCounter += 5;
    }
    x = act.start + 560;
    while (x < act.end - 220) {
      const cy = vesselY(x), hh = vesselH(x, 0);
      const roll = G.rng();
      let type, r;
      if (a === 0) {
        if (roll < 0.62) { type = 0; r = 4.2 + G.rng() * 1.6; }
        else { type = 1; r = 3.2 + G.rng() * 1.1; }
      } else {
        if (roll < 0.38) { type = 0; r = 4.2 + G.rng() * 1.7; }
        else if (roll < 0.68) { type = 1; r = 3.2 + G.rng() * 1.2; }
        else { type = 2; r = 5.2 + G.rng() * 1.3; }
      }
      addHazard(x, type, r, cy, hh);
      x += act.hazGap * (0.72 + G.rng() * 0.56);
    }
    x = act.start + 760;
    while (x < act.end - 320) {
      const cy = vesselY(x), hh = vesselH(x, 0);
      addGate(x, cy, hh);
      x += act.gateGap * (0.85 + G.rng() * 0.3);
    }
  }
  G.vessel = actVessel(0);
}
function generateEndlessChunk(){
  const startX = G.genX;
  const endX = startX + 720;
  const diff = Math.min(1, G.runTime / 90);
  const orbGap = 82 - 18 * diff;
  const hazGap = 160 - 55 * diff;
  const gateGap = 560 - 80 * diff;
  let x = startX;
  while (x < endX - 80) {
    x = addOrbPattern(x, orbGap, 7, G.endlessOrbCounter);
    G.endlessOrbCounter += 5;
  }
  x = startX + 180;
  while (x < endX - 80) {
    const cy = vesselY(x), hh = vesselH(x, 0);
    const roll = G.rng();
    let type, r;
    if (roll < 0.36) { type = 0; r = 4.2 + G.rng() * 1.7; }
    else if (roll < 0.66) { type = 1; r = 3.2 + G.rng() * 1.2; }
    else { type = 2; r = 5.2 + G.rng() * 1.3; }
    addHazard(x, type, r, cy, hh);
    x += hazGap * (0.72 + G.rng() * 0.56);
  }
  while (G.nextGateX < endX - 100) {
    const gx = G.nextGateX;
    const cy = vesselY(gx), hh = vesselH(gx, 0);
    addGate(gx, cy, hh);
    G.nextGateX += gateGap * (0.85 + G.rng() * 0.3);
  }
  G.genX = endX;
}
function cleanupEntities(){
  const cutoff = G.camX - G.viewW * 0.85;
  G.orbs = G.orbs.filter(o => !o.taken && o.x > cutoff);
  G.hazards = G.hazards.filter(h => !h.dead && h.x > cutoff);
  G.gates = G.gates.filter(g => !g.passed && !g.hit && g.x > cutoff);
}

/* ---------------- Attract / reset ---------------- */
function resetCommon(){
  const p = G.player;
  p.oxygen = 100; p.combo = 0; p.bestCombo = 0; p.score = 0; p.mult = 1;
  p.surge = 0; p.surgeCooldown = 0; p.iframe = 0; p.surgeVis = 0; p.surgeQuality = 'off';
  p.vx = 0; p.vy = 0; p.wallScrape = false; p.trail = [];
  G.orbs = []; G.hazards = []; G.gates = []; G.rings = []; G.particles = []; G.floaters = [];
  G.heart = { x: 0, y: 50, r: 9.5, glow: 0 };
  G.finale = {
    active: false, startBeat: FINALE_START_BEAT, total: FINALE_TOTAL,
    hit: new Array(FINALE_TOTAL).fill(false),
    missed: new Array(FINALE_TOTAL).fill(false),
    hits: 0, misses: 0, hitFlash: 0, done: false, pips: []
  };
  G.storyEvents = [];
  G.subtitle = null;
  G.actCard = { timer: 0, pending: 0, lock: 0 };
  G.genX = 0; G.nextGateX = 900; G.endlessOrbCounter = 0;
  G.trailTimer = 0; G.ambientAcc = 0; G.prevPlayerX = null;
  G.shake = 0; G.shakeX = 0; G.shakeY = 0;
  G.hurt = 0; G.flash = 0; G.deadFx = 0; G.winFx = 0;
  G.hitStop = 0; G.overlayDelay = 0; G.pendingOverlay = null;
  G.deathCause = ''; G.result = null;
  G.runTime = 0; G.beatTime = 0; G.beatPos = 0; G.beatPhase = 0; G.beatPulse = 0;
  G.lastDotKey = ''; G.lastScoreShown = -1; G.lastComboShown = -1; G.lastMultShown = -1; G.lastO2Shown = -1;
  el.subtitle.classList.add('hidden');
  el.subText.textContent = '';
  el.finaleHud.classList.add('hidden');
  el.beatHud.classList.add('hidden');
  el.mobileSurge.classList.remove('show');
  el.finalePips.innerHTML = '';
}
function setupAttract(){
  resetCommon();
  G.state = 'title';
  G.mode = 'story';
  G.act = 0;
  G.vessel = actVessel(0);
  G.camX = 0;
  G.speed = 0;
  G.drain = 0;
  G.bpm = 72;
  G.player.pxOff = -0.16 * G.viewW;
  G.player.y = 50;
  G.player.x = G.camX + G.player.pxOff;
  G.player.oxygen = 100;
  G.player.iframe = 0;
  G.rng = mulberry32(0xA77AC7);
  // decorative scene
  for (let i = 0; i < 10; i++) {
    const x = 18 + i * 16 + (i % 3) * 4;
    addOrb(x, Math.sin(i * 1.2) * 12, i === 4 || i === 8);
  }
  addHazard(46, 0, 5.2, vesselY(46), vesselH(46, 0));
  addHazard(92, 1, 3.8, vesselY(92), vesselH(92, 0));
  addHazard(132, 2, 5.8, vesselY(132), vesselH(132, 0));
  addGate(72, vesselY(72), vesselH(72, 0));
  addGate(150, vesselY(150), vesselH(150, 0));
  G.vessel = actVessel(0);
  G.heart.glow = 0;
  G.titleAudioStarted = false;
  setHudVisible(false);
  setBeatHudVisible(false);
  setFinaleHudVisible(false);
  setMobileSurgeVisible(false);
  hideSubtitle();
  updateBestLine();
  showOverlay('title');
}
function ensureTitleAudio(){
  if (G.state !== 'title' || G.titleAudioStarted) return;
  if (audio.init()) {
    G.titleAudioStarted = true;
    audio.startMusic(72, 0);
  }
}

/* ---------------- Start story / endless ---------------- */
function startStory(){
  audio.init();
  audio.sfxUI();
  resetCommon();
  G.mode = 'story';
  G.act = 0;
  G.vessel = actVessel(0);
  G.camX = 0;
  G.speed = ACTS[0].speed;
  G.bpm = ACTS[0].bpm;
  G.drain = ACTS[0].drain;
  G.player.pxOff = -0.22 * G.viewW;
  G.player.y = vesselY(0);
  G.player.x = G.camX + G.player.pxOff;
  G.player.iframe = 1.2;
  generateStoryLevel();
  G.storyEvents = STORY_EVENTS.map(e => ({ ...e, fired: false }));
  G.act = 0;
  G.actCard = { timer: 2.7, pending: 0, lock: 0.28 };
  G.state = 'actcard';
  G.prevPlayerX = G.camX + G.player.pxOff;
  setHudVisible(false);
  setBeatHudVisible(false);
  setFinaleHudVisible(false);
  setMobileSurgeVisible(false);
  hideSubtitle();
  showActCard(0);
  audio.stopMusic();
  audio.riser(1.8);
}
function showActCard(actIdx){
  const act = ACTS[actIdx];
  el.actKicker.textContent = 'ACT ' + ['I','II','III'][actIdx];
  el.actTitle.textContent = act.name;
  el.actSub.textContent = act.sub;
  if (actRule) {
    actRule.style.animation = 'none';
    void actRule.offsetWidth;
    actRule.style.animation = '';
  }
  showOverlay('actcard');
}
function beginAct(actIdx){
  const act = ACTS[actIdx];
  G.act = actIdx;
  G.vessel = actVessel(actIdx);
  G.speed = act.speed;
  G.bpm = act.bpm;
  G.drain = act.drain;
  G.beatTime = 0; G.beatPos = 0; G.beatPhase = 0; G.beatPulse = 1;
  G.state = 'play';
  G.player.iframe = Math.max(G.player.iframe, 1.2);
  G.player.surge = 0; G.player.surgeCooldown = 0;
  G.prevPlayerX = G.camX + G.player.pxOff;
  G.actCard.timer = 0;
  hideOverlays();
  setHudVisible(true);
  setBeatHudVisible(true);
  setFinaleHudVisible(false);
  setMobileSurgeVisible(true);
  setActLabel('ACT ' + ['I','II','III'][actIdx] + ' — ' + act.name);
  audio.startMusic(act.bpm, act.intensity);
  audio.setIntensity(act.intensity);
}
function skipActCard(){
  if (G.state !== 'actcard') return;
  if (G.actCard.lock > 0) return;
  beginAct(G.actCard.pending);
}
function transitionToAct(nextAct){
  G.actCard = { timer: 2.5, pending: nextAct, lock: 0.28 };
  G.state = 'actcard';
  G.act = nextAct;
  G.vessel = actVessel(nextAct);
  G.camX = ACTS[nextAct].start;
  G.speed = ACTS[nextAct].speed;
  G.bpm = ACTS[nextAct].bpm;
  G.drain = ACTS[nextAct].drain;
  G.player.pxOff = -0.22 * G.viewW;
  G.player.y = vesselY(G.camX + G.player.pxOff);
  G.player.x = G.camX + G.player.pxOff;
  G.player.vx = 0; G.player.vy = 0;
  G.player.iframe = 1.4;
  G.player.surge = 0; G.player.surgeCooldown = 0;
  G.player.trail = [];
  G.rings = []; G.floaters = [];
  G.prevPlayerX = G.player.x;
  G.beatTime = 0; G.beatPos = 0; G.beatPhase = 0; G.beatPulse = 0.6;
  hideSubtitle();
  setHudVisible(false);
  setBeatHudVisible(false);
  setFinaleHudVisible(false);
  setMobileSurgeVisible(false);
  showActCard(nextAct);
  audio.stopMusic();
  audio.riser(1.8);
}
function startEndless(){
  audio.init();
  audio.sfxUI();
  resetCommon();
  G.mode = 'endless';
  G.act = 0;
  G.vessel = { ...ENDLESS_VESSEL };
  G.camX = 0;
  G.speed = 220;
  G.bpm = 112;
  G.drain = 1.7;
  G.player.pxOff = -0.22 * G.viewW;
  G.player.y = vesselY(0);
  G.player.x = G.camX + G.player.pxOff;
  G.player.iframe = 1.4;
  G.rng = mulberry32(0x4242BEA7);
  G.genX = 700;
  G.nextGateX = 900;
  G.endlessOrbCounter = 0;
  G.runTime = 0;
  G.state = 'play';
  G.prevPlayerX = G.player.x;
  while (G.genX < G.camX + G.viewW * 1.9) generateEndlessChunk();
  hideOverlays();
  setHudVisible(true);
  setBeatHudVisible(true);
  setFinaleHudVisible(false);
  setMobileSurgeVisible(true);
  setActLabel('ENDLESS — HOLD THE BEAT');
  audio.startMusic(G.bpm, 0.35);
  audio.setIntensity(0.35);
}

/* ---------------- Finale ---------------- */
function buildFinalePips(){
  el.finalePips.innerHTML = '';
  G.finale.pips = [];
  for (let i = 0; i < G.finale.total; i++) {
    const d = document.createElement('i');
    el.finalePips.appendChild(d);
    G.finale.pips.push(d);
  }
}
function updateFinalePips(idx){
  const f = G.finale;
  for (let i = 0; i < f.total; i++) {
    const b = f.startBeat + i;
    const d = f.pips[i];
    if (!d) continue;
    let cls = '';
    if (f.hit[b]) cls = 'hit';
    else if (f.missed[b]) cls = 'miss';
    else if (b === idx) cls = 'now';
    if (d.className !== cls) d.className = cls;
  }
}
function startFinale(){
  G.state = 'finale';
  G.act = 2;
  G.vessel = actVessel(2);
  G.camX = ACTS[2].end;
  G.speed = 0;
  G.bpm = 128;
  G.beatTime = 0; G.beatPos = 0; G.beatPhase = 0; G.beatPulse = 1;
  G.finale = {
    active: true, startBeat: FINALE_START_BEAT, total: FINALE_TOTAL,
    hit: new Array(FINALE_TOTAL).fill(false),
    missed: new Array(FINALE_TOTAL).fill(false),
    hits: 0, misses: 0, hitFlash: 0, done: false, pips: []
  };
  const p = G.player;
  p.pxOff = -G.viewW * 0.22;
  p.y = 50;
  p.x = G.camX + p.pxOff;
  p.vx = 0; p.vy = 0;
  p.surge = 0; p.surgeCooldown = 0;
  p.iframe = 2.0;
  p.oxygen = Math.min(100, p.oxygen + 15);
  G.orbs = []; G.hazards = []; G.gates = []; G.rings = []; G.floaters = [];
  G.heart = { x: G.camX + G.viewW * 0.16, y: 50, r: 9.5, glow: 1.2 };
  G.prevPlayerX = null;
  buildFinalePips();
  setHudVisible(true);
  setBeatHudVisible(false);
  setFinaleHudVisible(true);
  setMobileSurgeVisible(true);
  setActLabel('FINAL ACT — RESTART THE HEART');
  el.finaleHint.textContent = 'GET READY...';
  showSubtitle('SA NODE', 'One more beat. On my mark. Hit it with everything you have.', 3.8);
  addFloater(p.x, p.y + 6, 'OXYGEN RESERVE +15', '#7df9ff', 1.2);
  audio.startMusic(128, 1.0);
  audio.setIntensity(1.0);
  audio.riser(1.2);
}
function finaleInput(){
  const f = G.finale;
  if (!f.active || f.done) return;
  const pos = G.beatTime * G.bpm / 60;
  const idx = Math.floor(pos);
  const phase = pos - idx;
  const nearest = phase < 0.5 ? idx : idx + 1;
  const errBeats = Math.min(phase, 1 - phase);
  const start = f.startBeat, end = start + f.total;
  if (nearest < start || nearest >= end) {
    audio.sfxOff();
    return;
  }
  if (errBeats > 0.20) {
    addFloater(G.heart.x, G.heart.y + 12, 'OFF BEAT', '#ff8a5c', 0.6);
    audio.sfxOff();
    return;
  }
  if (f.hit[nearest] || f.missed[nearest]) return;
  f.hit[nearest] = true;
  f.hits++;
  f.hitFlash = 1;
  const p = G.player;
  p.oxygen = Math.min(100, p.oxygen + 4);
  addCombo(2);
  addScore(500);
  G.flash = Math.max(G.flash, 0.35);
  G.shake = Math.max(G.shake, 7);
  G.heart.glow = 2.4;
  G.rings.push({ x: G.heart.x, y: G.heart.y, r: G.heart.r * 0.8, maxR: 34, life: 0.65, maxLife: 0.65, alpha: 1 });
  spawnBurst(G.heart.x, G.heart.y, 36, [1.0, 0.85, 0.45], 38, 0.7);
  addFloater(G.heart.x, G.heart.y + 12, 'BEAT ' + (nearest - start + 1) + ' / ' + f.total, '#ffd166', 0.9);
  audio.sfxFinaleHit();
}
function updateFinale(dt){
  const p = G.player;
  G.runTime += dt;
  updatePlayerMovement(dt);
  p.surge = Math.max(0, p.surge - dt);
  p.surgeCooldown = Math.max(0, p.surgeCooldown - dt);
  p.iframe = Math.max(0, p.iframe - dt);
  p.surgeVis = p.surge > 0 ? Math.min(1, p.surge / 0.12) : 0;
  p.oxygen -= 0.9 * dt;
  if (p.oxygen <= 0) {
    p.oxygen = 0;
    die('ASPHYXIA — the heart slipped away before the last beat.');
    return;
  }
  G.heart.x = G.camX + G.viewW * 0.16;
  G.heart.y = 50;
  const f = G.finale;
  const pos = G.beatTime * G.bpm / 60;
  const idx = Math.floor(pos);
  const start = f.startBeat, end = start + f.total;
  for (let b = start; b < end; b++) {
    if (b < idx && !f.hit[b] && !f.missed[b]) {
      f.missed[b] = true;
      f.misses++;
      p.oxygen -= 10;
      p.combo = 0; p.mult = 1;
      G.hurt = Math.max(G.hurt, 0.7);
      G.shake = Math.max(G.shake, 8);
      addFloater(G.heart.x, G.heart.y + 12, 'MISSED  -10 O₂', '#ff5b7a', 0.9);
      audio.sfxFinaleMiss();
      if (p.oxygen <= 0) {
        p.oxygen = 0;
        die('THE HEART DID NOT CATCH — the last beat slipped past you.');
        return;
      }
    }
  }
  if (idx >= end) {
    finishFinale();
    return;
  }
  updateFinalePips(idx);
  el.finaleHint.textContent = idx < start ? 'GET READY...' : 'HIT SURGE ON THE BEAT';
  updateTrail(dt);
  spawnAmbient(dt);
  for (const r of G.rings) {
    r.life -= dt;
    r.r += (r.maxR - r.r) * Math.min(1, dt * 8);
  }
  G.rings = G.rings.filter(r => r.life > 0);
}
function finishFinale(){
  const f = G.finale;
  if (f.done) return;
  f.done = true;
  if (G.player.oxygen > 0) winRun();
  else die('THE HEART DID NOT CATCH — the last beat slipped past you.');
}

/* ---------------- Combat / scoring ---------------- */
function addCombo(n){
  const p = G.player;
  p.combo += n;
  if (p.combo > p.bestCombo) p.bestCombo = p.combo;
  p.mult = 1 + Math.min(9, Math.floor(p.combo / 5) * 0.5);
}
function addScore(base){
  G.player.score += base * G.player.mult;
}
function addFloater(x, y, text, color, life = 0.9){
  G.floaters.push({ x, y, text, color, life, maxLife: life, vy: 7 });
  if (G.floaters.length > 40) G.floaters.shift();
}
function spawnParticle(x, y, vx, vy, life, size, color, alpha = 1, drag = 2.2, grav = 0){
  if (G.particles.length >= MAX_PARTICLES) return;
  G.particles.push({ x, y, vx, vy, life, maxLife: life, size, color, baseAlpha: alpha, drag, grav });
}
function spawnBurst(x, y, count, color, speed = 24, life = 0.5){
  for (let i = 0; i < count; i++) {
    const a = Math.random() * TAU;
    const s = speed * (0.25 + Math.random() * 0.95);
    spawnParticle(
      x + Math.cos(a) * rand(1.5), y + Math.sin(a) * rand(1.5),
      Math.cos(a) * s, Math.sin(a) * s,
      life * (0.55 + Math.random() * 0.8), 0.55 + Math.random() * 1.5,
      color, 0.65 + Math.random() * 0.35, 2.4, 0
    );
  }
}
function spawnAmbient(dt){
  G.ambientAcc += dt * 26;
  while (G.ambientAcc >= 1) {
    G.ambientAcc -= 1;
    if (G.particles.length >= MAX_PARTICLES - 80) continue;
    const x = G.camX + G.viewW * (0.5 + Math.random() * 0.62);
    const cy = vesselY(x), hh = vesselH(x, G.beatPulse);
    const y = cy + (Math.random() * 2 - 1) * Math.max(2, hh - 5);
    const cyan = Math.random() < 0.35;
    const color = cyan ? [0.45, 0.92, 1.0] : [1.0, 0.32, 0.36];
    spawnParticle(
      x, y,
      -G.speed * 0.10 + (Math.random() * 2 - 1) * 7,
      (Math.random() * 2 - 1) * 3.5,
      2.4 + Math.random() * 3.2,
      0.35 + Math.random() * 0.85,
      color, 0.14 + Math.random() * 0.24, 0.25, 0
    );
  }
}
function collectOrb(o, silent = false){
  if (o.taken) return;
  o.taken = true;
  const p = G.player;
  p.oxygen = Math.min(100, p.oxygen + o.value);
  addScore(o.value === 10 ? 45 : 25);
  addCombo(1);
  spawnBurst(o.x, o.y, o.value === 10 ? 18 : 11, [0.4, 0.95, 1.0], 18, 0.45);
  if (!silent) audio.sfxCollect(o.value === 10 ? 1.25 : 1.0);
  addFloater(o.x, o.y + 3, '+' + o.value + ' O₂', '#7df9ff', 0.8);
}
function destroyHazard(h, bySurge = true){
  if (h.dead) return;
  h.dead = true;
  addScore(80);
  addCombo(1);
  const p = G.player;
  p.oxygen = Math.min(100, p.oxygen + 1);
  const col = h.type === 0 ? [1.0, 0.2, 0.25] : [1.0, 0.8, 0.4];
  spawnBurst(h.x, h.y, 16, col, 24, 0.5);
  audio.sfxShatter();
  addFloater(h.x, h.y + 3, '+80', '#ffd166', 0.75);
}
function shockwave(x, y, radius, quality){
  const p = G.player;
  for (const h of G.hazards) {
    if (h.dead) continue;
    const d = Math.hypot(h.x - x, h.y - y);
    if (d < radius + h.r * 0.45) {
      if (h.type === 0 || h.type === 1) destroyHazard(h, true);
      else {
        const cy = vesselY(h.x), hh = vesselH(h.x, G.beatPulse);
        const dir = Math.sign(h.y - y || 1);
        h.baseY = clamp(h.baseY + dir * 9, cy - hh + h.r + 3, cy + hh - h.r - 3);
        h.y = h.baseY;
      }
    }
  }
  for (const o of G.orbs) {
    if (o.taken) continue;
    const d = Math.hypot(o.x - x, o.y - y);
    if (d < radius + 2.5) collectOrb(o, true);
  }
}
function triggerSurge(){
  if (G.state === 'finale') { finaleInput(); return; }
  if (G.state !== 'play') return;
  const p = G.player;
  if (p.surgeCooldown > 0) return;
  const beatDur = 60 / G.bpm;
  const phase = G.beatPhase;
  const err = Math.min(phase, 1 - phase) * beatDur;
  let quality = 'off';
  if (err <= 0.115) quality = 'perfect';
  else if (err <= 0.235) quality = 'good';
  p.surge = 0.30;
  p.surgeCooldown = quality === 'off' ? 0.72 : 0.42;
  p.surgeQuality = quality;
  if (quality !== 'off') {
    p.iframe = Math.max(p.iframe, 0.48);
    addCombo(quality === 'perfect' ? 2 : 1);
    p.oxygen = Math.min(100, p.oxygen + (quality === 'perfect' ? 2.5 : 1.5));
    addScore(quality === 'perfect' ? 80 : 40);
    G.flash = Math.max(G.flash, quality === 'perfect' ? 0.22 : 0.12);
    G.shake = Math.max(G.shake, quality === 'perfect' ? 6 : 3);
    G.rings.push({ x: p.x, y: p.y, r: p.r * 1.4, maxR: 10.5, life: 0.42, maxLife: 0.42, alpha: 1 });
    shockwave(p.x, p.y, 9.0, quality);
    spawnBurst(p.x, p.y, quality === 'perfect' ? 34 : 20, quality === 'perfect' ? [1.0, 0.85, 0.45] : [0.55, 0.95, 1.0], 28, 0.55);
    addFloater(p.x, p.y + 5, quality === 'perfect' ? 'PERFECT' : 'GOOD', quality === 'perfect' ? '#ffd166' : '#7df9ff', 1.0);
    if (quality === 'perfect') audio.sfxPerfect(); else audio.sfxGood();
  } else {
    p.iframe = Math.max(p.iframe, 0.10);
    G.rings.push({ x: p.x, y: p.y, r: p.r * 1.2, maxR: 5.5, life: 0.25, maxLife: 0.25, alpha: 0.5 });
    spawnBurst(p.x, p.y, 8, [1.0, 0.4, 0.4], 14, 0.3);
    audio.sfxOff();
  }
}

/* ---------------- Player movement ---------------- */
function updatePlayerMovement(dt){
  const p = G.player;
  const viewW = G.viewW;
  const minOff = -0.34 * viewW;
  const maxOff = G.state === 'finale' ? -0.12 * viewW : -0.06 * viewW;
  const pointer = G.input.pointer;
  if (G.input.mode === 'pointer') {
    if (pointer.active) {
      const worldX = G.camX + (pointer.u - 0.5) * G.viewW;
      const worldY = 50 + (pointer.v - 0.5) * VIEW_H + (pointer.touch ? 4 : 0);
      let tx = clamp(worldX - G.camX, minOff, maxOff);
      let ty = worldY;
      const cy = vesselY(G.camX + tx), hh = vesselH(G.camX + tx, G.beatPulse);
      ty = clamp(ty, cy - hh + p.r + 2.2, cy + hh - p.r - 2.2);
      const k = 95, d = 17;
      p.vx += (tx - p.pxOff) * k * dt;
      p.vx *= Math.exp(-d * dt);
      p.pxOff += p.vx * dt;
      p.vy += (ty - p.y) * k * dt;
      p.vy *= Math.exp(-d * dt);
      p.y += p.vy * dt;
    } else {
      p.vx *= Math.exp(-10 * dt);
      p.vy *= Math.exp(-10 * dt);
      p.pxOff += p.vx * dt;
      p.y += p.vy * dt;
    }
  } else {
    const k = G.input.keys;
    let ax = ((k.KeyD || k.ArrowRight) ? 1 : 0) - ((k.KeyA || k.ArrowLeft) ? 1 : 0);
    let ay = ((k.KeyW || k.ArrowUp) ? 1 : 0) - ((k.KeyS || k.ArrowDown) ? 1 : 0);
    if (ax && ay) { ax *= 0.7071; ay *= 0.7071; }
    const accel = 520, damp = 7.5;
    p.vx += ax * accel * dt;
    p.vy += ay * accel * dt;
    p.vx *= Math.exp(-damp * dt);
    p.vy *= Math.exp(-damp * dt);
    p.vx = clamp(p.vx, -85, 85);
    p.vy = clamp(p.vy, -85, 85);
    p.pxOff += p.vx * dt;
    p.y += p.vy * dt;
  }
  if (p.pxOff < minOff) { p.pxOff = minOff; p.vx = Math.max(0, p.vx); }
  if (p.pxOff > maxOff) { p.pxOff = maxOff; p.vx = Math.min(0, p.vx); }
  const px = G.camX + p.pxOff;
  const cy = vesselY(px), hh = vesselH(px, G.beatPulse);
  const minY = cy - hh + p.r + 1.4;
  const maxY = cy + hh - p.r - 1.4;
  let scrape = false;
  if (p.y < minY) { p.y = minY; if (p.vy < 0) p.vy = 0; scrape = true; }
  if (p.y > maxY) { p.y = maxY; if (p.vy > 0) p.vy = 0; scrape = true; }
  p.wallScrape = scrape;
  p.x = px;
}

/* ---------------- Update ---------------- */
function updateFxTimers(dt){
  G.hurt = Math.max(0, G.hurt - dt * 2.2);
  G.flash = Math.max(0, G.flash - dt * 3.5);
  G.shake = Math.max(0, G.shake - dt * 28);
  const shakeScale = G.reducedMotion ? 0.25 : 1;
  G.shakeX = (Math.random() * 2 - 1) * G.shake * shakeScale;
  G.shakeY = (Math.random() * 2 - 1) * G.shake * shakeScale;
  const deadTarget = G.state === 'dead' ? 1 : 0;
  const winTarget = G.state === 'win' ? 1 : 0;
  G.deadFx += (deadTarget - G.deadFx) * Math.min(1, dt * 4);
  G.winFx += (winTarget - G.winFx) * Math.min(1, dt * 3.5);
  let heartTarget = 0;
  if (G.state === 'finale') heartTarget = 1.0;
  else if (G.state === 'win') heartTarget = 2.2;
  G.heart.glow += (heartTarget - G.heart.glow) * Math.min(1, dt * 3);
  G.finale.hitFlash = Math.max(0, G.finale.hitFlash - dt * 3.5);
}
function updateParticles(dt){
  const arr = G.particles;
  for (let i = arr.length - 1; i >= 0; i--) {
    const p = arr[i];
    p.life -= dt;
    if (p.life <= 0) {
      arr[i] = arr[arr.length - 1];
      arr.pop();
      continue;
    }
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.vy += p.grav * dt;
    const damp = Math.exp(-p.drag * dt);
    p.vx *= damp;
    p.vy *= damp;
  }
}
function updateFloaters(dt){
  const arr = G.floaters;
  for (let i = arr.length - 1; i >= 0; i--) {
    const f = arr[i];
    f.life -= dt;
    if (f.life <= 0) { arr.splice(i, 1); continue; }
    f.y += f.vy * dt;
    f.vy *= Math.exp(-2 * dt);
  }
}
function updateTrail(dt){
  const p = G.player;
  for (let i = p.trail.length - 1; i >= 0; i--) {
    p.trail[i].life -= dt;
    if (p.trail[i].life <= 0) p.trail.splice(i, 1);
  }
  G.trailTimer -= dt;
  if (G.trailTimer <= 0) {
    G.trailTimer = 0.03;
    p.trail.push({ x: p.x, y: p.y, life: 0.32, maxLife: 0.32, size: p.r * 0.9 });
    if (p.trail.length > 8) p.trail.shift();
  }
}
function updateStoryEvents(){
  if (G.mode !== 'story') return;
  const act = ACTS[G.act];
  const progress = (G.camX - act.start) / (act.end - act.start);
  for (const ev of G.storyEvents) {
    if (!ev.fired && ev.act === G.act && progress >= ev.frac) {
      ev.fired = true;
      showSubtitle(ev.speaker, ev.text, ev.dur);
      break;
    }
  }
}
function updatePlay(dt){
  const p = G.player;
  G.runTime += dt;
  const prevPx = G.prevPlayerX ?? (G.camX + p.pxOff);
  if (G.mode === 'story') {
    if (G.act < 2 && G.camX >= ACTS[G.act].end) { transitionToAct(G.act + 1); return; }
    if (G.act === 2 && G.camX >= ACTS[2].end) { startFinale(); return; }
  } else {
    G.speed = 220 + Math.min(200, G.runTime * 3.2);
    G.drain = 1.7 + Math.min(1.6, G.runTime * 0.018);
    const targetBpm = 112 + Math.min(48, Math.floor(G.runTime / 12) * 4);
    if (targetBpm !== G.bpm) {
      G.bpm = targetBpm;
      G.beatTime = 0;
      audio.setBpm(targetBpm);
    }
    G.act = Math.min(2, Math.floor(G.runTime / 30));
    while (G.genX < G.camX + G.viewW * 1.9) generateEndlessChunk();
  }
  G.camX += G.speed * (1 + 0.08 * G.beatPulse) * dt;
  updatePlayerMovement(dt);
  let drain = G.drain;
  if (p.wallScrape) drain += 1.6;
  p.oxygen -= drain * dt;
  if (p.oxygen <= 0) {
    p.oxygen = 0;
    die('ASPHYXIA — the oxygen ran out before the muscle did.');
    return;
  }
  p.surge = Math.max(0, p.surge - dt);
  p.surgeCooldown = Math.max(0, p.surgeCooldown - dt);
  p.iframe = Math.max(0, p.iframe - dt);
  p.surgeVis = p.surge > 0 ? Math.min(1, p.surge / 0.12) : 0;
  p.score += G.speed * dt * 0.35 * p.mult;
  const px = p.x;
  // hazards
  for (const h of G.hazards) {
    if (h.dead) continue;
    if (h.type === 2) {
      const cy = vesselY(h.x), hh = vesselH(h.x, G.beatPulse);
      h.y = h.baseY + Math.sin(G.time * h.w + h.phase) * h.amp;
      h.y = clamp(h.y, cy - hh + h.r + 2, cy + hh - h.r - 2);
    }
    if (Math.abs(h.x - px) > 20) continue;
    const dx = h.x - px, dy = h.y - p.y;
    const dist = Math.hypot(dx, dy);
    const hitR = h.r * 0.82 + p.r * 0.82;
    if (dist < hitR) {
      if (p.iframe > 0) {
        if (p.surge > 0 && (h.type === 0 || h.type === 1)) destroyHazard(h, true);
        else if (h.type === 2) {
          const cy = vesselY(h.x), hh = vesselH(h.x, G.beatPulse);
          const dir = Math.sign(h.y - p.y || 1);
          h.baseY = clamp(h.baseY + dir * 6, cy - hh + h.r + 3, cy + hh - h.r - 3);
          h.y = h.baseY;
        }
      } else {
        const dmg = h.type === 0 ? 14 : h.type === 1 ? 11 : 13;
        p.oxygen -= dmg;
        p.combo = 0; p.mult = 1;
        p.iframe = 1.15;
        G.hurt = 1; G.shake = 13; G.hitStop = 0.055;
        const nx = dx / (dist || 1), ny = dy / (dist || 1);
        p.vx -= nx * 60; p.vy -= ny * 60;
        spawnBurst(p.x, p.y, 18, [1.0, 0.15, 0.2], 26, 0.5);
        addFloater(p.x, p.y + 4, '-' + dmg + ' O₂', '#ff5b7a', 0.9);
        audio.sfxHurt();
        if (p.oxygen <= 0) {
          p.oxygen = 0;
          die(h.type === 0 ? 'THE CLOT TOOK YOU — the vessel closed before you reached the heart.' : h.type === 1 ? 'THE CRYSTAL CUT YOU DOWN — the vessel closed before you reached the heart.' : 'THE IMMUNE CELL TOOK YOU — it never knew you were on its side.');
          return;
        }
      }
    }
  }
  // orbs
  for (const o of G.orbs) {
    if (o.taken) continue;
    if (Math.abs(o.x - px) > 30) continue;
    const dx = px - o.x, dy = p.y - o.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 7.5) {
      const pull = (1 - dist / 7.5) * 42 * dt;
      o.x += dx / (dist || 1) * pull;
      o.y += dy / (dist || 1) * pull;
    }
    if (dist < p.r + o.r + 1.4) collectOrb(o);
  }
  // gates
  for (const g of G.gates) {
    if (g.hit || g.passed) continue;
    if (prevPx < g.x && px >= g.x) {
      if (Math.abs(p.y - g.y) < g.r) {
        g.hit = true; g.passed = true;
        p.oxygen = Math.min(100, p.oxygen + 12);
        addCombo(2); addScore(150);
        G.rings.push({ x: g.x, y: g.y, r: g.r * 0.4, maxR: g.r * 1.6, life: 0.5, maxLife: 0.5, alpha: 1 });
        spawnBurst(g.x, g.y, 22, [1.0, 0.82, 0.35], 24, 0.55);
        addFloater(g.x, g.y + 4, 'PULSE GATE +12 O₂', '#ffd166', 1.0);
        audio.sfxGate();
        G.flash = Math.max(G.flash, 0.12);
      } else {
        g.passed = true;
      }
    } else if (px > g.x + 2) {
      g.passed = true;
    }
  }
  G.prevPlayerX = px;
  if (G.mode === 'story') updateStoryEvents();
  if (G.frameCount % 30 === 0) cleanupEntities();
  for (const r of G.rings) {
    r.life -= dt;
    r.r += (r.maxR - r.r) * Math.min(1, dt * 8);
  }
  G.rings = G.rings.filter(r => r.life > 0);
  updateTrail(dt);
  spawnAmbient(dt);
}
function update(dt){
  if (G.state !== 'paused') G.time += dt;
  if (G.state === 'paused') return;
  updateFxTimers(dt);
  if (G.hitStop > 0) { G.hitStop -= dt; return; }
  // beat clock
  if (G.state === 'play' || G.state === 'finale') {
    G.beatTime += dt;
    const pos = G.beatTime * G.bpm / 60;
    G.beatPos = pos;
    G.beatPhase = pos - Math.floor(pos);
    G.beatPulse = Math.exp(-G.beatPhase * 5.5);
  } else if (G.state === 'title' || G.state === 'howto') {
    const bp = (G.time * 72 / 60) % 1;
    G.beatPhase = bp;
    G.beatPulse = Math.exp(-bp * 5.5);
    G.bpm = 72;
  } else if (G.state === 'actcard') {
    const bp = (G.time * 60 / 60) % 1;
    G.beatPhase = bp;
    G.beatPulse = Math.exp(-bp * 4.5);
  } else {
    G.beatPulse *= Math.exp(-3 * dt);
  }
  // state machine
  if (G.state === 'title' || G.state === 'howto') {
    const p = G.player;
    p.pxOff = -0.16 * G.viewW + Math.sin(G.time * 0.45) * 2.2;
    p.y = 50 + Math.sin(G.time * 0.9) * 5;
    p.x = G.camX + p.pxOff;
    p.surgeVis = 0;
    updateTrail(dt);
    spawnAmbient(dt);
  } else if (G.state === 'actcard') {
    const p = G.player;
    p.x = G.camX + p.pxOff;
    p.surgeVis = 0;
    updateTrail(dt);
    spawnAmbient(dt);
    G.actCard.timer -= dt;
    G.actCard.lock -= dt;
    if (G.actCard.timer <= 0) beginAct(G.actCard.pending);
  } else if (G.state === 'play') {
    updatePlay(dt);
  } else if (G.state === 'finale') {
    updateFinale(dt);
  } else if (G.state === 'dead' || G.state === 'win') {
    const p = G.player;
    p.surgeVis = 0;
    updateTrail(dt);
    spawnAmbient(dt);
    if (G.state === 'win' && G.heart.glow > 0.5 && Math.random() < 0.4) {
      const a = Math.random() * TAU;
      spawnParticle(G.heart.x + Math.cos(a) * 8, G.heart.y + Math.sin(a) * 8, Math.cos(a) * 18, Math.sin(a) * 18 + 8, 1.2, 0.8 + Math.random(), [1.0, 0.85, 0.45], 0.8, 1.5, -4);
    }
    if (G.overlayDelay > 0) {
      G.overlayDelay -= dt;
      if (G.overlayDelay <= 0 && G.pendingOverlay) showResultOverlay();
    }
  }
  updateSubtitle(dt);
  updateParticles(dt);
  updateFloaters(dt);
  updateHud();
}

/* ---------------- HUD ---------------- */
function updateHud(){
  const p = G.player;
  const o2 = Math.round(clamp(p.oxygen, 0, 100));
  if (o2 !== G.lastO2Shown) {
    G.lastO2Shown = o2;
    el.o2Val.textContent = o2;
    el.o2Fill.style.transform = 'scaleX(' + (o2 / 100) + ')';
    el.o2Fill.classList.toggle('low', o2 < 30);
  }
  const score = Math.round(p.score);
  if (score !== G.lastScoreShown) {
    G.lastScoreShown = score;
    el.scoreVal.textContent = score.toLocaleString('en-US');
  }
  const combo = p.combo;
  if (combo !== G.lastComboShown) {
    G.lastComboShown = combo;
    el.comboVal.textContent = combo;
  }
  const mult = p.mult;
  if (mult !== G.lastMultShown) {
    G.lastMultShown = mult;
    el.multVal.textContent = 'x' + mult.toFixed(1);
  }
  if (G.state === 'play') {
    const beatInBar = Math.floor(G.beatPos) % 4;
    const phase = G.beatPhase;
    const key = beatInBar + ':' + (phase < 0.28 ? 1 : 0) + ':' + (phase > 0.72 ? 1 : 0);
    if (key !== G.lastDotKey) {
      G.lastDotKey = key;
      for (let i = 0; i < 4; i++) {
        beatDots[i].classList.toggle('on', i === beatInBar && phase < 0.28);
        beatDots[i].classList.toggle('near', i === (beatInBar + 1) % 4 && phase > 0.72);
      }
    }
  }
}

/* ---------------- Results / share ---------------- */
function formatTime(sec){
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return m + ':' + (r < 10 ? '0' : '') + r;
}
function rankFor(result){
  const score = result.score;
  if (result.mode === 'endless') {
    if (score >= 60000) return { letter:'S', name:'UNBROKEN', line:'The current never took you.' };
    if (score >= 40000) return { letter:'A', name:'IRON PULSE', line:'You held the beat longer than the body could.' };
    if (score >= 25000) return { letter:'B', name:'ENDURANCE', line:'Still beating when the lights went out.' };
    if (score >= 12000) return { letter:'C', name:'STUBBORN', line:'The current had to work for it.' };
    return { letter:'D', name:'FLATLINE', line:'The body goes quiet.' };
  }
  if (result.won) {
    if (score >= 50000) return { letter:'S', name:'PACEMAKER', line:'You did not miss a beat.' };
    if (score >= 35000) return { letter:'A', name:'LIFELINE', line:'The heart caught because of you.' };
    if (score >= 20000) return { letter:'B', name:'SURVIVOR', line:'You gave it one more beat.' };
    return { letter:'C', name:'STILL BREATHING', line:'The body breathes again.' };
  }
  if (score >= 30000) return { letter:'B', name:'LIFELINE', line:'So close to the last beat.' };
  if (score >= 15000) return { letter:'C', name:'FLATLINE', line:'The heart needed one more beat.' };
  return { letter:'D', name:'FADED', line:'The body goes quiet.' };
}
function buildResult(won){
  const p = G.player;
  const result = {
    mode: G.mode,
    won,
    score: Math.round(p.score),
    time: G.runTime,
    combo: p.bestCombo,
    oxygen: Math.round(clamp(p.oxygen, 0, 100)),
    distance: Math.round(G.camX),
    cause: G.deathCause,
    newBest: false
  };
  result.rank = rankFor(result);
  const key = G.mode === 'endless' ? 'endless' : 'story';
  if (result.score > G.best[key]) {
    G.best[key] = result.score;
    result.newBest = true;
  }
  if (result.combo > G.best.combo) G.best.combo = result.combo;
  G.best.runs++;
  saveBest();
  updateBestLine();
  return result;
}
function winRun(){
  if (G.state === 'win') return;
  const p = G.player;
  G.state = 'win';
  G.speed = 0;
  G.finale.active = false;
  G.finale.done = true;
  G.winFx = 1;
  G.flash = 0.7;
  G.shake = 8;
  G.heart.glow = 2.6;
  G.overlayDelay = 1.05;
  G.pendingOverlay = 'win';
  G.result = buildResult(true);
  audio.stopMusic();
  audio.sfxWin();
  G.rings.push({ x: G.heart.x, y: G.heart.y, r: 4, maxR: 48, life: 0.9, maxLife: 0.9, alpha: 1 });
  spawnBurst(G.heart.x, G.heart.y, 80, [1.0, 0.85, 0.45], 46, 0.9);
  spawnBurst(G.heart.x, G.heart.y, 30, [1.0, 0.95, 0.85], 28, 1.1);
  setBeatHudVisible(false);
  setFinaleHudVisible(false);
  setMobileSurgeVisible(false);
  hideSubtitle();
}
function die(cause){
  if (G.state === 'dead' || G.state === 'win') return;
  G.state = 'dead';
  G.deathCause = cause;
  G.speed = 0;
  G.finale.active = false;
  G.deadFx = 1;
  G.hurt = 1;
  G.shake = 14;
  G.flash = 0.12;
  G.overlayDelay = 1.0;
  G.pendingOverlay = 'dead';
  G.result = buildResult(false);
  audio.stopMusic();
  audio.sfxDeath();
  spawnBurst(G.player.x, G.player.y, 34, [1.0, 0.15, 0.2], 30, 0.7);
  setBeatHudVisible(false);
  setFinaleHudVisible(false);
  setMobileSurgeVisible(false);
  hideSubtitle();
}
function populateResult(result){
  const timeStr = formatTime(result.time);
  const distStr = Math.round(result.distance / 25) + 'm';
  const rank = result.rank;
  if (result.mode === 'story' && result.won) {
    el.winRank.textContent = rank.letter;
    el.winRankName.textContent = rank.name;
    el.winRankLine.textContent = rank.line;
    el.winScore.textContent = result.score.toLocaleString('en-US');
    el.winTime.textContent = timeStr;
    el.winCombo.textContent = result.combo;
    el.winO2.textContent = result.oxygen + '%';
    el.winNewBest.classList.toggle('hidden', !result.newBest);
    el.winCause.textContent = 'You carried the last oxygen home. The heart caught, and the body breathes again.';
  } else {
    el.deadRank.textContent = rank.letter;
    el.deadRankName.textContent = rank.name;
    el.deadRankLine.textContent = rank.line;
    el.deadScore.textContent = result.score.toLocaleString('en-US');
    el.deadTime.textContent = timeStr;
    el.deadCombo.textContent = result.combo;
    el.deadDist.textContent = distStr;
    el.deadNewBest.classList.toggle('hidden', !result.newBest);
    el.deadCause.textContent = result.cause || 'The body goes quiet.';
  }
}
function showResultOverlay(){
  if (!G.result) return;
  G.pendingOverlay = null;
  setHudVisible(false);
  setBeatHudVisible(false);
  setFinaleHudVisible(false);
  setMobileSurgeVisible(false);
  hideSubtitle();
  populateResult(G.result);
  if (G.result.mode === 'story' && G.result.won) showOverlay('win');
  else showOverlay('dead');
}
function shareText(result){
  const timeStr = formatTime(result.time);
  const rank = result.rank;
  if (result.mode === 'endless') {
    return 'I held the beat for ' + timeStr + ' in LAST BEAT ENDLESS — ' + result.score.toLocaleString('en-US') + ' pts, ' + result.combo + 'x best combo, rank ' + rank.letter + '. How long can you hold it?';
  }
  if (result.won) {
    return 'I gave the heart ONE MORE BEAT. LAST BEAT — ' + result.score.toLocaleString('en-US') + ' pts, ' + timeStr + ', ' + result.combo + 'x best combo, rank ' + rank.letter + ' (' + rank.name + '). Can you survive the last oxygen?';
  }
  return 'I flatlined at ' + result.score.toLocaleString('en-US') + ' pts in LAST BEAT — ' + timeStr + ', ' + result.combo + 'x best combo. The heart needed one more beat. Can you give it one?';
}
function copyResult(){
  if (!G.result) return;
  const text = shareText(G.result);
  const done = () => showToast('RESULT COPIED', 1500);
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
  } else fallbackCopy(text, done);
}
function fallbackCopy(text, done){
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    done();
  } catch (e) {
    showToast('COPY FAILED — SELECT THE RESULT MANUALLY', 2000);
  }
}
function buildShareCard(result){
  const c = el.shareCard;
  const ctx = c.getContext('2d');
  const W = c.width, H = c.height;
  ctx.clearRect(0, 0, W, H);
  // background: last rendered frame, cover-cropped
  try {
    const gw = el.gl.width, gh = el.gl.height;
    const s = Math.max(W / gw, H / gh);
    const dw = gw * s, dh = gh * s;
    ctx.drawImage(el.gl, (W - dw) / 2, (H - dh) / 2, dw, dh);
  } catch (e) {
    ctx.fillStyle = '#120306';
    ctx.fillRect(0, 0, W, H);
  }
  // dark cinematic wash
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, 'rgba(5,0,2,0.86)');
  g.addColorStop(0.55, 'rgba(10,1,4,0.72)');
  g.addColorStop(1, 'rgba(40,3,12,0.86)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  const rg = ctx.createRadialGradient(W * 0.78, H * 0.28, 10, W * 0.78, H * 0.28, 420);
  rg.addColorStop(0, 'rgba(255,46,99,0.28)');
  rg.addColorStop(1, 'rgba(255,46,99,0)');
  ctx.fillStyle = rg;
  ctx.fillRect(0, 0, W, H);
  // ECG line
  ctx.save();
  ctx.strokeStyle = 'rgba(255,46,99,0.55)';
  ctx.lineWidth = 2;
  ctx.shadowColor = 'rgba(255,46,99,0.8)';
  ctx.shadowBlur = 12;
  ctx.beginPath();
  const baseY = H - 72;
  for (let x = 0; x <= W; x += 4) {
    const t = (x / W) * 6.0;
    const ph = t % 1;
    const d0 = Math.min(ph, 1 - ph);
    const v = 1.0 * Math.exp(-Math.pow(d0 / 0.028, 2)) - 0.22 * Math.exp(-Math.pow((ph - 0.955) / 0.02, 2)) - 0.28 * Math.exp(-Math.pow((ph - 0.045) / 0.024, 2)) + 0.14 * Math.exp(-Math.pow((ph - 0.78) / 0.04, 2)) + 0.2 * Math.exp(-Math.pow((ph - 0.22) / 0.06, 2));
    const y = baseY - v * 34;
    if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.stroke();
  ctx.restore();
  // text
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#ff2e63';
  ctx.font = '700 18px ui-monospace, Menlo, Consolas, monospace';
  ctx.fillText('LAST BEAT  ·  A RED-CELL ODYSSEY', 64, 76);
  const won = result.mode === 'story' && result.won;
  ctx.fillStyle = won ? '#ffd166' : '#fff1f3';
  ctx.font = '900 92px Georgia, "Times New Roman", serif';
  ctx.shadowColor = won ? 'rgba(255,209,102,0.55)' : 'rgba(255,46,99,0.55)';
  ctx.shadowBlur = 30;
  ctx.fillText(won ? 'ONE MORE BEAT' : (result.mode === 'endless' ? 'ENDLESS' : 'FLATLINE'), 58, 178);
  ctx.shadowBlur = 0;
  ctx.fillStyle = '#e8bcc6';
  ctx.font = 'italic 26px Georgia, "Times New Roman", serif';
  ctx.fillText(won ? 'You carried the last oxygen home.' : (result.mode === 'endless' ? 'How long can you hold the beat?' : 'The heart needed one more beat.'), 64, 220);
  // rank badge
  ctx.save();
  ctx.translate(W - 150, 150);
  ctx.beginPath();
  ctx.arc(0, 0, 76, 0, TAU);
  ctx.fillStyle = 'rgba(255,209,102,0.08)';
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = '#ffd166';
  ctx.shadowColor = 'rgba(255,209,102,0.7)';
  ctx.shadowBlur = 26;
  ctx.stroke();
  ctx.shadowBlur = 0;
  ctx.fillStyle = '#ffd166';
  ctx.font = 'italic 900 88px Georgia, "Times New Roman", serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(result.rank.letter, 0, 4);
  ctx.restore();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  // score
  ctx.fillStyle = '#c99aa6';
  ctx.font = '700 16px ui-monospace, Menlo, Consolas, monospace';
  ctx.fillText('SCORE', 64, 300);
  ctx.fillStyle = '#fff1f3';
  ctx.font = '900 86px ui-monospace, Menlo, Consolas, monospace';
  ctx.shadowColor = 'rgba(255,255,255,0.25)';
  ctx.shadowBlur = 18;
  ctx.fillText(result.score.toLocaleString('en-US'), 60, 388);
  ctx.shadowBlur = 0;
  // stats row
  const stats = [
    ['TIME', formatTime(result.time)],
    ['BEST COMBO', String(result.combo)],
    ['OXYGEN', result.oxygen + '%'],
    ['DISTANCE', Math.round(result.distance / 25) + 'm']
  ];
  stats.forEach((s, i) => {
    const x = 64 + i * 190;
    ctx.fillStyle = '#c99aa6';
    ctx.font = '700 13px ui-monospace, Menlo, Consolas, monospace';
    ctx.fillText(s[0], x, 452);
    ctx.fillStyle = '#ffe3e8';
    ctx.font = '800 30px ui-monospace, Menlo, Consolas, monospace';
    ctx.fillText(s[1], x, 492);
  });
  // footer
  ctx.fillStyle = '#ffd166';
  ctx.font = '700 18px ui-monospace, Menlo, Consolas, monospace';
  ctx.fillText('CAN YOU GIVE IT ONE MORE BEAT?', 64, H - 30);
  ctx.textAlign = 'right';
  ctx.fillStyle = '#c99aa6';
  ctx.font = '600 15px ui-monospace, Menlo, Consolas, monospace';
  ctx.fillText(result.rank.name + '  ·  ' + result.rank.line, W - 64, H - 30);
  ctx.textAlign = 'left';
}
function downloadShareCard(){
  if (!G.result) return;
  try {
    buildShareCard(G.result);
    const c = el.shareCard;
    const finish = (url, revoke) => {
      const a = document.createElement('a');
      a.href = url;
      a.download = 'last-beat-' + (G.result.won ? 'one-more-beat' : G.result.mode) + '.png';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      if (revoke) setTimeout(() => URL.revokeObjectURL(url), 1500);
      showToast('SHARE CARD SAVED', 1600);
    };
    if (c.toBlob) {
      c.toBlob(blob => {
        if (blob) finish(URL.createObjectURL(blob), true);
        else finish(c.toDataURL('image/png'), false);
      }, 'image/png');
    } else finish(c.toDataURL('image/png'), false);
  } catch (e) {
    showToast('CARD EXPORT FAILED', 1800);
  }
}

/* ---------------- Pause / quit / retry ---------------- */
function pauseGame(){
  if (G.state !== 'play' && G.state !== 'finale') return;
  G.prevState = G.state;
  G.state = 'paused';
  audio.pause();
  setMobileSurgeVisible(false);
  showOverlay('pause');
}
function resumeGame(){
  if (G.state !== 'paused') return;
  G.state = G.prevState || 'play';
  audio.resume();
  hideOverlays();
  setHudVisible(true);
  if (G.state === 'finale') {
    setBeatHudVisible(false);
    setFinaleHudVisible(true);
  } else {
    setBeatHudVisible(true);
    setFinaleHudVisible(false);
  }
  setMobileSurgeVisible(true);
}
function restartFromPause(){
  hideOverlays();
  audio.resume();
  if (G.mode === 'endless') startEndless();
  else startStory();
}
function retry(){
  hideOverlays();
  audio.stopFlatline();
  if (G.mode === 'endless') startEndless();
  else startStory();
}
function quitToTitle(){
  audio.stopMusic();
  audio.stopFlatline();
  hideOverlays();
  setupAttract();
  if (audio.ctx) {
    audio.startMusic(72, 0);
    G.titleAudioStarted = true;
  }
}

/* ---------------- Input ---------------- */
function pointerToWorld(clientX, clientY, isTouch){
  G.input.pointer.u = clientX / Math.max(1, window.innerWidth);
  G.input.pointer.v = 1 - clientY / Math.max(1, window.innerHeight);
  G.input.pointer.touch = !!isTouch;
  G.input.pointer.active = true;
  G.input.mode = 'pointer';
}
function onPointerDown(e){
  if (G.state === 'title' || G.state === 'howto') ensureTitleAudio();
  if (G.state !== 'play' && G.state !== 'finale') return;
  if (e.target && e.target.closest && e.target.closest('button')) return;
  audio.init();
  if (e.pointerType === 'touch') {
    if (G.input.touchMoveId === null || G.input.touchMoveId === undefined) {
      G.input.touchMoveId = e.pointerId;
      pointerToWorld(e.clientX, e.clientY, true);
    } else if (e.pointerId !== G.input.touchMoveId) {
      triggerSurge();
    }
  } else {
    pointerToWorld(e.clientX, e.clientY, false);
    triggerSurge();
  }
  e.preventDefault();
}
function onPointerMove(e){
  if (G.state !== 'play' && G.state !== 'finale') return;
  if (e.target && e.target.closest && e.target.closest('button')) return;
  if (e.pointerType === 'touch') {
    if (e.pointerId === G.input.touchMoveId) {
      pointerToWorld(e.clientX, e.clientY, true);
      e.preventDefault();
    }
  } else {
    pointerToWorld(e.clientX, e.clientY, false);
  }
}
function onPointerUp(e){
  if (e.pointerType === 'touch' && e.pointerId === G.input.touchMoveId) {
    G.input.touchMoveId = null;
    G.input.pointer.active = false;
  }
}
function onKeyDown(e){
  if (e.code === 'KeyM') { toggleMute(); return; }
  if (G.state === 'title') {
    if (e.code === 'Enter' || e.code === 'Space') { e.preventDefault(); startStory(); return; }
    if (e.code === 'KeyH') { e.preventDefault(); showHowTo(); return; }
    return;
  }
  if (G.state === 'howto') {
    if (e.code === 'Escape' || e.code === 'Enter' || e.code === 'Space') { e.preventDefault(); closeHowTo(); }
    return;
  }
  if (G.state === 'actcard') {
    if (e.code === 'Space' || e.code === 'Enter') { e.preventDefault(); skipActCard(); }
    return;
  }
  if (G.state === 'paused') {
    if (e.code === 'Escape' || e.code === 'KeyP') { e.preventDefault(); resumeGame(); }
    return;
  }
  if (G.state === 'dead' || G.state === 'win') {
    if (e.code === 'Enter') { e.preventDefault(); retry(); }
    else if (e.code === 'Escape') { e.preventDefault(); quitToTitle(); }
    return;
  }
  if (G.state === 'play' || G.state === 'finale') {
    if (e.code === 'Space') {
      e.preventDefault();
      if (!e.repeat) triggerSurge();
      return;
    }
    if (e.code === 'Escape' || e.code === 'KeyP') {
      e.preventDefault();
      pauseGame();
      return;
    }
    if (['KeyW','KeyA','KeyS','KeyD','ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.code)) {
      e.preventDefault();
      G.input.keys[e.code] = true;
      G.input.mode = 'keyboard';
    }
  }
}
function onKeyUp(e){
  G.input.keys[e.code] = false;
}
function showHowTo(){
  if (G.state !== 'title') return;
  G.state = 'howto';
  showOverlay('howto');
}
function closeHowTo(){
  if (G.state !== 'howto') return;
  G.state = 'title';
  showOverlay('title');
}

/* ---------------- Render ---------------- */
const orbArr = new Float32Array(32 * 4);
const hazArr = new Float32Array(32 * 4);
const gateArr = new Float32Array(8 * 4);
const ringArr = new Float32Array(6 * 4);
const trailArr = new Float32Array(8 * 4);
function render(){
  const glc = gl;
  const camX = G.camX;
  const viewW = G.viewW;
  const left = camX - viewW * 0.5;
  const right = camX + viewW * 0.5;
  const pad = 28;
  // build arrays
  let orbCount = 0;
  for (const o of G.orbs) {
    if (o.taken || o.x < left - pad || o.x > right + pad) continue;
    if (orbCount >= 32) break;
    const i = orbCount * 4;
    orbArr[i] = o.x; orbArr[i+1] = o.y; orbArr[i+2] = o.r; orbArr[i+3] = o.phase;
    orbCount++;
  }
  let hazCount = 0;
  for (const h of G.hazards) {
    if (h.dead || h.x < left - pad || h.x > right + pad) continue;
    if (hazCount >= 32) break;
    const i = hazCount * 4;
    hazArr[i] = h.x; hazArr[i+1] = h.y; hazArr[i+2] = h.r; hazArr[i+3] = h.type;
    hazCount++;
  }
  let gateCount = 0;
  for (const g of G.gates) {
    if (g.hit || g.passed || g.x < left - pad || g.x > right + pad) continue;
    if (gateCount >= 8) break;
    const i = gateCount * 4;
    gateArr[i] = g.x; gateArr[i+1] = g.y; gateArr[i+2] = g.r; gateArr[i+3] = 1.0;
    gateCount++;
  }
  let ringCount = 0;
  const ringStart = Math.max(0, G.rings.length - 6);
  for (let k = ringStart; k < G.rings.length; k++) {
    const r = G.rings[k];
    if (ringCount >= 6) break;
    const i = ringCount * 4;
    ringArr[i] = r.x; ringArr[i+1] = r.y; ringArr[i+2] = r.r; ringArr[i+3] = clamp(r.life / r.maxLife, 0, 1) * r.alpha;
    ringCount++;
  }
  let trailCount = 0;
  const trailStart = Math.max(0, G.player.trail.length - 8);
  for (let k = trailStart; k < G.player.trail.length; k++) {
    const t = G.player.trail[k];
    if (trailCount >= 8) break;
    const i = trailCount * 4;
    trailArr[i] = t.x; trailArr[i+1] = t.y; trailArr[i+2] = clamp(t.life / t.maxLife, 0, 1) * 0.8; trailArr[i+3] = t.size;
    trailCount++;
  }
  // scene pass
  glc.bindFramebuffer(glc.FRAMEBUFFER, sceneTarget.fbo);
  glc.viewport(0, 0, G.sceneW, G.sceneH);
  glc.disable(glc.BLEND);
  glc.clearColor(0, 0, 0, 1);
  glc.clear(glc.COLOR_BUFFER_BIT);
  glc.useProgram(progScene);
  glc.bindVertexArray(vaoEmpty);
  const u = U.scene;
  if (u.res) glc.uniform2f(u.res, G.sceneW, G.sceneH);
  if (u.time) glc.uniform1f(u.time, G.time);
  if (u.cam) glc.uniform2f(u.cam, G.camX, 50);
  if (u.viewH) glc.uniform1f(u.viewH, VIEW_H);
  if (u.aspect) glc.uniform1f(u.aspect, G.aspect);
  if (u.beat) glc.uniform1f(u.beat, G.beatPulse);
  if (u.beatPhase) glc.uniform1f(u.beatPhase, G.beatPhase);
  if (u.act) glc.uniform1f(u.act, G.act);
  if (u.mode) glc.uniform1f(u.mode, G.state === 'title' || G.state === 'howto' ? 0 : G.state === 'play' ? 1 : G.state === 'finale' ? 2 : G.state === 'dead' ? 3 : 4);
  if (u.player) glc.uniform4f(u.player, G.player.x, G.player.y, G.player.r, G.player.surgeVis);
  if (u.trail) glc.uniform4fv(u.trail, trailArr);
  if (u.orbs) glc.uniform4fv(u.orbs, orbArr);
  if (u.orbCount) glc.uniform1i(u.orbCount, orbCount);
  if (u.hazards) glc.uniform4fv(u.hazards, hazArr);
  if (u.hazCount) glc.uniform1i(u.hazCount, hazCount);
  if (u.gates) glc.uniform4fv(u.gates, gateArr);
  if (u.gateCount) glc.uniform1i(u.gateCount, gateCount);
  if (u.rings) glc.uniform4fv(u.rings, ringArr);
  if (u.ringCount) glc.uniform1i(u.ringCount, ringCount);
  if (u.heart) glc.uniform4f(u.heart, G.heart.x, G.heart.y, G.heart.r, G.heart.glow);
  if (u.finale) glc.uniform4f(u.finale, G.finale.active ? 1 : 0, 0, G.finale.hitFlash, 0);
  if (u.vessel) glc.uniform4f(u.vessel, G.vessel.baseH, G.vessel.narrowDepth, G.vessel.narrowFreq, G.vessel.narrowPhase);
  if (u.shake) glc.uniform2f(u.shake, G.shakeX, G.shakeY);
  if (u.hurt) glc.uniform1f(u.hurt, G.hurt);
  if (u.flash) glc.uniform1f(u.flash, G.flash);
  if (u.dead) glc.uniform1f(u.dead, G.deadFx);
  if (u.win) glc.uniform1f(u.win, G.winFx);
  glc.drawArrays(glc.TRIANGLES, 0, 3);

  // particles pass (additive)
  let pCount = 0;
  for (const p of G.particles) {
    if (pCount >= MAX_PARTICLES) break;
    const a = clamp(p.life / p.maxLife, 0, 1) * p.baseAlpha;
    if (a <= 0.002) continue;
    const i = pCount * 7;
    particleData[i] = p.x; particleData[i+1] = p.y; particleData[i+2] = p.size;
    particleData[i+3] = p.color[0]; particleData[i+4] = p.color[1]; particleData[i+5] = p.color[2];
    particleData[i+6] = a;
    pCount++;
  }
  if (pCount > 0) {
    glc.bindFramebuffer(glc.FRAMEBUFFER, sceneTarget.fbo);
    glc.viewport(0, 0, G.sceneW, G.sceneH);
    glc.enable(glc.BLEND);
    glc.blendFunc(glc.ONE, glc.ONE);
    glc.useProgram(progParticles);
    glc.bindVertexArray(vaoParticles);
    glc.bindBuffer(glc.ARRAY_BUFFER, vboParticles);
    glc.bufferSubData(glc.ARRAY_BUFFER, 0, particleData.subarray(0, pCount * 7));
    const pu = U.particles;
    if (pu.cam) glc.uniform2f(pu.cam, G.camX, 50);
    if (pu.viewH) glc.uniform1f(pu.viewH, VIEW_H);
    if (pu.aspect) glc.uniform1f(pu.aspect, G.aspect);
    if (pu.res) glc.uniform2f(pu.res, G.sceneW, G.sceneH);
    if (pu.shake) glc.uniform2f(pu.shake, G.shakeX, G.shakeY);
    glc.drawArrays(glc.POINTS, 0, pCount);
    glc.disable(glc.BLEND);
  }

  // bloom: bright extract
  glc.bindFramebuffer(glc.FRAMEBUFFER, bloomA.fbo);
  glc.viewport(0, 0, G.bloomW, G.bloomH);
  glc.useProgram(progBright);
  glc.bindVertexArray(vaoEmpty);
  glc.activeTexture(glc.TEXTURE0);
  glc.bindTexture(glc.TEXTURE_2D, sceneTarget.tex);
  if (U.bright.tex) glc.uniform1i(U.bright.tex, 0);
  glc.drawArrays(glc.TRIANGLES, 0, 3);

  // blur ping-pong (two iterations)
  glc.useProgram(progBlur);
  glc.bindVertexArray(vaoEmpty);
  for (let iter = 0; iter < 2; iter++) {
    // horizontal: bloomA -> bloomB
    glc.bindFramebuffer(glc.FRAMEBUFFER, bloomB.fbo);
    glc.viewport(0, 0, G.bloomW, G.bloomH);
    glc.activeTexture(glc.TEXTURE0);
    glc.bindTexture(glc.TEXTURE_2D, bloomA.tex);
    if (U.blur.tex) glc.uniform1i(U.blur.tex, 0);
    if (U.blur.dir) glc.uniform2f(U.blur.dir, 1 / G.bloomW, 0);
    glc.drawArrays(glc.TRIANGLES, 0, 3);
    // vertical: bloomB -> bloomA
    glc.bindFramebuffer(glc.FRAMEBUFFER, bloomA.fbo);
    glc.viewport(0, 0, G.bloomW, G.bloomH);
    glc.activeTexture(glc.TEXTURE0);
    glc.bindTexture(glc.TEXTURE_2D, bloomB.tex);
    if (U.blur.tex) glc.uniform1i(U.blur.tex, 0);
    if (U.blur.dir) glc.uniform2f(U.blur.dir, 0, 1 / G.bloomH);
    glc.drawArrays(glc.TRIANGLES, 0, 3);
  }

  // composite to screen
  glc.bindFramebuffer(glc.FRAMEBUFFER, null);
  glc.viewport(0, 0, el.gl.width, el.gl.height);
  glc.useProgram(progComposite);
  glc.bindVertexArray(vaoEmpty);
  glc.activeTexture(glc.TEXTURE0);
  glc.bindTexture(glc.TEXTURE_2D, sceneTarget.tex);
  glc.activeTexture(glc.TEXTURE1);
  glc.bindTexture(glc.TEXTURE_2D, bloomA.tex);
  const cu = U.composite;
  if (cu.scene) glc.uniform1i(cu.scene, 0);
  if (cu.bloom) glc.uniform1i(cu.bloom, 1);
  if (cu.res) glc.uniform2f(cu.res, el.gl.width, el.gl.height);
  if (cu.time) glc.uniform1f(cu.time, G.time);
  if (cu.beat) glc.uniform1f(cu.beat, G.beatPulse);
  if (cu.hurt) glc.uniform1f(cu.hurt, G.hurt);
  if (cu.flash) glc.uniform1f(cu.flash, G.flash);
  if (cu.dead) glc.uniform1f(cu.dead, G.deadFx);
  if (cu.win) glc.uniform1f(cu.win, G.winFx);
  if (cu.bloomStrength) glc.uniform1f(cu.bloomStrength, 0.85);
  if (cu.vignette) glc.uniform1f(cu.vignette, 0.55);
  glc.drawArrays(glc.TRIANGLES, 0, 3);
  glc.activeTexture(glc.TEXTURE0);

  // 2D overlay: floaters + ECG
  drawFx();
}

function drawFx(){
  const W = G.cssW, H = G.cssH;
  const dpr = G.dpr;
  fx.setTransform(dpr, 0, 0, dpr, 0, 0);
  fx.clearRect(0, 0, W, H);
  const uiScale = Math.max(0.78, Math.min(1.25, W / 1400));
  // floating texts
  for (const f of G.floaters) {
    const a = clamp((f.life / f.maxLife) * 1.6, 0, 1);
    const sx = (f.x - G.camX) / G.viewW * W + W / 2 + G.shakeX / G.viewW * W;
    const sy = H / 2 - (f.y - 50) / VIEW_H * H - G.shakeY / VIEW_H * H;
    fx.save();
    fx.globalAlpha = a;
    fx.font = '800 ' + Math.round(13 * uiScale) + 'px ui-monospace, Menlo, Consolas, monospace';
    fx.textAlign = 'center';
    fx.textBaseline = 'middle';
    fx.shadowColor = f.color;
    fx.shadowBlur = 14;
    fx.fillStyle = f.color;
    fx.fillText(f.text, sx, sy);
    fx.restore();
  }
  // ECG trace
  const state = G.state;
  const isDead = state === 'dead';
  const isWin = state === 'win';
  const isTitle = state === 'title' || state === 'howto';
  const alpha = isDead ? 0.72 : isWin ? 0.62 : isTitle ? 0.5 : 0.28;
  const bpm = isTitle ? 72 : (G.bpm || 96);
  const beatDur = 60 / bpm;
  const baseY = H - (isTitle ? 54 : 26) * uiScale;
  const amp = (isTitle ? 34 : 22) * uiScale;
  fx.save();
  fx.strokeStyle = isDead ? 'rgba(255,70,100,' + alpha + ')' : isWin ? 'rgba(255,209,102,' + alpha + ')' : 'rgba(255,46,99,' + alpha + ')';
  fx.lineWidth = Math.max(1.2, 1.6 * uiScale);
  fx.shadowColor = isDead ? 'rgba(255,46,99,0.8)' : isWin ? 'rgba(255,209,102,0.8)' : 'rgba(255,46,99,0.7)';
  fx.shadowBlur = 10;
  fx.beginPath();
  const step = 2;
  const windowSec = 2.4;
  for (let x = 0; x <= W; x += step) {
    let v = 0;
    if (!isDead) {
      const t = G.time - ((W - x) / W) * windowSec;
      const ph = ((t % beatDur) + beatDur) % beatDur / beatDur;
      const d0 = Math.min(ph, 1 - ph);
      v = 1.0 * Math.exp(-Math.pow(d0 / 0.026, 2))
        - 0.22 * Math.exp(-Math.pow((ph - 0.955) / 0.02, 2))
        - 0.28 * Math.exp(-Math.pow((ph - 0.045) / 0.024, 2))
        + 0.14 * Math.exp(-Math.pow((ph - 0.78) / 0.04, 2))
        + 0.2 * Math.exp(-Math.pow((ph - 0.22) / 0.06, 2));
      if (isWin) v *= 1.15;
    } else {
      v = Math.sin(x * 0.08 + G.time * 9) * 0.012;
    }
    const y = baseY - v * amp;
    if (x === 0) fx.moveTo(x, y); else fx.lineTo(x, y);
  }
  fx.stroke();
  fx.restore();
}

/* ---------------- Main loop ---------------- */
function frame(now){
  requestAnimationFrame(frame);
  let rawDt = (now - G.lastTime) / 1000;
  G.lastTime = now;
  if (!isFinite(rawDt) || rawDt <= 0) rawDt = 0.001;
  G.fps = G.fps * 0.94 + (1 / rawDt) * 0.06;
  let dt = Math.min(rawDt, 0.05);
  G.frameCount++;
  update(dt);
  render();
}

/* ---------------- Wiring ---------------- */
function wireEvents(){
  el.btnStory.addEventListener('click', () => { audio.init(); startStory(); });
  el.btnEndless.addEventListener('click', () => { audio.init(); startEndless(); });
  el.btnHow.addEventListener('click', () => { audio.init(); audio.sfxUI(); showHowTo(); });
  el.btnHowClose.addEventListener('click', () => { audio.sfxUI(); closeHowTo(); });
  el.btnResume.addEventListener('click', () => { audio.sfxUI(); resumeGame(); });
  el.btnRestart.addEventListener('click', () => { audio.sfxUI(); restartFromPause(); });
  el.btnQuit.addEventListener('click', () => { audio.sfxUI(); quitToTitle(); });
  el.btnRetry.addEventListener('click', () => { audio.sfxUI(); retry(); });
  el.btnMenuDead.addEventListener('click', () => { audio.sfxUI(); quitToTitle(); });
  el.btnShareDead.addEventListener('click', () => { audio.sfxUI(); downloadShareCard(); });
  el.btnCopyDead.addEventListener('click', () => { audio.sfxUI(); copyResult(); });
  el.btnAgain.addEventListener('click', () => { audio.sfxUI(); startStory(); });
  el.btnEndlessFromWin.addEventListener('click', () => { audio.sfxUI(); startEndless(); });
  el.btnShareWin.addEventListener('click', () => { audio.sfxUI(); downloadShareCard(); });
  el.btnCopyWin.addEventListener('click', () => { audio.sfxUI(); copyResult(); });
  el.btnMenuWin.addEventListener('click', () => { audio.sfxUI(); quitToTitle(); });
  el.pauseBtn.addEventListener('click', () => { audio.sfxUI(); pauseGame(); });
  el.muteBtn.addEventListener('click', () => { audio.sfxUI(); toggleMute(); });
  el.mobileSurge.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    audio.init();
    triggerSurge();
  });
  el.actcard.addEventListener('click', () => { audio.sfxUI(); skipActCard(); });
  el.title.addEventListener('pointerdown', () => { ensureTitleAudio(); });
  window.addEventListener('pointerdown', () => { if (G.state === 'title' || G.state === 'howto') ensureTitleAudio(); }, { passive: true });
  el.gl.addEventListener('pointerdown', onPointerDown, { passive: false });
  window.addEventListener('pointermove', onPointerMove, { passive: false });
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerUp);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', () => setTimeout(resize, 120));
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && (G.state === 'play' || G.state === 'finale')) pauseGame();
  });
  el.gl.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    showToast('GRAPHICS CONTEXT LOST — RELOAD TO CONTINUE', 4000);
  });
}

/* ---------------- Boot ---------------- */
function boot(){
  G.touch = ('ontouchstart' in window) || navigator.maxTouchPoints > 0 || window.matchMedia('(pointer: coarse)').matches;
  G.isMobile = G.touch || window.innerWidth < 760;
  G.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (G.touch) document.body.classList.add('touch');
  loadBest();
  resize();
  wireEvents();
  setupAttract();
  G.lastTime = performance.now();
  requestAnimationFrame(frame);
}

/* ---------------- Debug / test API ---------------- */
window.__LASTBEAT = {
  get state(){ return G.state; },
  get mode(){ return G.mode; },
  get act(){ return G.act; },
  get score(){ return Math.round(G.player.score); },
  get oxygen(){ return G.player.oxygen; },
  get combo(){ return G.player.combo; },
  get mult(){ return G.player.mult; },
  get camX(){ return G.camX; },
  get fps(){ return G.fps; },
  get finale(){ return { active: G.finale.active, hits: G.finale.hits, misses: G.finale.misses, hit: G.finale.hit.slice(), missed: G.finale.missed.slice(), done: G.finale.done }; },
  get result(){ return G.result; },
  get best(){ return { ...G.best }; },
  get audio(){ return { ctx: audio.ctx ? audio.ctx.state : 'none', muted: audio.muted, running: audio.running, paused: audio.paused, bpm: audio.bpm, intensity: audio.intensity, volume: audio.volume }; },
  startStory, startEndless, pauseGame, resumeGame, triggerSurge, retry, quitToTitle,
  debug: {
    skipToFinale(){
      if (G.mode === 'story' && G.state === 'play') {
        G.act = 2; G.vessel = actVessel(2); G.camX = ACTS[2].end - 8;
        G.speed = ACTS[2].speed; G.bpm = ACTS[2].bpm; G.drain = ACTS[2].drain;
        G.player.pxOff = -0.22 * G.viewW; G.player.y = vesselY(G.camX + G.player.pxOff);
        G.player.iframe = 2; G.beatTime = 0; audio.startMusic(G.bpm, 0.9);
      }
    },
    forceAct(n){
      if (G.mode === 'story' && G.state === 'play') {
        G.act = n; G.vessel = actVessel(n); G.camX = ACTS[n].start;
        G.speed = ACTS[n].speed; G.bpm = ACTS[n].bpm; G.drain = ACTS[n].drain;
        G.player.pxOff = -0.22 * G.viewW; G.player.y = vesselY(G.camX + G.player.pxOff);
        G.player.iframe = 2; G.beatTime = 0; G.prevPlayerX = G.player.x;
        setActLabel('ACT ' + ['I','II','III'][n] + ' — ' + ACTS[n].name);
        audio.startMusic(G.bpm, ACTS[n].intensity);
      }
    },
    skipActCard(){ if (G.state === 'actcard') { G.actCard.lock = 0; beginAct(G.actCard.pending); } },
    win(){ if (G.state === 'play' || G.state === 'finale') { G.player.oxygen = Math.max(G.player.oxygen, 50); winRun(); } },
    die(){ if (G.state === 'play' || G.state === 'finale') die('DEBUG — the heart needed one more beat.'); },
    setOxygen(v){ G.player.oxygen = v; },
    setScore(v){ G.player.score = v; },
    setCombo(v){ G.player.combo = v; G.player.bestCombo = Math.max(G.player.bestCombo, v); G.player.mult = 1 + Math.min(9, Math.floor(v / 5) * 0.5); },
    showResultOverlay(){ if (G.result) { G.overlayDelay = 0; showResultOverlay(); } },
    getPlayer(){ return { x: G.player.x, y: G.player.y, pxOff: G.player.pxOff, oxygen: G.player.oxygen, score: G.player.score }; },
    getCounts(){ return { orbs: G.orbs.length, hazards: G.hazards.length, gates: G.gates.length, particles: G.particles.length }; },
    getState(){ return { state:G.state, mode:G.mode, time:G.time, runTime:G.runTime, beatTime:G.beatTime, beatPhase:G.beatPhase, beatPulse:G.beatPulse, camX:G.camX, speed:G.speed, hitStop:G.hitStop, overlayDelay:G.overlayDelay, frameCount:G.frameCount, fps:G.fps, act:G.act, actCard:{...G.actCard}, player:{ x:G.player.x, y:G.player.y, pxOff:G.player.pxOff, oxygen:G.player.oxygen, score:G.player.score, combo:G.player.combo, mult:G.player.mult, iframe:G.player.iframe, surge:G.player.surge, surgeCooldown:G.player.surgeCooldown, wallScrape:G.player.wallScrape } }; }
  }
};

boot();
})();
