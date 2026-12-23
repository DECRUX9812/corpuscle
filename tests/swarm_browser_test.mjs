#!/usr/bin/env node
// Headless end-to-end QA for CORPUSCLE: SWARM (single offline file swarm.html at repo root).
// Covers: offline load + HDR/GPU info, attract mode & rAF, Start -> play & breach spawn,
// real mouse aim/hold/seal, wrong-target gating, full 5-wave auto-play -> win overlay,
// lose path -> EXSANGUINATED, pause/resume/mute/New Drop/Play Again/seed info,
// mobile layout at 390x844.
//
//   export PLAYWRIGHT_CORE=/path/to/playwright-core/index.mjs CHROME=/path/to/chrome
//   node tests/swarm_browser_test.mjs
//
// Env: SOFTWARE=1 -> SwiftShader (lower FPS gate). REQUIRE_FPS_PLAY=<n> optional extra gate.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PAGE_URL = 'file://' + path.join(ROOT, 'swarm.html');

const pwSpec = process.env.PLAYWRIGHT_CORE || 'playwright-core';
const { chromium } = await import(pwSpec.startsWith('/') || pwSpec.startsWith('.') ? pathToFileURL(path.resolve(pwSpec)).href : pwSpec);

function findChrome() {
  const cands = [process.env.CHROME, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'].filter(Boolean);
  for (const c of cands) if (fs.existsSync(c)) return c;
  const pwRoot = path.join(os.homedir(), '.cache', 'ms-playwright');
  if (fs.existsSync(pwRoot)) {
    for (const d of fs.readdirSync(pwRoot).sort().reverse()) {
      for (const sub of ['chrome-linux64/chrome', 'chrome-linux/chrome']) {
        const c = path.join(pwRoot, d, sub);
        if (fs.existsSync(c)) return c;
      }
    }
  }
  throw new Error('No Chrome/Chromium found. Set CHROME=/path/to/chrome.');
}

const software = !!process.env.SOFTWARE;
const glArgs = software
  ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
  : ['--use-gl=angle', '--use-angle=vulkan', '--enable-features=Vulkan', '--enable-gpu'];
const browser = await chromium.launch({
  executablePath: findChrome(),
  headless: true,
  args: ['--no-sandbox', '--ignore-gpu-blocklist', ...glArgs],
});

const results = [];
let failed = 0;
async function check(name, fn) {
  try { await fn(); results.push({ name, ok: true }); console.log('  ok  ' + name); }
  catch (e) { failed++; results.push({ name, ok: false, error: e }); console.error('FAIL  ' + name + '\n      ' + (e && e.message ? e.message : e)); }
}

const fmtInt = (n) => String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const fmtHex = (seed) => '0x' + (seed >>> 0).toString(16).toUpperCase().padStart(8, '0');
const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();

function watch(page, bucket) {
  page.on('console', (m) => { if (m.type() === 'error') bucket.consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => bucket.pageErrors.push(String((e && e.stack) || e)));
  page.on('request', (r) => bucket.requests.push(r.url()));
  page.on('dialog', async (d) => { await d.dismiss(); });
}

const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
const mainNet = { consoleErrors: [], pageErrors: [], requests: [] };
watch(page, mainNet);

// plain load: default seed, no query/hash
await page.goto(PAGE_URL);
await page.waitForFunction(() => window.__swarm && window.__swarm.state().ready === true && window.__swarm.state().screen === 'start', null, { timeout: 15000 });

const S = () => page.evaluate(() => window.__swarm.state());
const G = () => page.evaluate(() => window.__swarm.game());
const B = () => page.evaluate(() => window.__swarm.breaches());

async function measureRaf(ms) {
  return await page.evaluate((dur) => new Promise((resolve) => {
    let n = 0, first = 0, last = 0, maxGap = 0;
    function tick(t) {
      if (!first) first = t;
      if (last) maxGap = Math.max(maxGap, t - last);
      last = t; n++;
      if (t - first < dur) requestAnimationFrame(tick);
      else resolve({ frames: n, seconds: (last - first) / 1000, fps: (n - 1) / ((last - first) / 1000), maxGap });
    }
    requestAnimationFrame(tick);
  }), ms);
}
async function measureRafStable(ms, label) {
  let r = await measureRaf(ms);
  console.log(`      ${label} rAF: ${r.fps.toFixed(2)} fps over ${r.seconds.toFixed(2)}s (${r.frames} frames, max gap ${r.maxGap.toFixed(1)}ms)`);
  if (!software && r.fps < 55) {
    // one retry after further settle in case the window caught a transient hitch / warm-up
    await page.waitForTimeout(700);
    const r2 = await measureRaf(ms);
    console.log(`      ${label} rAF (retry): ${r2.fps.toFixed(2)} fps over ${r2.seconds.toFixed(2)}s (${r2.frames} frames, max gap ${r2.maxGap.toFixed(1)}ms)`);
    if (r2.fps > r.fps) r = r2;
  }
  return r;
}

let attractFps = 0, playFps = 0;
let rendererString = '';
let winGame = null, winSeed = 0;

/* ══════════════════════════════════════════════════════════════════════════ */
await check('loads offline via file:// — no console/page errors, no extra network, HDR + real GPU', async () => {
  const info = await page.evaluate(() => {
    const st = window.__swarm.state();
    const canvas = document.getElementById('swarm-canvas');
    const gl = canvas.getContext('webgl2');
    const ext = gl && gl.getExtension('WEBGL_debug_renderer_info');
    const glRenderer = gl ? (ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)) : null;
    const glVendor = gl ? (ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR)) : null;
    const rect = canvas.getBoundingClientRect();
    return {
      title: document.title,
      fatalHidden: document.getElementById('fatal').hidden,
      bootHidden: document.getElementById('boot').hidden,
      bodyScreen: document.body.dataset.screen,
      ready: st.ready, screen: st.screen, error: st.error,
      rendererOk: st.rendererOk, rendererInfo: st.rendererInfo,
      glRenderer, glVendor, canvas: { w: canvas.width, h: canvas.height, cw: rect.width, ch: rect.height },
      seed: st.seed, hash: st.hash,
      readout: document.getElementById('seed-readout').textContent,
    };
  });
  assert.match(info.title, /CORPUSCLE: SWARM/);
  assert.equal(info.fatalHidden, true);
  assert.equal(info.bootHidden, true);
  assert.equal(info.ready, true, 'window.__swarm not ready');
  assert.equal(info.screen, 'start');
  assert.equal(info.bodyScreen, 'start');
  assert.equal(info.error, null);
  assert.equal(info.rendererOk, true);
  assert.ok(info.rendererInfo, 'renderer info missing');
  assert.equal(info.rendererInfo.hdr, true, 'HDR not active: ' + JSON.stringify(info.rendererInfo));
  rendererString = info.rendererInfo.renderer || info.glRenderer || '';
  assert.ok(rendererString && rendererString !== 'unknown', 'no GPU renderer string');
  assert.ok(info.glRenderer && info.glRenderer.length > 0, 'no WEBGL_debug_renderer_info renderer');
  if (!software) assert.ok(!/swiftshader|llvmpipe|software/i.test(info.glRenderer), 'GPU run reported software renderer: ' + info.glRenderer);
  assert.ok(info.canvas.w > 0 && info.canvas.h > 0, 'canvas drawing buffer empty');
  assert.deepEqual([...new Set(mainNet.requests)], [PAGE_URL]);
  assert.deepEqual(mainNet.consoleErrors, []);
  assert.deepEqual(mainNet.pageErrors, []);
  // default seed info: readout + hash synced
  assert.ok(info.seed > 0, 'default seed should be non-zero');
  assert.equal(info.readout, fmtHex(info.seed));
  assert.equal(info.hash, '#seed=' + info.seed);
  console.log(`      renderer: ${info.rendererInfo.renderer} | hdr=${info.rendererInfo.hdr} software=${info.rendererInfo.software} | seed=${info.readout} | canvas=${info.canvas.w}x${info.canvas.h}`);
});

