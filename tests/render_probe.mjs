#!/usr/bin/env node
// Headless probe for web/swarm-render.js (CORPUSCLE: SWARM WebGL2 renderer).
//   PLAYWRIGHT_CORE=... CHROME=... node tests/render_probe.mjs [preset ...]
// Loads tests/render_probe.html (synthetic buffers matching swarm/ABI.md) at 1920x1080,
// checks shader compile/link, GL errors, console errors, offscreen views, project(), resize,
// DPR cap, HDR->RGBA8 fallback, dispose, measures rAF fps and screenshots.
//   ENV: SOFTWARE=1 -> SwiftShader; PRESETS=play,hold,win ; SHOTS_DIR=/tmp ; QUIET=1 ; W / H / DPR
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PAGE = pathToFileURL(path.join(HERE, 'render_probe.html')).href;
const pwSpec = process.env.PLAYWRIGHT_CORE || 'playwright-core';
const { chromium } = await import(pwSpec.startsWith('/') || pwSpec.startsWith('.') ? pathToFileURL(path.resolve(pwSpec)).href : pwSpec);

const software = !!process.env.SOFTWARE;
const glArgs = software
  ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
  : ['--use-gl=angle', '--use-angle=vulkan', '--enable-features=Vulkan', '--enable-gpu'];
const browser = await chromium.launch({
  executablePath: process.env.CHROME,
  headless: true,
  args: ['--no-sandbox', '--ignore-gpu-blocklist', '--disable-frame-rate-limit', ...glArgs],
});

const SHOTS_DIR = process.env.SHOTS_DIR || '/tmp';
const presets = (process.argv.slice(2).length ? process.argv.slice(2) : (process.env.PRESETS || 'play,bleed,hold,win,lose,attract').split(',')).filter(Boolean);
const W = parseInt(process.env.W || '1920', 10), H = parseInt(process.env.H || '1080', 10);
let failed = 0, passed = 0;
const fail = (msg) => { failed++; console.error('FAIL  ' + msg); };
const ok = (msg) => { passed++; console.log('  ok  ' + msg); };

function watch(page) {
  const errors = [], warnings = [], pageErrors = [], requests = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); else if (m.type() === 'warning') warnings.push(m.text()); });
  page.on('pageerror', (e) => pageErrors.push(String(e && e.stack || e)));
  page.on('request', (r) => requests.push(r.url()));
  return { errors, warnings, pageErrors, requests };
}
function checkClean(name, w, checkNet = true) {
  if (w.errors.length) fail(`[${name}] console errors:\n   ` + w.errors.join('\n   '));
  if (w.pageErrors.length) fail(`[${name}] page errors:\n   ` + w.pageErrors.join('\n   '));
  const net = w.requests.filter((u) => !u.startsWith('file://'));
  if (checkNet && net.length) fail(`[${name}] network requests: ` + net.join(', '));
  if (w.warnings.length && !process.env.QUIET) console.log('   warnings: ' + w.warnings.slice(0, 4).join(' | '));
}
function checkProject(name, s2) {
  if (!s2.projectCenter.visible) fail(`[${name}] project(0,0,0) not visible`);
  if (!(Math.abs(s2.projectCenter.x - 0.5) < 0.08)) fail(`[${name}] project(0,0,0).x off-centre: ${s2.projectCenter.x}`);
  if (!(s2.projectCenter.y > 0.35 && s2.projectCenter.y < 0.7)) fail(`[${name}] project(0,0,0).y unexpected: ${s2.projectCenter.y}`);
  if (!s2.project0.visible) fail(`[${name}] project(breach0) not visible`);
  if (!(s2.project0.x >= -0.05 && s2.project0.x <= 1.05 && s2.project0.y >= -0.05 && s2.project0.y <= 1.05)) fail(`[${name}] project(breach0) outside viewport: ${JSON.stringify(s2.project0)}`);
  if (s2.projectBehind && s2.projectBehind.visible !== false) fail(`[${name}] project() point behind camera marked visible`);
}

