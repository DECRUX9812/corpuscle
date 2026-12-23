# CORPUSCLE: SWARM v2 — "THE LAST CLOT" (story + next-level graphics)

Builds on v1 without changing `swarm.wasm`, buffer layouts, exports, or the renderer API in `swarm/ABI.md`.

Two parallel workers:
- **story-shell** owns `web/swarm.html`, `web/swarm.css`, `web/swarm-main.js`.
- **renderer-v2** owns `web/swarm-render.js`, `tests/render_probe.html`, `tests/render_probe.mjs`.
Main integrates, QA's, commits, pushes. Keep the existing `tests/swarm_browser_test.mjs` green (12 checks). Do not edit each other's files, Blood, `build.py`, README, or git state.

## The story (use this copy, tighten only if layout demands)

**Title:** CORPUSCLE / SWARM — *THE LAST CLOT*  
**Logline:** 03:07 AM. Trauma Bay 2. Maya, 29, hit-and-run on a night ride. One capillary is tearing. You are not the surgeon. You are not the scalpel. You are thirty-two platelets inside her leg — and the clock is bleeding out.

### Start screen changes (keep IDs/classes the QA test looks at)
- Keep `.start-inner`, `.title-mark`, `.kicker`, `.title-lockup` with CORPUSCLE + SWARM, `.t-lead` MUST still contain the phrase “written in Blood”, `.how` with three `.how-step` blocks, `.start-actions` with `#btn-start` text containing `START`, `#btn-new-drop` NEW DROP, `.start-hint`, `.start-fine`. Mobile 390×844 must still fit with no horizontal overflow and no overlapping blocks (QA asserts this).
- Kicker: `TRAUMA BAY 2 · 03:07 AM`
- Title lockup: CORPUSCLE / SWARM (optional small `THE LAST CLOT` subtitle inside lockup/under it, not replacing).
- `.t-lead`: `A 3D blood game written in Blood — with a story.` (contains required phrase).
- Add a compact story block (new class e.g. `.story-hook`) between lead and how:
  - `03:07. Maya, 29. Hit-and-run on a night ride. One capillary is tearing.`
  - `You are not the surgeon. You are 32 platelets inside her leg — and the clock is bleeding out.`
- Rewrite the three `.how-step` descriptions short enough to fit mobile: `AIM`/`HOLD`/`SEAL` remain. `#btn-start` label e.g. `START · CHAPTER 1`, sub `5 chapters · 18 breaches · hold to seal`.
- Footer fine print retains `SIMPLIFIED TOY · NOT MEDICAL ADVICE · SINGLE OFFLINE HTML`.

### In-game story (all rendered in shell JS; Blood waves stay 5 / 18 breaches)
- `CHAPTERS` (wave 1..5):
  1. `THE FIRST TEAR` — 03:07 — “Impact. The endothelium splits. Seal it before the next wave hits.”
  2. `PRESSURE DROP` — 03:09 — “The first clot held. Another tear opens upstream.” — Radio: `BP 76/42, pulse 128. O-neg is in. Keep her full.`
  3. `THE CASCADE` — 03:11 — “Thrombin is catching. More platelets are answering.” — Radio: `We're moving her to OR 2. Thirty seconds, platelets.`
  4. `RUPTURE` — 03:14 — “A weak wall gives way. This one will be bigger.” — Radio: `She's fading. BP 68/40. I need that bleed stopped.`
  5. `THE LAST WALL` — 03:17 — “One last surge. Thirty-two platelets. This is the line.” — Radio: `They're opening Bay 2. Give me everything you've got.`