await check('attract mode: title visible, no breaches, game buffer frozen, rAF ~60 after settle', async () => {
  const dom = await page.evaluate(() => {
    const ss = document.getElementById('start-screen');
    const r = ss.getBoundingClientRect();
    return {
      startHidden: ss.hidden, hudHidden: document.getElementById('hud').hidden, reticleHidden: document.getElementById('reticle').hidden,
      startRect: { w: r.width, h: r.height }, titleText: document.querySelector('.title-lockup').textContent.replace(/\s+/g, ' ').trim(),
      lead: document.querySelector('.t-lead').textContent,
      startBtn: document.getElementById('btn-start').textContent.replace(/\s+/g, ' ').trim(),
      fatalHidden: document.getElementById('fatal').hidden,
    };
  });
  assert.equal(dom.startHidden, false);
  assert.equal(dom.hudHidden, true);
  assert.equal(dom.reticleHidden, true);
  assert.ok(dom.startRect.w > 100 && dom.startRect.h > 100);
  assert.match(dom.titleText, /CORPUSCLE/); assert.match(dom.titleText, /SWARM/);
  assert.match(dom.lead, /written in Blood/i);
  assert.match(dom.startBtn, /START/);
  assert.equal(dom.fatalHidden, true);

  const a = await page.evaluate(() => ({ g: window.__swarm.game(), b: window.__swarm.breaches(), st: window.__swarm.state() }));
  assert.equal(a.g[0], 0); assert.equal(a.g[1], 1); assert.equal(a.g[5], 100); assert.equal(a.g[7], 0); assert.equal(a.g[8], 0);
  assert.ok(a.b.every((x) => x.state === 0), 'breach should be inactive in attract: ' + JSON.stringify(a.b.map((x) => x.state)));
  await page.waitForTimeout(500);
  const b = await page.evaluate(() => ({ g: window.__swarm.game(), b: window.__swarm.breaches(), st: window.__swarm.state() }));
  assert.deepEqual(b.g, a.g, 'game buffer changed during attract mode');
  assert.ok(b.b.every((x) => x.state === 0), 'breach spawned during attract mode');
  assert.ok(b.st.step > a.st.step, 'attract loop is not stepping');
  assert.equal(b.st.mode, 1);

  // settle 1.5 s then measure rAF
  await page.waitForTimeout(1500);
  const r = await measureRafStable(2000, 'attract');
  attractFps = r.fps;
  assert.ok(r.frames > 10, 'rAF not running in attract');
  if (software) assert.ok(r.fps > 8, 'fps too low even for software: ' + r.fps.toFixed(1));
  else assert.ok(r.fps >= 55, `attract fps ${r.fps.toFixed(1)} below 55`);
});