async function runPreset(name, { query = '', shot = null, viewport = { width: W, height: H }, dpr = parseFloat(process.env.DPR || '1'), settleMs = 1300, measure = true } = {}) {
  const page = await browser.newPage({ viewport, deviceScaleFactor: dpr });
  const w = watch(page);
  await page.goto(PAGE + '?preset=' + encodeURIComponent(name) + query);
  await page.waitForFunction(() => window.__probeReady === true, null, { timeout: 15000 });
  await page.waitForTimeout(settleMs);
  let s1 = await page.evaluate(() => window.__probe.stats());
  if (measure) { await page.waitForTimeout(2300); s1 = await page.evaluate(() => window.__probe.stats()); }
  const s2 = await page.evaluate(() => window.__probe.stats());
  let shotPath = null;
  if (shot) { shotPath = path.join(SHOTS_DIR, shot); await page.screenshot({ path: shotPath }); }
  console.log(`\n[${name}${query}] ok=${s2.ok} hdr=${s2.info.hdr} msaa=${s2.info.samples} gl=${s2.info.glError} fps=${s1.fps.toFixed(1)} frames=${s2.frames} canvas=${s2.canvas.join('x')} client=${s2.client.join('x')} renderer="${s2.info.renderer}"`);
  console.log(`   project(0,0,0)=(${s2.projectCenter.x.toFixed(3)},${s2.projectCenter.y.toFixed(3)}) project(breach0)=(${s2.project0.x.toFixed(3)},${s2.project0.y.toFixed(3)}) behind-visible=${s2.projectBehind && s2.projectBehind.visible}`);
  if (shotPath) console.log(`   shot -> ${shotPath} (${(fs.statSync(shotPath).size / 1024).toFixed(0)} KB)`);
  checkClean(name + query, w);
  if (!s2.ok) fail(`[${name}] R.ok is false`);
  if (s2.info.glError !== 0 && s2.info.hdr !== undefined && !query.includes('noforce')) {
    // getError only runs when opts.debug is set (probe always sets it)
    fail(`[${name}] GL error 0x${s2.info.glError.toString(16)}`);
  }
  checkProject(name + query, s2);
  await page.close();
  return { name, s1, s2, shotPath };
}

const results = [];
for (const name of presets) {
  const r = await runPreset(name, { shot: name === 'play' ? 'swarm-render-probe.png' : `swarm-probe-${name}.png` });
  results.push(r);
  if (name === 'play') {
    await runPreset('play', { query: '&hdr=0', shot: 'swarm-probe-nohdr.png', settleMs: 700 });
    await runPreset('play', { query: '&msaa=0', shot: 'swarm-probe-nomsaa.png', settleMs: 700 });
    await runPreset('play', { query: '&px=0.6&py=-0.4&shake=0.6', shot: 'swarm-probe-parallax.png', settleMs: 700 });
    await runPreset('play', { query: '&focus=4&hold=1&blood=0.12&shake=0.35', shot: 'swarm-probe-stress.png', settleMs: 700 });
  }
}

// ---- capability / contract checks
{
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  const w = watch(page);
  await page.goto(PAGE + '?preset=play&hdr=0');
  await page.waitForFunction(() => window.__probeReady === true);
  await page.waitForTimeout(500);
  const st = await page.evaluate(() => window.__probe.stats());
  if (st.info.hdr !== false) fail('hdr=0 did not disable HDR: ' + JSON.stringify(st.info));
  if (st.info.glError !== 0) fail('hdr=0 GL error ' + st.info.glError);
  else ok('HDR disabled cleanly with opts.hdr=false (RGBA8 targets, gl error 0)');
  checkClean('hdr=0', w, false);
  await page.close();
}

// ---- viewport resize + portrait/mobile aspect
{
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const w = watch(page);
  await page.goto(PAGE + '?preset=play');
  await page.waitForFunction(() => window.__probeReady === true);
  await page.waitForTimeout(500);
  const a = await page.evaluate(() => window.__probe.stats());
  await page.setViewportSize({ width: 480, height: 860 });
  await page.waitForTimeout(600);
  const b = await page.evaluate(() => window.__probe.stats());
  if (a.canvas[0] !== 1280 || a.canvas[1] !== 720) fail(`initial canvas ${a.canvas} != 1280x720`);
  if (b.canvas[0] !== 480 || b.canvas[1] !== 860) fail(`resized canvas ${b.canvas} != 480x860 (self-check resize failed)`);
  if (b.info.glError !== 0) fail('resize GL error ' + b.info.glError);
  checkProject('portrait', b);
  await page.screenshot({ path: path.join(SHOTS_DIR, 'swarm-probe-portrait.png') });
  ok(`auto resize 1280x720 -> ${b.canvas.join('x')} (portrait) clean`);
  checkClean('resize', w, false);
  await page.evaluate(() => window.__probe.R.dispose());
  await page.waitForTimeout(120);
  await page.evaluate(() => { const P = window.__probe; P.R.resize(); P.R.render({ count: {}, parallax: { x: 0, y: 0 } }, performance.now()); });
  checkClean('dispose', w, false);
  ok('dispose() then resize()/render() is a safe no-op');
  await page.close();
}

