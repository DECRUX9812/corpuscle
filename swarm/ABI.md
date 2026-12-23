# CORPUSCLE: SWARM — build contract (v1)

This file pins the interface between three independently built pieces:

1. **Blood core** (`swarm/` → `swarm.wasm`) — gameplay, breach/clot state, 3D ambient cells + platelet swarm.
2. **3D renderer** (`web/swarm-render.js`) — WebGL2 painting of the wasm buffers, camera, tube, cells, breaches, bloom; exposes `project()` for screen-space targeting.
3. **Game shell + HUD** (`web/swarm.html`, `web/swarm.css`, `web/swarm-main.js`) — DOM, input, audio, wasm loading, focus selection, run loop.

Do not change this contract without telling the main agent. Each worker edits only its own files.

Repo root: `/home/decrux/.local/share/pi/scratch/01a2a0e8-5c64-7730-85c3-32d7071abe26/corpuscle`

## The fantasy

**CORPUSCLE: SWARM** — a 3D blood game. You command a swarm of 32 gold platelets inside a curved, translucent capillary. Breaches tear open along the camera-facing wall; they leak blood. Aim the reticle (mouse/touch, screen-space), get near a breach, **hold** (mouse button / finger / Space) to stream your swarm into it and build a clot. Seal every breach across five waves before the blood volume hits zero. Combo for fast seals. Win → `HEMOSTASIS ACHIEVED`. Lose → `EXSANGUINATED`.

A 3D toy simulation, scientifically inspired, not a medical device.

## Shared tube geometry (duplicated deliberately in Blood and renderer)

World units; right-handed-ish: +X = right along the vessel, +Y = up, +Z = toward camera. Tube runs from x = -25 to +25. Cross-section is a circle in the YZ plane.

```
center_y(x) = 1.10 * sin(0.21*x) + 0.45 * sin(0.43*x + 0.6)
center_z(x) = 0.70 * sin(0.17*x + 0.9)
radius(x)   = 4.15 - 0.85 * exp(-((x - 2.5)/4.2)^2) + 0.25 * sin(0.33*x + 0.5)
point(x, radialFraction, angle) =
    ( x,
      center_y(x) + radius(x) * radialFraction * cos(angle),
      center_z(x) + radius(x) * radialFraction * sin(angle) )
```

Camera suggestion (renderer may tune slightly): position ≈ `(0, 2.2, 32.5)` looking at ≈ `(0, -0.15, 0)`, vertical FOV ≈ 45°, with slight mouse parallax and gentle idle drift. Tube ends should bleed off-screen or out of frame.

## Blood exports (`namespace swarm`, package at `swarm/package.blood`)

All slices cross as `(pointer, length: u32)`. No imports, no hidden globals; host owns all buffers. Deterministic from `(seed, step, inputs)`.

```
@export("swarm_init")
pub fn export_init(seed: u32, mut rbc: [f32], mut plt: [f32], mut swarm: [f32], mut breach: [f32], mut game: [f32]) -> u32

@export("swarm_step")
pub fn export_step(seed: u32, step: u32, mode: u32, hold: u32, focus: u32, speed: f32,
                   mut rbc: [f32], mut plt: [f32], mut swarm: [f32], mut breach: [f32], mut game: [f32]) -> u32
```