/* ══════════════════════════════════════════════════════════════════════════ */
let firstBreachIdx = -1;
await check('Start button -> playing; first breach spawns ~1 s, blood drops, HUD updates', async () => {
  const t0 = Date.now();
  await page.click('#btn-start');
  await page.waitForFunction(() => {
    const s = window.__swarm.state();
    return s.screen === 'playing' && document.body.dataset.screen === 'playing' && document.getElementById('hud').hidden === false;
  }, null, { timeout: 3000 });
  assert.equal(await page.evaluate(() => document.getElementById('start-screen').hidden), true);
  assert.equal(await page.evaluate(() => document.getElementById('reticle').hidden), false);

  await page.waitForFunction(() => {
    const g = window.__swarm.game();
    return (g[8] | 0) >= 1;
  }, null, { timeout: 4000, polling: 'raf' });
  const spawnWallMs = Date.now() - t0;
  const snap = await page.evaluate(() => ({ g: window.__swarm.game(), b: window.__swarm.breaches(), st: window.__swarm.state() }));
  firstBreachIdx = snap.b.find((x) => x.state === 1).index;
  console.log(`      first breach: wall=${spawnWallMs} ms after click, sim elapsed=${snap.g[6].toFixed(2)}s, waveClock=${snap.g[9].toFixed(2)}s, idx=${firstBreachIdx}`);
  assert.ok(spawnWallMs > 600 && spawnWallMs < 3000, `first breach wall time ${spawnWallMs}ms not ~1s`);
  assert.ok(snap.g[6] >= 0.85 && snap.g[6] <= 2.2, `first breach sim elapsed ${snap.g[6]} not ~1s`);
  assert.equal(snap.g[1], 1);
  assert.equal(snap.g[0], 0);
  assert.equal(snap.st.mode, 0);

  // let it leak, then HUD must reflect wave 1, blood < 100, breaches >= 1
  await page.waitForTimeout(900);
  await page.waitForFunction(() => {
    const g = window.__swarm.game();
    const num = parseInt(document.getElementById('blood-num').textContent, 10);
    const br = parseInt(document.getElementById('breach-num').textContent, 10);
    return g[5] < 99.5 && num < 100 && br >= 1 && document.getElementById('hud-wave').textContent === '1';
  }, null, { timeout: 2500, polling: 'raf' });
  const st = await S();
  const g = await G();
  const dom = await page.evaluate(() => ({
    wave: document.getElementById('hud-wave').textContent,
    blood: document.getElementById('blood-num').textContent,
    bar: document.getElementById('blood-bar').getAttribute('aria-valuenow'),
    breaches: document.getElementById('breach-num').textContent,
    breachSub: document.getElementById('breach-sub').textContent,
    score: document.getElementById('hud-score').textContent,
  }));
  assert.equal(g[1], 1); assert.equal(dom.wave, '1');
  assert.ok(g[5] < 99.5 && Number(dom.blood) < 100, `blood did not drop: game=${g[5]} dom=${dom.blood}`);
  assert.ok(g[8] >= 1 && Number(dom.breaches) >= 1, `breaches not shown: game=${g[8]} dom=${dom.breaches}`);
  assert.equal(dom.bar, dom.blood);
  assert.equal(dom.score, '0');
  assert.ok(st.hud && st.hud.wave === '1' && Number(st.hud.blood) === Number(dom.blood));
  console.log(`      HUD: wave=${dom.wave} blood=${dom.blood}% breaches=${dom.breaches} (${dom.breachSub}) game blood=${g[5].toFixed(2)}`);
});

await check('play rAF at display rate', async () => {
  const r = await measureRafStable(1500, 'play');
  playFps = r.fps;
  assert.ok(r.frames > 8, 'rAF not running while playing');
  if (software) assert.ok(r.fps > 6, 'fps too low even for software: ' + r.fps.toFixed(1));
  else assert.ok(r.fps >= 55, `play fps ${r.fps.toFixed(1)} below 55`);
  if (process.env.REQUIRE_FPS_PLAY && !software) assert.ok(r.fps >= Number(process.env.REQUIRE_FPS_PLAY), `play fps below ${process.env.REQUIRE_FPS_PLAY}`);
});

/* ══════════════════════════════════════════════════════════════════════════ */
let sealedIdx = -1;
await check('real pointer aim + hold seals an active breach (clot 1, state 2, score up, popup)', async () => {
  const target = await page.evaluate(() => {
    const Sw = window.__swarm;
    Sw.renderOnce();
    const br = Sw.breaches();
    const active = br.filter((b) => b.state === 1);
    for (const b of active) {
      const p = Sw.projectPx(b.x, b.y, b.z);
      if (!p) continue;
      if (p.x < 30 || p.x > innerWidth - 30 || p.y < 30 || p.y > innerHeight - 30) continue;
      const el = document.elementFromPoint(p.x, p.y);
      if (el && el.closest && el.closest('button, a, input, select, textarea, [role="button"]')) continue;
      return { idx: b.index, x: p.x, y: p.y, px: Sw.projectPx(b.x, b.y, b.z) };
    }
    return null;
  });
  assert.ok(target, 'no active clickable breach found');
  sealedIdx = target.idx;
  winSeed = (await S()).seed;
  const before = await page.evaluate(() => ({ g: window.__swarm.game(), st: window.__swarm.state() }));
  const scoreBefore = before.g[2], sealedBefore = before.g[7] | 0;

  // real mouse: move, down, hold
  await page.mouse.move(target.x - 4, target.y - 4);
  await page.mouse.move(target.x, target.y);
  await page.mouse.down();
  await page.waitForFunction((idx) => {
    const st = window.__swarm.state();
    return st.hold === 1 && st.focus === idx;
  }, sealedIdx, { timeout: 2000, polling: 'raf' });
  await page.waitForFunction(() => {
    const st = window.__swarm.state();
    return st.hold === 1 && st.reticle.state === 'sealing';
  }, null, { timeout: 2000, polling: 'raf' });
  const mid = await page.evaluate((idx) => {
    const b = window.__swarm.breaches()[idx];
    const st = window.__swarm.state();
    const ret = document.getElementById('reticle');
    return { clot: b.clot, state: b.state, focus: st.focus, retState: st.reticle.state, label: st.reticle.label, fill: ret.style.getPropertyValue('--fill'), hold: st.hold };
  }, sealedIdx);
  assert.equal(mid.focus, sealedIdx);
  assert.equal(mid.retState, 'sealing');
  assert.equal(mid.hold, 1);
  assert.match(mid.label, /^SEALING \d+%$/);

  // wait until the real hold seals it
  await page.waitForFunction((idx) => {
    const br = window.__swarm.breaches()[idx];
    return br.state === 2 || br.clot >= 1;
  }, sealedIdx, { timeout: 8000, polling: 'raf' });
  await page.waitForFunction(() => document.querySelectorAll('#popups .pop.seal').length > 0, null, { timeout: 1500, polling: 'raf' });
  const after = await page.evaluate((idx) => {
    const Sw = window.__swarm;
    const b = Sw.breaches()[idx];
    const g = Sw.game();
    const st = Sw.state();
    const pops = [...document.querySelectorAll('#popups .pop.seal')].map((e) => e.textContent.replace(/\s+/g, ' ').trim());
    return {
      b: { state: b.state, clot: b.clot, leak: b.leak },
      g, st, pops,
      domScore: document.getElementById('hud-score').textContent,
      domCombo: document.getElementById('hud-combo').textContent,
      retLabel: st.reticle.label, retState: st.reticle.state,
    };
  }, sealedIdx);
  console.log(`      sealed idx=${sealedIdx}: clot=${after.b.clot} state=${after.b.state} score ${scoreBefore}->${after.g[2]} pops=${JSON.stringify(after.pops)}`);
  assert.equal(after.b.state, 2, 'breach not sealed');
  assert.ok(after.b.clot >= 0.999, 'clot not 1: ' + after.b.clot);
  assert.equal(after.b.leak, 0, 'sealed breach still leaking');
  assert.ok(after.g[2] > scoreBefore, `score did not rise: ${scoreBefore} -> ${after.g[2]}`);
  assert.equal(after.g[7] | 0, sealedBefore + 1, 'sealedTotal did not increment');
  assert.ok(after.st.focus === 7 || after.st.focus === sealedIdx, 'unexpected focus after seal: ' + after.st.focus);
  assert.equal(after.domScore, fmtInt(after.g[2]));
  assert.ok(after.pops.length > 0 && after.pops.some((t) => /SEALED/.test(t)), 'seal popup missing: ' + JSON.stringify(after.pops));

  await page.mouse.up();
  await page.waitForFunction(() => window.__swarm.state().hold === 0, null, { timeout: 1000, polling: 'raf' });
  const rel = await S();
  assert.equal(rel.hold, 0);
  assert.equal(rel.screen, 'playing');
  winSeed = rel.seed;
});

