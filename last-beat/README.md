# LAST BEAT — a red-cell odyssey

**▶ Play now: [decrux9812.github.io/corpuscle/last-beat](https://decrux9812.github.io/corpuscle/last-beat/)**

A single-file, offline WebGL2 arcade game. You are RBC-7, the last oxygen-carrying red cell in a body with sixty seconds to live. Ride the bloodstream, stay on the beat, and restart the heart.

![LAST BEAT title screen](screenshots/title.jpg)

## How to play

- **Story** (~90 s): three acts plus a finale. **Endless**: survive as long as you can.
- **Move**: mouse, touch drag, or WASD / arrow keys.
- **Surge**: Space, click, tap the SURGE button, or a second finger on touch. A surge on the beat is **PERFECT** (extra score, combo, oxygen, brief invulnerability); off the beat it is a weak shove on a cooldown.
- **Collect** cyan oxygen orbs, **avoid** dark clots and yellow crystals, and **pass gates** on the beat.
- **Finale — Restart the Heart**: hit 10 beats on the mark to win. Misses cost oxygen.
- **Pause**: Esc / P or the pause button. **Mute**: M or the speaker button.

## Acts

1. **The Artery** — oxygen is falling, follow the pulse.
2. **The Capillary** — narrower vessel, faster beat, more hazards.
3. **The Heart** — the pacemaker is going dark.
4. **Final Act — Restart the Heart** — ten beats, one more chance.

| Act II — The Capillary | Act III — The Heart |
| --- | --- |
| ![Act II](screenshots/act2-capillary.jpg) | ![Act III](screenshots/act3-heart.jpg) |

![Finale — Restart the Heart](screenshots/finale-restart-the-heart.jpg)

## What is in the build

- **Custom GLSL ES 3.00 renderer** — vessel SDF, plasma, bokeh, heart, player cell, finale rings and glow. No three.js, no textures, no external assets.
- **Procedural WebAudio soundtrack and SFX** — heartbeat music that follows each act's BPM and intensity, plus surge, hit, orb, gate, death and win cues.
- **Story and results** — SA NODE and RBC-7 subtitles, act cards, ranks, result overlay.
- **Share loop** — 1200×630 share-card PNG export, copy-result text, localStorage best scores, Endless mode.
- **Responsive** — desktop and mobile layouts, with an on-screen SURGE control on touch devices.

| Win — One More Beat | Share card (1200×630) |
| --- | --- |
| ![Win overlay](screenshots/win-one-more-beat.jpg) | ![Share card](screenshots/share-card.jpg) |

<p>
<img src="screenshots/mobile-title.jpg" width="260" alt="Mobile title">
<img src="screenshots/mobile-gameplay.jpg" width="260" alt="Mobile gameplay">
<img src="screenshots/mobile-act2.jpg" width="260" alt="Mobile Act II">
</p>

## Run locally

Download [`index.html`](index.html) and open it in any modern browser. No server, no network, no dependencies. Or serve the folder:

```
python3 -m http.server 8123
```

## Build

```
node build.mjs
```

`build.mjs` inlines `src/shaders.js`, `src/audio.js` and `src/game.js` into `src/index.template.html` to produce `index.html`.

## Files

- `index.html` — the built game (self-contained, ~145 KB).
- `src/index.template.html` — HTML/CSS/UI shell with shader, audio and game placeholders.
- `src/shaders.js` — GLSL scene shader.
- `src/audio.js` — procedural audio engine.
- `src/game.js` — game logic, WebGL2 renderer, UI, share cards.
- `build.mjs` — inlines the three sources into `index.html`.
- `tools/cdp.mjs` — small Chrome DevTools helper used during verification.
- `screenshots/` — captures from the verification runs.

## Verification notes

Checked in Chromium (headless SwiftShader and the Capy browser tool): title, How to Play, act cards, all three acts, finale, win overlay, death overlay, share-card export (1200×630 PNG), copy result, pause/resume, mute, endless mode, localStorage bests, and mobile layout with touch controls. Zero console errors across title → act card → play → finale → win → retry → death.

Caveat: headless SwiftShader throttles `requestAnimationFrame` to roughly 1.5 fps, so real-hardware frame rate was not measured. The game clock clamps `dt` to 0.05 s per frame, which keeps simulation stable at low frame rates.

## License

[MIT](LICENSE)