- **Chapter cards (story beats with Continue):** when a run starts Wave 2, 3, 4 or 5 in normal play (not attract, not after win/lose), freeze simulation stepping into `storyHold = true`, show a cinematic chapter card overlay (`#chapter-card`, new IDs) with: chapter index / 5, chapter title, timestamp (03:09 etc.), story line, radio line styled as `TRAUMA 2 — …`, and a `CONTINUE` button (`#btn-story-continue`) plus hint `Enter / Space`. Blood state at that instant is wave=N, waveClock=0, waveSpawned=0, waveState=0, so unfreezing starts the new wave fresh with 0.9 s before first breach. Do **not** trigger chapter cards for Wave 1 (Start screen is chapter 1; show existing wave banner or a card-less start). While `storyHold`, rAF keeps rendering with `frame.story = 1` (camera/story look) and HUD paused; clicking CONTINUE, pressing Enter/Space (and not while a button has focus semantics conflicts), or debug `__swarm.dismissStory()` sets `storyHold=false` and resumes. Escape/P while story card shown should dismiss or pause sensibly.
  - Trigger rules: detect wave increment while screen==='playing' && `storyHold===false` and game phase==0; for the very first wave after start do not hold. Freeze stepping immediately so Blood's waveTimer stays at 0. Auto-play/debug `stepPlay` MUST auto-dismiss a pending story card before stepping so QA's auto-play loop passes unchanged. Real player sees cards.
- **Wave/chapter HUD:** wave block shows `CHAPTER N / 5` or keep `hud-wave` element text as number (QA asserts `#hud-wave` === '1' etc.). Safest: keep `#hud-wave` = numeric wave, add a `#hud-chapter` label "THE FIRST TEAR" / "PRESSURE DROP"… near the wave block; note `#hud-score`, `#hud-combo`, `#blood-num`, `#breach-num`, wave pips, HUD card classes all stay. For first wave, `#hud-chapter` = THE FIRST TEAR.
- **Patient vitals / radio ticker:** derive vitals from blood in shell (display only, document formula): `BP = round(56 + 0.48*blood)/round(34 + 0.28*blood)`, `HR = round(72 + (100-blood)*0.62)`. Show `MAYA · 29` + `BP 82/48 · HR 118` in/near `#blood-card` or a clean new `#patient-vitals` block; update each frame only when text changes. Add a one-line radio ticker (`#radio-line` with gold `TRAUMA 2` label, fade/type transition) that updates on wave and critical blood thresholds:
    - wave 1 start: `BP 78/44, pulse 124. O-neg's running. Where's that clot?`
    - first seal: `Good. Hold that clot.`
    - blood < 30: `BP ${sys}/${dia}. We're losing her.`
    - wave 2 start: `She's tachycardic. More leaks in the leg.`
    - wave 3 start: `We're prepping OR 2. Keep her pressure up.`
    - wave 4 start: `BP 68/40. I need that bleed stopped.`
    - wave 5 start: `They're opening Bay 2. Give me everything you've got.`
    - low blood + story lines shouldn't thrash; priority critical/low > event > wave.
- **Win overlay story epilogue:** keep title text `HEMOSTASIS ACHIEVED` and existing stat IDs (`win-score`, `win-blood`, `win-combo`, `win-time`, buttons). Add kicker `TRAUMA BAY 2 · 03:19` and epilogue: `The bleeding stops. Maya's pressure climbs. In the OR they buy three hours — and she gets them. Thirty-two platelets were enough.` Add a final radio line: `TRAUMA 2 — BP 96/62. Get her upstairs. Now.`
- **Lose overlay story epilogue:** keep title `EXSANGUINATED`, existing stat IDs, buttons. Kicker `TRAUMA BAY 2 · 03:15` and epilogue: `The pressure falls below what the team can hold. In Bay 2, the monitor flatlines before the OR is ready. You held as long as you could.` Radio: `TRAUMA 2 — We lost her.` (still footer `Simplified story · not medical advice`).
- **Audio:** keep existing synth and mute; if cheap, add a short radio squelch/click when chapter card/radio line changes and a subtle monitor beep when blood low. Only after Start gesture, modest gain.
- **Debug hooks:** preserve all existing ones and add `story: () => ({ hold: storyHold, wave, chapter, ... })`, `dismissStory()`. `state()` includes `storyHold`, `chapter`. `stepPlay()` auto-dismisses story hold. Make sure existing QA test's auto-play loop works (it calls stepPlay in a loop while screen==='playing').