/* ══════════════════════════════════════════════════════════════════════════ */
await check('wrong-target gating: holding far from any breach fills nothing', async () => {
  const far = await page.evaluate(() => {
    const Sw = window.__swarm;
    Sw.renderOnce();
    const br = Sw.breaches();
    const rad = Sw.focus().radius;
    const activePts = br.filter((b) => b.state === 1).map((b) => Sw.projectPx(b.x, b.y, b.z)).filter(Boolean);
    let best = null, bestD = -1;
    for (let y = 140; y <= innerHeight - 140; y += 60) {
      for (let x = 80; x <= innerWidth - 80; x += 60) {
        const el = document.elementFromPoint(x, y);
        if (el && el.closest && el.closest('button, a, input, select, textarea, [role="button"]')) continue;
        let d = Infinity;
        for (const p of activePts) d = Math.min(d, Math.hypot(p.x - x, p.y - y));
        if (activePts.length === 0) d = 9999;
        if (d > bestD) { bestD = d; best = { x, y, d }; }
      }
    }
    return { ...best, rad, active: br.filter((b) => b.state === 1).length };
  });
  assert.ok(far && far.x != null, 'no safe far point found');
  assert.ok(far.active > 0, 'no active breaches to gate against');
  assert.ok(far.d > far.rad * 1.5, `far point only ${far.d.toFixed(0)}px from breach (radius ${far.rad})`);

  const s0 = await page.evaluate(() => ({ b: window.__swarm.breaches(), g: window.__swarm.game() }));
  await page.mouse.move(far.x, far.y);
  await page.mouse.down();
  await page.waitForFunction(() => {
    const st = window.__swarm.state();
    return st.hold === 1 && st.focus === 7;
  }, null, { timeout: 2000, polling: 'raf' });
  await page.waitForTimeout(650);
  const s1 = await page.evaluate(() => ({ b: window.__swarm.breaches(), g: window.__swarm.game(), st: window.__swarm.state(), focus: window.__swarm.focus() }));
  assert.equal(s1.st.focus, 7, 'focus snapped to a breach while far away: ' + JSON.stringify(s1.focus));
  assert.equal(s1.st.hold, 1);
  for (const b of s1.b) if (b.state === 1) assert.ok(b.clot < 1e-6, `breach ${b.index} filled while holding far away: clot=${b.clot}`);
  for (const b0 of s0.b) if (b0.state === 1) {
    const b1 = s1.b[b0.index];
    assert.equal(b1.state, 1, 'breach state changed while holding far away');
    assert.ok(Math.abs(b1.clot - b0.clot) < 1e-6, `breach ${b0.index} clot moved ${b0.clot} -> ${b1.clot}`);
  }
  assert.equal(s1.g[7], s0.g[7], 'sealedTotal changed while holding far away');
  assert.equal(s1.g[2], s0.g[2], 'score changed while holding far away');
  await page.mouse.up();
  await page.waitForFunction(() => window.__swarm.state().hold === 0, null, { timeout: 1000, polling: 'raf' });

  // deterministic debug path too: hold=1 focus=7, and hold=1 focus=<sealed breach>
  const det = await page.evaluate((sealed) => {
    const Sw = window.__swarm;
    const start = { b: Sw.breaches(), g: Sw.game() };
    const r1 = Sw.stepPlay(90, { hold: true, focus: 7, render: false });
    const mid = { b: Sw.breaches(), g: Sw.game() };
    const r2 = Sw.stepPlay(90, { hold: true, focus: sealed, render: false });
    const end = { b: Sw.breaches(), g: Sw.game() };
    return { start, mid, end, r1: r1.ok, r2: r2.ok };
  }, sealedIdx);
  assert.equal(det.r1, true); assert.equal(det.r2, true);
  for (const b of det.end.b) if (b.state === 1) assert.ok(b.clot < 1e-6, `breach ${b.index} filled with focus=7/sealed: ${b.clot}`);
  assert.equal(det.end.g[7], det.start.g[7], 'sealedTotal changed in gated stepPlay');

  // ensure still playing (not accidentally ended)
  const st = await S();
  assert.equal(st.screen, 'playing');
  console.log(`      far point (${far.x},${far.y}) d=${far.d.toFixed(0)}px rad=${far.rad}; all bleeding clots still 0`);
});