// ---- DPR cap: deviceScaleFactor 2 -> drawing buffer capped at 1.5x CSS
{
  const page = await browser.newPage({ viewport: { width: 800, height: 600 }, deviceScaleFactor: 2 });
  const w = watch(page);
  await page.goto(PAGE + '?preset=play');
  await page.waitForFunction(() => window.__probeReady === true);
  await page.waitForTimeout(500);
  const st = await page.evaluate(() => window.__probe.stats());
  if (st.canvas[0] !== 1200 || st.canvas[1] !== 900) fail(`DPR cap: expected 1200x900, got ${st.canvas.join('x')}`);
  else ok(`DPR cap: dsf=2 800x600 -> drawing buffer ${st.canvas.join('x')} (1.5x cap), info.dpr=${st.info.dpr}`);
  checkClean('dpr', w, false);
  await page.close();
}

// ---- non-zero-offset Float32Array views (simulating wasm memory views) + garbage-free missing fields
{
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  const w = watch(page);
  await page.goto(PAGE + '?preset=play');
  await page.waitForFunction(() => window.__probeReady === true);
  await page.waitForTimeout(400);
  const res = await page.evaluate(async () => {
    const P = window.__probe;
    // put the buffers into subarray views at odd float offsets (like wasm memory views)
    const buf = P.buffers;
    function shifted(src, off) { const big = new Float32Array(src.length + off + 3); big.set(src, off); return { big, view: big.subarray(off, off + src.length) }; }
    const r = shifted(buf.rbc, 3), p = shifted(buf.plt, 5), s = shifted(buf.swarm, 7), b = shifted(buf.breach, 1);
    const frame = { rbc: r.view, plt: p.view, swarm: s.view, breach: b.view, count: { rbc: 1600, plt: 220, swarm: 32, breach: 7 }, parallax: { x: 0.1, y: -0.1 }, hold: 0, focus: 1, blood: 0.7, phase: 0, shake: 0, mode: 0 };
    const errs = [];
    for (let i = 0; i < 5; i++) { P.R.render(frame, performance.now()); }
    const glErr1 = P.R.info.glError;
    // minimal frame: only rbc, missing optional fields
    P.R.render({ rbc: buf.rbc }, performance.now());
    const glErr2 = P.R.info.glError;
    // empty frame
    P.R.render({}, performance.now());
    const glErr3 = P.R.info.glError;
    // NaN / out-of-range inputs must not throw
    P.R.render({ rbc: buf.rbc, plt: buf.plt, swarm: buf.swarm, breach: buf.breach, parallax: { x: 99, y: -99 }, hold: 1, focus: 99, blood: 5, phase: 7, shake: 4, mode: 1 }, performance.now());
    const glErr4 = P.R.info.glError;
    return { glErr1, glErr2, glErr3, glErr4 };
  });
  if (res.glErr1 || res.glErr2 || res.glErr3 || res.glErr4) fail('subarray-view / sparse frame GL error ' + JSON.stringify(res));
  else ok('subarray Float32Array views (non-zero offsets) + partial/NaN-ish frames render with gl error 0');
  checkClean('views', w, false);
  await page.close();
}

await browser.close();
const fpsList = results.map((r) => r.s1.fps).filter((x) => x > 0);
const avgFps = fpsList.reduce((a, b) => a + b, 0) / Math.max(1, fpsList.length);
console.log(`\n${failed ? 'FAILED' : 'PASS'} — ${failed} failures, ${passed} checks, ${results.length} presets, average rAF fps ${avgFps.toFixed(1)} (hdr=${results[0]?.s1.info.hdr}, samples=${results[0]?.s1.info.samples}, renderer="${results[0]?.s1.info.renderer}")`);
process.exit(failed ? 1 : 0);