- `mode = 0`: normal game tick. `mode = 1`: ambient/attract tick — only stream RBC/PLT and hover the swarm; do **not** progress waves, leaks, breaches, scores or focus/hold.
- `hold = 1` when the player is holding (mouse/finger/Space); only effective if `focus < 7` and breach[focus].state == 1. `focus >= 7` means no focused breach.
- `speed = 1.0` normally (scale ambient flow & fill rate; host won't usually change it).
- Return value: `game[0]` phase as u32 (0 playing, 1 won, 2 lost).
- Counts are fixed in the host: `N_RBC=1600`, `N_PLT=220`, `N_SWARM=32`, `N_BREACH=7`. Buffers are sized exactly for these; core derives counts from slice lengths if convenient.

### Buffer layouts (f32 unless noted)

**rbc — 1600 × 12**
`[x, y, z, phase, stretch, shade, size, s, angle, radial, speedNorm, salt]`
- `x,y,z`: world position (written every tick; renderer uses these).
- `phase`: tumble radians; `stretch`: 0.03..0.35; `shade`: 0..1 static variation; `size`: world billboard radius ≈ 0.50..0.58.
- sim fields: `s` ∈ [-25.5, 25.5] along x, `angle` around the tube, `radial` ∈ ~[-0.84, 0.84] fraction of radius(x), `speedNorm` (for stretch), `salt` 0..1.

**plt — 220 × 12** — same layout as rbc, smaller `size` ≈ 0.22..0.30, gold ambient platelets streaming through the lumen. They do not build clots (the player's swarm does).

**swarm — 32 × 8**
`[x, y, z, phase, size, glow, mode, seed]`
- 32 gold player platelets. `size` world sprite radius ≈ 0.16..0.28; `glow` 0..1 (brightness/attack state); `mode` 0 hover / 1 streaming to focused breach; `phase` orbit phase; `seed` 0..1 static variation.
- Hover target when no focus: near tube centre around `(0, -0.1, 1.0)` world (in front of the vessel mid-plane toward camera) with a loose orbit cloud.
- With a valid `focus` breach, each platelet eases toward an orbiting cloud around the breach surface point (slightly toward lumen). While `hold`, ease faster, glow ramps up, orbit tightens.

**breach — 7 × 12**
`[x, y, z, state, clot, age, size, leak, angle, s, wave, seed]`
- `state`: 0 inactive, 1 bleeding/clotting, 2 sealed.
- `clot` 0..1; `age` seconds since spawn; `size` multiplier (1.0 normal, larger for rupture); `leak` current blood-units/sec drain; `angle` around tube, `s` x along tube, `wave` 1..5, `seed` 0..1.
- World position `(x,y,z)` on the **camera-facing** side of the tube wall (angle chosen so `sin(angle) > 0`, i.e. z displaced toward camera; e.g. angle ∈ [0.12π, 0.88π]) so renderer can draw breaches on the near wall.
- Inactive slots: state=0, pos 0, clot 0, leak 0.

**game — 16**
```
0  phase: 0 playing, 1 won, 2 lost
1  wave: 1..5
2  score (integer-valued float)
3  combo multiplier (1..5)
4  combo timer seconds remaining
5  blood volume 0..100 (start 100)
6  elapsed play seconds
7  sealedTotal (monotonic count; host detects +1 for popups/FX)
8  activeBleedingCount
9  waveClock (seconds in current wave)
10 waveSpawned (breaches spawned this wave)
11 waveState (0 spawning/active, 1 intermission, 2 finished/won/lost)
12 maxCombo
13 focus (echo of last focus arg, 7 for none)
14 hold (echo)
15 waveCount (breaches required this wave)
```

### Game rules (Blood)

- Fixed dt = 1/60. `game[0]` starts at 0; `blood=100`, `wave=1`, `combo=1`, `maxCombo=1`.
- Tuning constants (adjust slightly if tests demand, keep documented here if changed):
  - `WAVE_COUNTS = [2, 3, 4, 4, 5]` for waves 1..5.
  - At wave start `waveState=0, waveClock=0, waveSpawned=0`. First breach spawns once `waveClock >= 0.9`; next every `max(1.8, 2.75 - 0.14*wave)` s. A breach only spawns if it can find a free inactive slot.
  - Wave 5 last breach is a **RUPTURE** (size ≈ 1.55, leaks harder, fills slower); earlier ones size ≈ 1.0 + 0.04*(wave-1).
  - Breach spawn: `s` (=x) in [-13.5, 13.5] (avoid near tube ends), camera-facing angle in [0.12π, 0.88π], choose deterministic hashed candidates avoiding existing active/sealed breaches by ≥ 3.2 world units centre-to-centre (try up to 8 candidates; fixed hash of seed, wave, spawn index, attempt). `clot=0`, `state=1`.
  - Clot fill while `hold && focus<7 && breach[focus].state==1 && mode==0 && phase==0`: `clot += dt * 0.52 * speed / max(size, 0.6)`. At `clot >= 1`: `clot=1; state=2; sealedTotal++; activeBleedingCount--`. Combo: if `comboTimer > 0` when seal happens then `combo=min(5, combo+1)` else `combo=1`; then `comboTimer = 5.5`; `maxCombo=max(maxCombo,combo)`; score += round((110 + 35*wave + 20*(size-1)*10) * combo). (Keep exact formula simple & documented.)
  - Leak: for each state==1 breach every tick: `leak = (0.95 + 0.14*wave) * (0.25 + 0.75*(1 - clot)) * (1 + 0.55*(size - 1))`; subtract `leak*dt` from blood (clamp ≥0). `age += dt`. Sealed breaches leak 0. Combo timer decrements.
  - Lose: blood ≤ 0 → `phase=2`, `waveState=2`, leave breach states as they are (host overlay).
  - Wave clear: when `waveSpawned >= WAVE_COUNTS[wave-1]` and activeBleedingCount == 0:
      - if wave == 5 → `phase=1`, `waveState=2`.
      - else `waveState=1` (intermission), `waveClock=0`; after 2.2 s set `wave++`, `waveSpawned=0`, `waveClock=0`, `waveState=0`, `waveCount=WAVE_COUNTS[wave-1]`, `blood=min(100, blood+7)`.
  - Ambient: rbc/plt always stream even during intermission, win, lose, and mode=1. Use flow speed roughly 16–24 world u/s, faster in the stenosis, slower near the wall; wrap at x>25.5 → x-=51.
  - Score does not tick down with time; blood loss is the pressure.
  - Host adds no gameplay logic except mapping pointer→focus. No per-frame JS score/clot mutation.

## Blood tests (`swarm/swarm_tests.blood`)

At least:
1. Init: counts, finite buffers, breaches inactive, game initial state (phase 0, wave 1, blood 100, combo 1).
2. Ambient: step(mode=1) N ticks → rbc positions move & stay inside tube bounds, no breaches spawn, game frozen (waveClock/elapsed unchanged), swarm finite.
3. Play opening: step(mode=0) ~2 s → at least one active breach spawned state 1, leak >0, blood drops; focus/hold on it raises clot; blood keeps >0.
4. Seal & score: hold focus until sealed → state 2, leak 0, sealedTotal increments, score increases, combo updates; breach stops draining blood.
5. Wave progression/wave counts: with an auto-player script in test (each tick focus nearest active breach and hold), run enough ticks (up to ~120 s sim) and assert all 5 waves → phase 1, waveState 2, sealedTotal == 18, blood > 0, score > 0; assert wave never exceeds 5.
6. Lose condition: never hold, run steps until phase 2, blood==0, breaches still state 1; wave==1 and score 0.
7. Determinism: two identical runs (same seed/inputs, e.g. first 600 ticks with deterministic focus from breach data) compare digests; different seed differs.
8. Combo: script seals two bursts quickly / uses low gap to ensure combo reaches ≥2 and maxCombo tracks; maybe covered by auto-player test.
9. Clot fill is gated by hold/focus (no fill when hold=0 or focus=7 or focus points at sealed/inactive).
10. focus index echo in game[13].

`blood test` must pass (native, debug), `blood check` and `blood lint` clean. Build: `swarm.wasm` at repo root, no imports, exports memory + blood_alloc/free + `swarm_init`, `swarm_step`.

## Renderer contract (`web/swarm-render.js`, plain script setting `window.SwarmRenderer`)

No ES module imports; must be concatenable before main into one inline `<script>`. No external assets or network.

```js
const R = window.SwarmRenderer.create(canvas, opts);
// opts optional: { onReady, hdr }.
// R.ok -> boolean (WebGL2 context + shaders ready; throw on failure, main catches)
// R.resize() -> void (call after CSS/canvas size changes; render also self-checks size)
// R.render(frame, timeMs) -> void
// R.project(x, y, z) -> { x, y, visible } normalized viewport coords [0..1], y down, using the camera of the last R.render(); visible=false if behind camera
// R.info -> { hdr, renderer } (debug)
// R.dispose() -> optional
```

`frame` passed by shell each animation frame:
```js
{
  rbc:    Float32Array view (1600*12),   // wasm memory, refreshed if memory moves
  plt:    Float32Array view (220*12),
  swarm:  Float32Array view (32*8),
  breach: Float32Array view (7*12),
  count:  { rbc:1600, plt:220, swarm:32, breach:7 },
  parallax: { x, y },     // -1..1 from pointer position relative to viewport centre
  hold: 0|1,
  focus: 0..6 | 7,
  blood: 0..1,            // for danger vignette
  phase: 0|1|2,           // playing / won / lost (for tint)
  shake: 0..1,            // optional screen shake; shell may compute from events
  mode: 0|1,              // play vs attract
}
```

Renderer must paint, entirely from those buffers + camera math (no gameplay logic):
- Deep aubergine living tissue backdrop with cellular/organic texture, warm glow around the vessel, subtle vignette/grain.
- A real 3D curved capillary tube (mesh built from the shared geometry) with translucent front wall, darker back wall, rose rim light, plasma glow and flow streaks; depth hints, stenosis visible.
- 1,600 instanced 3D biconcave red cells (billboards in world space, size attenuation/perspective, tumble/stretch from buffer, crimson rim highlight, central pallor, soft bloom) + 220 smaller gold ambient platelets.
- 7 breach impostors on the front wall: bleeding tears (dark ragged hole, hot crimson/gold rim, leaking tendrils/pulse using age) that visibly fill with gold/crimson fibrin clot as `clot` → 1; sealed ones become a glowing embossed clot. Scale with `size`. Inactive state=0 invisible.
- Player swarm: 32 glowing gold orbs (additive/HDR), orbiting/clustering in 3D at the buffer positions; brighter/tighter when `mode` of swarm is 1/hold.
- HDR bloom (RGBA16F scene + quarter-res bright/blur), gentle filmic highlight curve, composite to canvas with DPR handling (cap DPR ≈1.5, max canvas width ~2560).
- Camera: perspective, slight pointer parallax, idle sinusoidal drift, optional shake; `project()` uses exact same matrices as render so shell's focus targeting/reticle aligns to pixels.
- All shaders WebGL2 GLSL ES 3.00; no WebGPU/Three.js/external fetches. Must work with EXT_color_buffer_float present (fallback cleanly to RGBA8 if not).

Renderer test: make a temporary local probe page/script under `tests/` (do not edit shell files) that calls `SwarmRenderer.create`, supplies synthetic buffers matching the layouts, renders a few frames in headless Chrome with Vulkan/SwiftShader, checks no console/shader errors and screenshots to `/tmp/swarm-render-probe.png`. Keep the probe if useful or remove; main will do final end-to-end tests.

## Shell contract (`web/swarm.html`, `web/swarm.css`, `web/swarm-main.js`)

Plain script, no imports. `swarm.html` must contain:
```html
<style>__SWARM_CSS__</style>
...
<canvas id="swarm-canvas"></canvas>
...
<script id="swarm-wasm-data" type="application/octet-stream">__SWARM_WASM_BASE64__</script>
<script>__SWARM_RENDERER_JS__</script>
<script>__SWARM_MAIN_JS__</script>
```
(Build script substitutes placeholders; write real content around `__SWARM_CSS__`, and leave the wasm placeholder empty/short.) All DOM IDs live in shell.

Main must:
- Decode wasm base64, `WebAssembly.instantiate`, call `__wasm_call_ctors()`, allocate buffers via `blood_alloc(n*4,16) >>> 0`:
  `rbc: 1600*12`, `plt: 220*12`, `swarm: 32*8`, `breach: 7*12`, `game: 16`; refresh typed-array views after allocations; pass ptr,len args in the export order above.
- Call `swarm_init(seed, ...)`. Play ambient (`mode=1`) behind the title screen using rAF; start a run on Start / Enter: call `swarm_init(seed, ...)` again and switch to `mode=0`.
- Game loop: fixed step 1/60 accumulator (max 3 steps/frame), compute focus *before each step* from the current breach buffer via `R.project` and pointer position, pass `hold=1` when pointer held / Space down and playing; call `swarm_step(seed, step, mode, hold, focus, 1.0, ...)`. After step, render via `R.render(frame, now)` and then recompute focus/reticle with fresh `R.project`.
- Focus rule: among breaches with state==1, project `(x,y,z)` to client pixels; pick nearest whose pixel distance to pointer ≤ `FOCUS_RADIUS * min(innerWidth/1920, innerHeight/1080, 1.15?)` — use a generous radius ≈ 130 CSS px at 1920×1080 that scales with viewport height (e.g. clamp(86, 0.085*min(w,h)+?, 130)); tune so it feels sticky/generous at any DPR. If none, focus=7. Cursor reticle shows pointer position; when focus valid, snap reticle to breach center and show HOLD prompt + ring that fills with clot[focus].
- Seed: URL `?seed=` / hash `#seed=`; default fixed seed for reproducibility; "New Drop" and Play Again randomize/increment seed and sync URL hash. Replays from seed (input timing depends on player).
- DOM shell: start screen, HUD, reticle, floating popups, win/lose overlays, buttons (Start, Play Again, New Seed, mute, link to `corpuscle.html`). Accessibility: buttons, aria-live status, focus styles, reduced motion.
   - Start screen copy: `CORPUSCLE` / `SWARM` / “A 3D blood game written in Blood.” + short how-to and Start button; link back to “2D toy”.
   - HUD: WAVE 1/5 · SCORE · COMBO ×N · BLOOD 100% bar + active breach count; status lines/danger; controls legend; mute.
   - Win: `HEMOSTASIS ACHIEVED` + score/blood/max combo + Play Again / New Drop.
   - Lose: `EXSANGUINATED` + score/wave + Try Again / New Drop.
   - Popups on sealedTotal increase and wave changes: use breach buffer/total counters (e.g. “+350 SEALED ×2”, “WAVE 2 — 3 BREACHES”, “RUPTURE!” wave 5). No gameplay logic beyond display.
- Audio (WebAudio synth, only after Start click, toggle Mute): subtle immersive pulse/heartbeat tied to blood low? Keep light: hold tick soft, seal pop/chord, breach alarm, wave up, win/lose stingers. Muted/off by default? Better on after user gesture at modest gain; provide mute button. No external assets.
- Mobile/touch: pointer events, responsive HUD, small screens; Start button; touch-hold works (pointerdown holds, pointerup releases, pointercancel). Prevent default drags.
- Debug hooks: `window.__swarm = { state(), game(), start(seed), stepPlay(n, {hold, pointer:{x,y}}), renderer, renderOnce(), setSeed(seed), pause(), resume(), focus() }` for headless tests. Must not expose secrets; harmless.
- Must run cleanly from `file://`/single HTML once built by main's `build.py`, zero network requests.

## Build (main handles, workers just keep files compatible)

`python3 build.py` will build both packages and emit `corpuscle.html` (existing) and `swarm.html`. Do not edit `build.py`, existing `web/main.js|style.css|index.html`, `sim.blood`, README, root index, or git state unless you are the main agent.

## Environment for testing in this workspace

```sh
# Blood compiler + LLVM 21 toolchain
export PATH="/tmp/bloodbin:$HOME/.local/blood:$PATH"
export BLOOD_CC=/tmp/bloodbin/clang
export BLOOD_WASM_LD=$HOME/.local/llvmroot/usr/lib/llvm-21/bin/wasm-ld
# If /tmp/bloodbin/clang is missing: create wrapper around $HOME/.local/llvmroot/usr/lib/llvm-21/bin/clang with -fuse-ld=lld as in build.py.

# Node + Chrome/Playwright for browser checks
export PATH="$HOME/.local/node26/bin:$PATH"
export PLAYWRIGHT_CORE=/home/decrux/.dsh/profiles/web/node_modules/playwright-core/index.mjs
export CHROME=/home/decrux/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome
# GPU headless Chrome works with: --no-sandbox --use-gl=angle --use-angle=vulkan --enable-features=Vulkan --enable-gpu --ignore-gpu-blocklist
```

No network dependencies. Stay inside repo root except scratch/temp files under `/tmp`. Raw text only; no CDN fonts/scripts.