/* ══════════════════════════════════════════════════════════════════════════ */
await check('full auto-play through 5 waves -> win overlay HEMOSTASIS ACHIEVED', async () => {
  winSeed = (await S()).seed;
  const res = await page.evaluate(() => {
    const Sw = window.__swarm;
    const t0 = performance.now();
    let steps = 0, lastScreen = Sw.state().screen;
    const maxSteps = 60 * 150;
    while (steps < maxSteps) {
      if (Sw.state().screen !== 'playing') break;
      const br = Sw.breaches();
      let idx = 7;
      for (let i = 0; i < br.length; i++) if (br[i].state === 1) { idx = i; break; }
      const r = Sw.stepPlay(1, { hold: idx < 7, focus: idx, render: false });
      steps++;
      lastScreen = r.screen || Sw.state().screen;
      if (lastScreen !== 'playing') break;
      const g = Sw.game();
      if ((g[0] | 0) !== 0) break;
    }
    Sw.renderOnce();
    const g = Sw.game();
    const b = Sw.breaches();
    return {
      steps, ms: performance.now() - t0, game: g, screen: Sw.state().screen, lastScreen,
      breachStates: b.map((x) => x.state), active: b.filter((x) => x.state === 1).length,
    };
  });
  winGame = res.game;
  console.log(`      auto-play: ${res.steps} steps, sim ${res.game[6].toFixed(1)}s, ${(res.ms / 1000).toFixed(1)}s wall; score=${res.game[2]} blood=${res.game[5].toFixed(1)}% maxCombo=${res.game[12]} sealed=${res.game[7]} phase=${res.game[0]} screen=${res.screen}`);
  assert.equal(res.game[0], 1, 'auto-play did not win (phase != 1) after ' + res.steps + ' steps; wave=' + res.game[1] + ' blood=' + res.game[5]);
  assert.equal(res.screen, 'won', 'screen should switch to won when phase becomes 1: ' + res.screen);
  assert.equal(res.game[1], 5);
  assert.equal(res.game[11] | 0, 2, 'waveState should be 2');
  assert.equal(res.game[7] | 0, 18, 'sealedTotal should be 18');
  assert.ok(res.game[2] > 0, 'score should be > 0');
  assert.ok(res.game[5] > 0, 'blood should remain > 0');
  assert.ok(res.game[12] >= 2, 'max combo should be >= 2 with consecutive seals: ' + res.game[12]);
  assert.equal(res.active, 0, 'no breach should still be bleeding after win');
  assert.ok(res.breachStates.every((s) => s !== 1), 'some breach still state 1: ' + JSON.stringify(res.breachStates));

  // delayed win overlay (endRun delay 780ms)
  await page.waitForFunction(() => {
    const w = document.getElementById('win-screen');
    return !w.hidden && document.body.dataset.screen === 'won';
  }, null, { timeout: 3000 });
  await page.waitForTimeout(150);
  const dom = await page.evaluate(() => ({
    winHidden: document.getElementById('win-screen').hidden,
    loseHidden: document.getElementById('lose-screen').hidden,
    hudHidden: document.getElementById('hud').hidden,
    winTitle: document.getElementById('win-title').textContent.replace(/\s+/g, ' ').trim(),
    winScore: document.getElementById('win-score').textContent,
    winBlood: document.getElementById('win-blood').textContent,
    winCombo: document.getElementById('win-combo').textContent,
    winTime: document.getElementById('win-time').textContent,
    btnAgain: document.getElementById('btn-again').textContent.replace(/\s+/g, ' ').trim(),
    btnNew: document.getElementById('btn-win-new').textContent.replace(/\s+/g, ' ').trim(),
    fatalHidden: document.getElementById('fatal').hidden,
    game: window.__swarm.game(),
    state: window.__swarm.state(),
  }));
  assert.equal(dom.winHidden, false, 'win overlay not visible');
  assert.equal(dom.loseHidden, true);
  assert.equal(dom.hudHidden, true);
  assert.equal(norm(dom.winTitle), 'HEMOSTASIS ACHIEVED');
  assert.equal(dom.winScore, fmtInt(dom.game[2]), `win score DOM ${dom.winScore} != game ${dom.game[2]}`);
  assert.equal(dom.winCombo, '×' + (dom.game[12] | 0));
  assert.equal(dom.winBlood, Math.round(dom.game[5]) + '%');
  assert.match(dom.winTime, /^\d+:\d{2}$/);
  assert.match(dom.btnAgain, /PLAY AGAIN/);
  assert.match(dom.btnNew, /NEW DROP/);
  assert.equal(dom.fatalHidden, true);
  assert.equal(dom.state.phase, 1);
  assert.equal(dom.state.screen, 'won');
  // final stats against the game buffer
  const elapsed = dom.game[6];
  const mm = Math.floor(elapsed / 60), ss = Math.floor(elapsed % 60);
  assert.equal(dom.winTime, mm + ':' + (ss < 10 ? '0' : '') + ss);
  assert.equal(dom.state.seed, winSeed, `win should keep the same seed (${dom.state.seed} vs ${winSeed})`);
  console.log(`      WIN overlay: "${dom.winTitle}" score=${dom.winScore} blood=${dom.winBlood} maxCombo=${dom.winCombo} time=${dom.winTime} sealed=${dom.game[7]} phase=${dom.game[0]}`);
});