### Start/menus and QA compatibility
- Run `tests/swarm_browser_test.mjs` with the env flags from ABI.md. Keep all 12 checks passing. If copy assertions (e.g. old start lead) require it, satisfy them rather than editing QA's test. Do not edit test file unless essential; report any unavoidable test change.
- Layout at 1920×1080, 1366×768, 390×844, 320×568, 844×390 must stay clean.

## Renderer v2 — next-level 3D graphics (keep API exactly)

`window.SwarmRenderer.create(canvas, opts)` and methods stay as in ABI.md. All existing frame fields stay; shell adds optional `frame.story = 0|1` when a chapter/story card holds (renderer may use it for a pulled-back cinematic camera, slower parallax, depth-of-field/bokeh, subtle chapter title backdrop grade, reduced motion if helpful); `project()` must use the exact last-rendered camera. Do not require new Blood buffers or fields; derive everything from existing rbc/plt/swarm/breach buffers and shared geometry.

Priorities, highest first — stop/polish what fits timebox, always keep a working version on disk:
1. **True 3D red cells instead of flat billboards.** Instanced parametric biconcave-disc mesh (rings×segments, vertex normals; ~300–500 tris each × 1,600 instances) with per-instance position, tumble 3D rotation from `phase`, `stretch`, `shade`, `size`; physically lit crimson shading with wrapped subsurface scattering, central pallor, specular highlight, rim/fresnel, depth-tested occlusion inside the tube; ambient platelets as small true 3D gold meshes. Keep 60 fps at 1080p (full 3D may run at 1× resolution; test).
2. **Glassy 3D capillary.** Tube with wall thickness/inner+outer wall, screen-space refraction of the rendered scene behind the front membrane (FBO copy), Fresnel reflections, specular streak, thickness-based edge rim, depth fog; cutaway/transparent front so cells read clearly. Flowing plasma ribbon/shader inside. Beautiful tissue backdrop with pseudo-3D cellular bokeh layers.
3. **Next-level breaches.** Real 3D-looking breach/clot: torn wall rim geometry or layered volumetric impostors with normal/bump shading, glowing hole interior, animated leaking streams/spurts/droplets in 3D, clot as a growing 3D lumpy fibrin/platelet mass (instanced spheres or displaced mesh) visibly filling from rim→center as clot→1; sealed ones embossed, gold-hot, pulsing softly. Avoid flat sticker look.
4. **3D swarm & ambient life.** Glowing gold swarm orbs as true little spheres + additive halos/streak trails; motion parallax; optional ambient dust/micro-vesicles and occasional white-cell silhouettes (purely visual procedural, no sim change) streaming inside tube for scale/spectacle.
5. **Cinematic camera & post stack.** Story-frame camera pullback/orbit with depth-of-field or bokeh when `frame.story`, subtle camera roll/dolly during waves; ACES/filmic HDR tonemap, improved bloom, anamorphic gold streak, light shafts/volumetric haze, edge chromatic aberration, vignette, grain, hit/danger pulse, smooth motion blur-ish trail on fast surges. Keep mobile/DPR cap and RGBA8 fallback.
6. **Performance:** target ≥60 fps at 1920×1080 on AMD RX W6400; measure with tests/render_probe.mjs (uncapped fps) and integrated QA. If mesh cells are heavy, tune segment counts, MSAA samples, or add cheap LOD; do not drop visual identity.

Test: `tests/render_probe.*` with synthetic buffers, HDR + RGBA8 fallback, project(), resize, dispose, fps, screenshots at /tmp/swarm-v2-probe-*.png. Update probe only if needed for `frame.story`; keep it passing. Record final probe fps and what changed in the report.