/* ══════════════════════════════════════════════════════════════════════════ */
await check('Play Again increments seed + syncs hash/readout; New Drop randomizes; pause/resume/mute work', async () => {
  const before = await S();
  await page.click('#btn-again');
  await page.waitForFunction(() => window.__swarm.state().screen === 'playing' && window.__swarm.game()[0] === 0, null, { timeout: 2000 });
  const afterAgain = await page.evaluate(() => ({
    st: window.__swarm.state(),
    score: document.getElementById('hud-score').textContent,
    wave: document.getElementById('hud-wave').textContent,
    readout: document.getElementById('seed-readout').textContent,
    bodyScreen: document.body.dataset.screen,
  }));
  assert.equal(afterAgain.st.seed, ((before.seed + 1) >>> 0), `Play Again seed ${afterAgain.st.seed} != ${before.seed}+1`);
  assert.equal(afterAgain.st.hash, '#seed=' + afterAgain.st.seed);
  assert.equal(afterAgain.readout, fmtHex(afterAgain.st.seed));
  assert.equal(afterAgain.score, '0'); assert.equal(afterAgain.wave, '1');
  assert.equal(afterAgain.bodyScreen, 'playing');

  // Pause button
  await page.waitForTimeout(250); // let it step a little
  const stepBeforePause = (await S()).step;
  assert.ok(stepBeforePause > 0);
  await page.click('#btn-pause');
  await page.waitForFunction(() => window.__swarm.state().screen === 'paused' && !document.getElementById('pause-screen').hidden, null, { timeout: 2000 });
  assert.equal(await page.evaluate(() => document.body.dataset.screen), 'paused');
  const pausedStep = (await S()).step;
  await page.waitForTimeout(320);
  const pausedStep2 = (await S()).step;
  assert.equal(pausedStep2, pausedStep, 'sim advanced while paused');
  // Resume button
  await page.click('#btn-resume');
  await page.waitForFunction(() => window.__swarm.state().screen === 'playing' && document.getElementById('pause-screen').hidden, null, { timeout: 2000 });
  await page.waitForTimeout(260);
  assert.ok((await S()).step > pausedStep2, 'sim did not resume after Resume');

  // Mute button
  const mute0 = await page.evaluate(() => ({ muted: window.__swarm.state().muted, pressed: document.getElementById('btn-mute').getAttribute('aria-pressed'), label: document.getElementById('btn-mute').getAttribute('aria-label') }));
  await page.click('#btn-mute');
  const mute1 = await page.evaluate(() => ({ muted: window.__swarm.state().muted, pressed: document.getElementById('btn-mute').getAttribute('aria-pressed'), label: document.getElementById('btn-mute').getAttribute('aria-label') }));
  assert.notEqual(mute1.muted, mute0.muted, 'mute button did not toggle muted');
  assert.equal(mute1.pressed, String(mute1.muted));
  assert.match(mute1.label, mute1.muted ? /Unmute/ : /Mute/);
  await page.click('#btn-mute');
  const mute2 = await page.evaluate(() => ({ muted: window.__swarm.state().muted, pressed: document.getElementById('btn-mute').getAttribute('aria-pressed') }));
  assert.equal(mute2.muted, mute0.muted);
  assert.equal(mute2.pressed, String(mute0.muted));

  // New Drop from pause screen: new random seed, hash + readout synced, playing
  const seedBeforeDrop = (await S()).seed;
  await page.click('#btn-pause');
  await page.waitForFunction(() => window.__swarm.state().screen === 'paused', null, { timeout: 2000 });
  const pauseSlot = await page.evaluate(() => document.querySelector('#pause-screen .seed-slot').textContent);
  assert.equal(pauseSlot, fmtHex(seedBeforeDrop), 'pause screen seed slot out of sync');
  await page.click('#btn-pause-new');
  await page.waitForFunction(() => window.__swarm.state().screen === 'playing', null, { timeout: 2000 });
  const dropped = await page.evaluate(() => ({ st: window.__swarm.state(), readout: document.getElementById('seed-readout').textContent }));
  assert.notEqual(dropped.st.seed, seedBeforeDrop, 'New Drop did not change seed');
  assert.equal(dropped.st.hash, '#seed=' + dropped.st.seed);
  assert.equal(dropped.readout, fmtHex(dropped.st.seed));
  assert.equal(await page.evaluate(() => document.getElementById('hud-wave').textContent), '1');

  // seed info: readout hex format & parseSeedFromURL handled on mobile page
  assert.match(dropped.readout, /^0x[0-9A-F]{8}$/);
  console.log(`      seed flow: win=${before.seedHex} -> again=${afterAgain.st.seedHex} -> newDrop=${dropped.st.seedHex}; pause step frozen at ${pausedStep}, resumed; mute toggles ok`);
});

/* ══════════════════════════════════════════════════════════════════════════ */
await check('lose path: step without hold -> EXSANGUINATED overlay (score 0, wave 1, phase 2)', async () => {
  // fresh run with a known seed (same seed as current), no hold
  await page.evaluate(() => window.__swarm.start(31337));
  await page.waitForFunction(() => window.__swarm.state().screen === 'playing', null, { timeout: 2000 });
  const res = await page.evaluate(() => {
    const Sw = window.__swarm;
    const t0 = performance.now();
    // one call: stepPlay stops as soon as endRun switches the screen out of 'playing'
    const r = Sw.stepPlay(60 * 200, { hold: false, render: false });
    Sw.renderOnce();
    return { steps: r.steps, ms: performance.now() - t0, game: Sw.game(), screen: Sw.state().screen, breaches: Sw.breaches() };
  });
  console.log(`      lose path: ${res.steps} steps, sim ${res.game[6].toFixed(1)}s, wall ${(res.ms / 1000).toFixed(2)}s; phase=${res.game[0]} blood=${res.game[5]} wave=${res.game[1]} score=${res.game[2]}`);
  assert.equal(res.game[0], 2, 'phase should be 2 (lost); steps=' + res.steps);
  assert.equal(res.game[1], 1);
  assert.equal(res.game[2], 0);
  assert.ok(res.game[5] <= 0.001, 'blood should be 0: ' + res.game[5]);
  assert.ok(res.breaches.some((b) => b.state === 1), 'breaches should remain bleeding on loss');
  assert.equal(res.screen, 'lost');

  // delayed lose overlay (560 ms) — wait >700 ms
  await page.waitForTimeout(750);
  await page.waitForFunction(() => !document.getElementById('lose-screen').hidden && document.body.dataset.screen === 'lost', null, { timeout: 2000 });
  const dom = await page.evaluate(() => ({
    loseHidden: document.getElementById('lose-screen').hidden,
    winHidden: document.getElementById('win-screen').hidden,
    title: document.getElementById('lose-title').textContent.replace(/\s+/g, ' ').trim(),
    score: document.getElementById('lose-score').textContent,
    wave: document.getElementById('lose-wave').textContent.replace(/\s+/g, ' ').trim(),
    sealed: document.getElementById('lose-sealed').textContent,
    combo: document.getElementById('lose-combo').textContent,
    retry: document.getElementById('btn-retry').textContent.replace(/\s+/g, ' ').trim(),
    loseNew: document.getElementById('btn-lose-new').textContent.replace(/\s+/g, ' ').trim(),
    fatalHidden: document.getElementById('fatal').hidden,
    state: window.__swarm.state(),
  }));
  assert.equal(dom.loseHidden, false, 'lose overlay not visible');
  assert.equal(dom.winHidden, true);
  assert.equal(dom.title, 'EXSANGUINATED');
  assert.equal(dom.score, '0');
  assert.match(dom.wave, /^1\s*\/\s*5$/);
  assert.equal(dom.sealed, '0');
  assert.equal(dom.combo, '×1');
  assert.match(dom.retry, /TRY AGAIN/);
  assert.match(dom.loseNew, /NEW DROP/);
  assert.equal(dom.fatalHidden, true);
  assert.equal(dom.state.phase, 2);
  assert.equal(dom.state.screen, 'lost');
  console.log(`      LOSE overlay: "${dom.title}" score=${dom.score} wave=${dom.wave} sealed=${dom.sealed} combo=${dom.combo}`);
});

/* ══════════════════════════════════════════════════════════════════════════ */
await check('main page stayed error-free and offline through the whole run', async () => {
  assert.deepEqual([...new Set(mainNet.requests)], [PAGE_URL], 'unexpected network requests: ' + JSON.stringify(mainNet.requests));
  assert.deepEqual(mainNet.consoleErrors, [], 'console errors: ' + mainNet.consoleErrors.join(' | '));
  assert.deepEqual(mainNet.pageErrors, [], 'page errors: ' + mainNet.pageErrors.join(' | '));
});

/* ══════════════════════════════════════════════════════════════════════════ */
const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const mobNet = { consoleErrors: [], pageErrors: [], requests: [] };
watch(mobile, mobNet);
await mobile.goto(PAGE_URL + '#seed=12345');
await mobile.waitForFunction(() => window.__swarm && window.__swarm.state().ready === true && window.__swarm.state().screen === 'start', null, { timeout: 15000 });
await mobile.waitForTimeout(500);

await check('mobile 390x844: start screen fits, no horizontal overflow, no overlapping blocks, New Drop works', async () => {
  const geo = await mobile.evaluate(() => {
    const rect = (el) => { const r = (typeof el === 'string' ? document.querySelector(el) : el).getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height }; };
    const ss = document.getElementById('start-screen');
    const steps = [...document.querySelectorAll('.how .how-step')].map((e) => rect(e));
    const blocks = {};
    for (const sel of ['.start-inner', '.title-mark', '.kicker', '.title-lockup', '.t-lead', '.how', '.start-actions', '#btn-start', '#btn-new-drop', '.start-hint', '.start-fine']) blocks[sel] = rect(sel);
    return {
      vw: innerWidth, vh: innerHeight,
      docScrollW: document.documentElement.scrollWidth, bodyScrollW: document.body.scrollWidth,
      docScrollH: document.documentElement.scrollHeight,
      ssScrollW: ss.scrollWidth, ssClientW: ss.clientWidth, ssScrollH: ss.scrollHeight, ssClientH: ss.clientHeight,
      blocks, steps,
      seed: window.__swarm.state().seed, hash: window.__swarm.state().hash,
      readout: document.getElementById('seed-readout').textContent,
      startHidden: ss.hidden,
      btnStartVisible: document.getElementById('btn-start').offsetParent !== null,
    };
  });
  assert.equal(geo.vw, 390); assert.equal(geo.vh, 844);
  assert.equal(geo.startHidden, false);
  assert.equal(geo.btnStartVisible, true);
  assert.equal(geo.seed, 12345, 'URL hash seed not applied');
  assert.equal(geo.hash, '#seed=12345');
  assert.equal(geo.readout, fmtHex(12345));
  assert.ok(geo.docScrollW <= geo.vw, `document horizontal overflow: ${geo.docScrollW} > ${geo.vw}`);
  assert.ok(geo.bodyScrollW <= geo.vw, `body horizontal overflow: ${geo.bodyScrollW} > ${geo.vw}`);
  assert.ok(geo.ssScrollW <= geo.ssClientW + 1, `start screen horizontal overflow: ${geo.ssScrollW} > ${geo.ssClientW}`);
  for (const [sel, r] of Object.entries(geo.blocks)) {
    assert.ok(r.w > 0 && r.h > 0, `start block ${sel} has no size`);
    assert.ok(r.l >= -0.5 && r.r <= geo.vw + 0.5, `start block ${sel} overflows horizontally: ${r.l.toFixed(1)}..${r.r.toFixed(1)}`);
  }
  // key blocks pairwise non-overlap (title, lead, how steps, actions, hint)
  const keys = ['.title-lockup', '.t-lead', '.how', '.start-actions', '.start-hint'];
  for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) {
    const a = geo.blocks[keys[i]], b = geo.blocks[keys[j]];
    const overlap = a.l < b.r - 1 && b.l < a.r - 1 && a.t < b.b - 1 && b.t < a.b - 1;
    assert.ok(!overlap, `start blocks ${keys[i]} and ${keys[j]} overlap: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
  }
  for (let i = 0; i < geo.steps.length; i++) for (let j = i + 1; j < geo.steps.length; j++) {
    const a = geo.steps[i], b = geo.steps[j];
    const overlap = a.l < b.r - 1 && b.l < a.r - 1 && a.t < b.b - 1 && b.t < a.b - 1;
    assert.ok(!overlap, `how-step ${i} and ${j} overlap`);
  }
  // buttons fully on screen horizontally; at least clickable in viewport
  for (const sel of ['#btn-start', '#btn-new-drop']) {
    const r = geo.blocks[sel];
    assert.ok(r.b <= geo.vh + 0.5 && r.t >= -0.5, `${sel} not vertically in viewport: ${r.t.toFixed(1)}..${r.b.toFixed(1)} of ${geo.vh}`);
  }
  console.log(`      mobile start: start-screen scrollH=${geo.ssScrollH} clientH=${geo.ssClientH}; docScrollW=${geo.docScrollW}; btn-start y=${geo.blocks['#btn-start'].t.toFixed(0)}..${geo.blocks['#btn-start'].b.toFixed(0)}`);

  // New Drop on start screen: changes seed + hash + readout
  await mobile.click('#btn-new-drop');
  await mobile.waitForFunction(() => window.__swarm.state().seed !== 12345, null, { timeout: 1500 });
  const nd = await mobile.evaluate(() => ({ st: window.__swarm.state(), readout: document.getElementById('seed-readout').textContent, screen: window.__swarm.state().screen }));
  assert.notEqual(nd.st.seed, 12345);
  assert.equal(nd.st.hash, '#seed=' + nd.st.seed);
  assert.equal(nd.readout, fmtHex(nd.st.seed));
  assert.equal(nd.screen, 'start');
  await mobile.screenshot({ path: '/tmp/swarm-mobile-start.png' });
});

await check('mobile 390x844: play HUD fits viewport, key blocks do not overlap, no horizontal overflow', async () => {
  await mobile.click('#btn-start');
  await mobile.waitForFunction(() => window.__swarm.state().screen === 'playing' && document.body.dataset.screen === 'playing', null, { timeout: 2000 });
  await mobile.waitForTimeout(450);
  const geo = await mobile.evaluate(() => {
    const rect = (sel) => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height, display: cs.display, vis: cs.visibility }; };
    const sels = ['.hud-wave', '.hud-score', '#blood-card', '#breach-card', '#hud-legend', '#top-actions', '#reticle'];
    const blocks = {};
    for (const s of sels) blocks[s] = rect(s);
    const btnPause = rect('#btn-pause'); const btnMute = rect('#btn-mute');
    return {
      vw: innerWidth, vh: innerHeight,
      docScrollW: document.documentElement.scrollWidth, bodyScrollW: document.body.scrollWidth,
      blocks, btnPause, btnMute,
      hudHidden: document.getElementById('hud').hidden,
      wave: document.getElementById('hud-wave').textContent,
      cw: document.getElementById('swarm-canvas').width, ch: document.getElementById('swarm-canvas').height,
    };
  });
  assert.equal(geo.hudHidden, false);
  assert.equal(geo.wave, '1');
  assert.ok(geo.docScrollW <= geo.vw, `document horizontal overflow while playing: ${geo.docScrollW} > ${geo.vw}`);
  assert.ok(geo.bodyScrollW <= geo.vw, `body horizontal overflow while playing: ${geo.bodyScrollW} > ${geo.vw}`);
  const visible = {};
  for (const [sel, r] of Object.entries(geo.blocks)) {
    assert.ok(r, `missing HUD block ${sel}`);
    if (r.display === 'none' || r.w < 1 || r.h < 1) continue;
    visible[sel] = r;
    assert.ok(r.l >= -0.5 && r.r <= geo.vw + 0.5, `${sel} overflows horizontally: ${r.l.toFixed(1)}..${r.r.toFixed(1)}`);
    assert.ok(r.t >= -0.5 && r.b <= geo.vh + 0.5, `${sel} vertically outside viewport: ${r.t.toFixed(1)}..${r.b.toFixed(1)}`);
  }
  // pairwise non-overlap of key HUD blocks (reticle excluded: it follows pointer)
  const keys = Object.keys(visible).filter((k) => k !== '#reticle');
  for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) {
    const a = visible[keys[i]], b = visible[keys[j]];
    const overlap = a.l < b.r - 1 && b.l < a.r - 1 && a.t < b.b - 1 && b.t < a.b - 1;
    assert.ok(!overlap, `HUD blocks ${keys[i]} and ${keys[j]} overlap: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
  }
  assert.ok(geo.btnPause && geo.btnPause.w > 0 && geo.btnPause.r <= geo.vw + 0.5, 'pause button not visible/inside viewport');
  assert.ok(geo.btnMute && geo.btnMute.w > 0 && geo.btnMute.r <= geo.vw + 0.5, 'mute button not visible/inside viewport');
  const pb = geo.btnPause, mt = geo.btnMute;
  assert.ok(!(pb.l < mt.r - 1 && mt.l < pb.r - 1 && pb.t < mt.b - 1 && mt.t < pb.b - 1), 'pause/mute buttons overlap');
  console.log(`      mobile play: HUD visible blocks=${keys.join(', ')}; canvas=${geo.cw}x${geo.ch}; docScrollW=${geo.docScrollW}`);
  await mobile.screenshot({ path: '/tmp/swarm-mobile-play.png' });
  assert.deepEqual(mobNet.consoleErrors, [], 'mobile console errors: ' + mobNet.consoleErrors.join(' | '));
  assert.deepEqual(mobNet.pageErrors, [], 'mobile page errors: ' + mobNet.pageErrors.join(' | '));
  const net = [...new Set(mobNet.requests)];
  assert.ok(net.every((u) => u === PAGE_URL), 'mobile made network requests: ' + JSON.stringify(net));
});
await mobile.close();

await browser.close();
console.log('\n' + '─'.repeat(70));
for (const r of results) console.log((r.ok ? '  ok  ' : 'FAIL  ') + r.name);
if (failed) {
  console.error(`\n${failed} check(s) failed.`);
  process.exit(1);
}
console.log(`\nAll ${results.length} headless checks passed. rAF: attract ${attractFps.toFixed(2)} fps, play ${playFps.toFixed(2)} fps. Renderer: ${rendererString}`);
