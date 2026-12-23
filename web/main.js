(async () => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const canvas = $('gl');
  const FIXED = 1 / 60;
  const WARM_TICKS = 75;
  const N_RBC = 1500, N_PLT = 300, N_WBC = 3;
  const GRID_W = 96, GRID_H = 54;
  const PLUG_BINS = 96, GEOM_N = 256, STATS_N = 16;
  const HASH_BINS = 3600;
  const DEFAULT_SEED = 0xC0A95C1E;

  function fatal(message) {
    const box = $('fatal');
    if (box) {
      box.hidden = false;
      if (message) $('fatal-text').textContent = message;
    }
  }

  // ── Source shaders ────────────────────────────────────────────────────────

  const PASS_VS = `#version 300 es
out vec2 vUv;
void main() {
  vec2 q = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 4.0 - 1.0;
  vUv = q * 0.5 + 0.5;
  gl_Position = vec4(q, 0.0, 1.0);
}`;

  const BG_FS = `#version 300 es
precision highp float;
uniform vec2 uScreen;
uniform float uScale;
uniform sampler2D uGeom;
uniform sampler2D uGrid;
uniform float uFlowTime;
uniform vec4 uPoke;
out vec4 outColor;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 345.45));
  p += dot(p, p + 34.345);
  return fract(p.x * p.y);
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i), b = hash21(i + vec2(1.0, 0.0)), c = hash21(i + vec2(0.0, 1.0)), d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float fbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.03 + vec2(17.1, 9.2); a *= 0.5; }
  return s;
}

void main() {
  vec2 frag = vec2(gl_FragCoord.x, uScreen.y - gl_FragCoord.y);
  vec2 p = (frag - uScreen * 0.5) / uScale + vec2(96.0, 54.0);

  // Vessel walls at this x (final walls + how much of each wall is clot).
  vec4 geo = texture(uGeom, vec2(clamp(p.x / 192.0, 0.002, 0.998), 0.5));
  float top = geo.r, bot = geo.g, occT = geo.b, occB = geo.a;
  float topBase = top + occT, botBase = bot - occB;
  float dEdge = min(p.y - top, bot - p.y);       // positive inside the open lumen
  float baseEdge = min(p.y - topBase, botBase - p.y);

  // ── Dark organic tissue around the vessel ─────────────────────────────────
  float fib = fbm(p * vec2(0.085, 0.135) + vec2(3.1, 1.7));
  float fib2 = fbm(vec2(p.x * 0.30 + fib * 0.9, p.y * 0.21 + 4.2));
  float threads = smoothstep(0.50, 0.76, vnoise(vec2(p.x * 0.075 + fib2 * 1.9, p.y * 0.52 + 1.3)));
  float wallDepth = max(-dEdge, 0.0);
  vec3 wallCol = mix(vec3(0.070, 0.022, 0.044), vec3(0.016, 0.006, 0.019), smoothstep(0.0, 31.0, wallDepth) * 0.86);
  wallCol += vec3(0.135, 0.032, 0.070) * pow(fib, 1.7) * 0.55;
  wallCol += vec3(0.38, 0.085, 0.125) * threads * 0.17 * exp(-wallDepth * 0.075);
  wallCol *= 0.84 + 0.22 * fib2;

  // ── Aubergine plasma ──────────────────────────────────────────────────────
  float lumeH = max(bot - top, 4.0);
  float vc = clamp((p.y - (top + bot) * 0.5) / (lumeH * 0.5), -1.0, 1.0);
  float centerGlow = smoothstep(0.0, 1.0, 1.0 - abs(vc));
  float relEdge = max(dEdge, 0.0) / (lumeH * 0.5);
  float inner = smoothstep(0.0, 0.42, relEdge);
  float warp = fbm(vec2(p.x * 0.027 - uFlowTime * 0.050, p.y * 0.062 + 2.7));
  float swirl = fbm(vec2(p.x * 0.052 - uFlowTime * 0.105 + warp * 0.8, p.y * 0.127 + warp * 0.72 + 1.3));
  vec3 plasma = mix(vec3(0.050, 0.012, 0.112), vec3(0.118, 0.029, 0.212), smoothstep(0.0, 1.0, centerGlow) * 0.88);
  plasma += vec3(0.235, 0.055, 0.325) * pow(swirl, 1.45) * 0.56 * (0.32 + 0.68 * centerGlow);
  plasma *= mix(0.42, 1.0, inner);
  plasma += vec3(0.40, 0.085, 0.30) * (1.0 - inner) * 0.072;

  // Soft laminar streaks carried by the flow.
  vec2 sq = vec2(p.x * 0.047 - uFlowTime * 0.165, p.y * 0.39);
  float streakN = fbm(sq + vec2(fbm(sq * 0.72 + 1.1) * 1.35, 0.0));
  float streak = smoothstep(0.51, 0.80, streakN) * centerGlow;
  plasma += vec3(0.82, 0.28, 0.64) * streak * 0.12;
  float fine = smoothstep(0.66, 0.90, fbm(vec2(p.x * 0.092 - uFlowTime * 0.32, p.y * 0.86) + 11.0)) * centerGlow;
  plasma += vec3(0.88, 0.52, 0.84) * fine * 0.04;

  float inL = smoothstep(-0.65, 0.65, dEdge);
  vec3 col = mix(wallCol, plasma, inL);

  // ── The growing haemostatic plug ──────────────────────────────────────────
  float pt = 0.0, pb = 0.0;
  if (occT > 0.01) {
    pt = smoothstep(topBase - 0.32, topBase + 0.32, p.y) * (1.0 - smoothstep(top - 0.28, top + 0.42, p.y)) * smoothstep(0.01, 0.30, occT);
  }
  if (occB > 0.01) {
    pb = smoothstep(bot - 0.42, bot + 0.28, p.y) * (1.0 - smoothstep(botBase - 0.32, botBase + 0.32, p.y)) * smoothstep(0.01, 0.30, occB);
  }
  float plugMask = clamp(max(pt, pb), 0.0, 1.0);
  if (plugMask > 0.001) {
    float cn = fbm(p * vec2(0.42, 0.58) + vec2(4.0, 1.0));
    float lattice = smoothstep(0.55, 0.82, vnoise(vec2(p.x * 0.24 + cn * 2.2, p.y * 0.92 + 0.6)));
    vec2 cellq = p * 1.02;
    vec2 cf = fract(cellq) - 0.5;
    float speck = smoothstep(0.34, 0.15, length(cf)) * smoothstep(0.35, 0.66, vnoise(cellq * 1.9 + 3.0));
    vec3 clotCol = mix(vec3(0.17, 0.030, 0.050), vec3(0.43, 0.090, 0.072), cn);
    clotCol += vec3(0.95, 0.40, 0.16) * lattice * 0.23;
    clotCol += vec3(1.00, 0.68, 0.28) * speck * 0.33;
    clotCol *= 0.80 + 0.34 * cn;
    float surfaceEdge = exp(-abs(p.y - top) * 3.0) * smoothstep(0.0, 0.25, occT) + exp(-abs(p.y - bot) * 3.0) * smoothstep(0.0, 0.25, occB);
    clotCol += vec3(1.0, 0.42, 0.30) * surfaceEdge * 0.38;
    col = mix(col, clotCol, plugMask);
  }

  // ── Endothelium rim and warm inner glow ───────────────────────────────────
  float rim = exp(-abs(dEdge) * 2.5);
  col += vec3(1.0, 0.44, 0.50) * rim * 0.36;
  col += vec3(0.55, 0.16, 0.30) * exp(-max(dEdge, 0.0) * 0.42) * smoothstep(-2.0, 1.0, dEdge) * 0.10;

  // ── Chemistry: ADP bloom and injury ember ─────────────────────────────────
  vec2 guv = vec2(clamp(p.x / 192.0, 0.002, 0.998), clamp(p.y / 108.0, 0.002, 0.998));
  vec4 gt = texture(uGrid, guv);
  float adpC = gt.r;
  float injC = max(gt.g, gt.b);
  float sig = smoothstep(0.014, 0.34, adpC * 1.35);
  float sigNoise = 0.70 + 0.30 * vnoise(vec2(p.x * 0.33 - uFlowTime * 0.08, p.y * 0.40 + 1.7));
  float nearWall = exp(-max(dEdge, 0.0) * 0.060) * smoothstep(-24.0, -1.0, dEdge);
  col += vec3(1.0, 0.585, 0.175) * sig * (0.11 + 0.42 * nearWall) * sigNoise;
  col += vec3(1.0, 0.82, 0.48) * pow(sig, 2.4) * 0.10 * nearWall;
  col += vec3(1.0, 0.33, 0.17) * injC * exp(-abs(baseEdge) * 0.36) * 0.44;

  // ── Poke ripple (a short-lived gold ring at the wound) ────────────────────
  if (uPoke.z >= 0.0 && uPoke.z <= 1.2) {
    float age = clamp(uPoke.z, 0.0, 1.0);
    float rr = length(p - uPoke.xy);
    float waveR = uPoke.w * (0.25 + age * 1.95);
    float ring = smoothstep(0.42, 0.0, abs(rr - waveR)) * (1.0 - age);
    float flash = exp(-rr * rr / max(4.0, uPoke.w * uPoke.w * 0.6)) * max(0.0, 1.0 - age * 1.7);
    col += vec3(1.0, 0.68, 0.28) * ring * 0.88;
    col += vec3(1.0, 0.40, 0.26) * flash * 0.38;
  }

  // ── Lens vignette and a little film grain ─────────────────────────────────
  vec2 uv = frag / uScreen;
  float vr = clamp(length((uv - 0.5) * vec2(1.04, 0.92)) * 1.27, 0.0, 1.0);
  float vig = 1.0 - 0.52 * pow(vr, 1.8);
  col *= vig;
  col += (hash21(frag + 19.19) - 0.5) * 0.016;
  outColor = vec4(max(col, 0.0), 1.0);
}`;

  const CELL_VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 aPos;
layout(location=1) in vec4 aPose;
uniform vec2 uScreen;
uniform float uScale;
uniform float uRadius;
uniform float uBox;
uniform float uMode;
out vec2 vP;
out vec4 vPose;
flat out float vMode;
void main() {
  float qx = (gl_VertexID == 1 || gl_VertexID == 4 || gl_VertexID == 5) ? 1.0 : -1.0;
  float qy = (gl_VertexID >= 2) ? 1.0 : -1.0;
  vec2 q = vec2(qx, qy);
  vec2 world = aPos + q * uRadius * uBox;
  vec2 ndc = vec2((world.x - 96.0) * uScale * 2.0 / uScreen.x, -(world.y - 54.0) * uScale * 2.0 / uScreen.y);
  gl_Position = vec4(ndc, 0.0, 1.0);
  vP = q * uBox;
  vPose = aPose;
  vMode = uMode;
}`;

  const CELL_FS = `#version 300 es
precision highp float;
in vec2 vP;
in vec4 vPose;
flat in float vMode;
out vec4 outColor;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 345.45));
  p += dot(p, p + 34.345);
  return fract(p.x * p.y);
}

vec4 redCell(vec2 p, vec4 pose) {
  float angle = pose.x, tumble = pose.y, stretch = clamp(pose.z, 0.0, 0.6), shade = fract(pose.w);
  float ca = cos(angle), sa = sin(angle);
  vec2 q = vec2(ca * p.x + sa * p.y, -sa * p.x + ca * p.y);
  q.x /= (1.0 + stretch * 0.95);
  q.y /= (1.0 + stretch * 0.18);
  float face = abs(cos(tumble));
  float asp = mix(0.34, 1.0, smoothstep(0.0, 0.9, face));
  q.y /= asp;
  float r = length(q);
  float aa = 1.0 - smoothstep(0.885, 1.0, r);

  float h = sqrt(max(1.0 - r * r, 0.0));
  float dimple = face * exp(-r * r / 0.20);
  float bulge = clamp(1.0 / max(h, 0.28) - 2.55 * dimple, -2.35, 2.35);
  vec3 n = normalize(vec3(q.x * bulge, q.y * bulge, 1.0));
  vec3 L = normalize(vec3(-0.48, -0.55, 0.74));
  float diff = max(dot(n, L), 0.0);
  float spec = pow(max(dot(n, normalize(L + vec3(0.0, 0.0, 1.0))), 0.0), 34.0);
  float rim = smoothstep(0.78, 1.0, r);

  vec3 deep = vec3(0.37, 0.025, 0.060);
  vec3 mid = vec3(0.78, 0.072, 0.102);
  vec3 bright = vec3(1.05, 0.27, 0.175);
  vec3 col = mix(deep, mid, smoothstep(0.06, 0.72, diff));
  col = mix(col, bright, smoothstep(0.54, 1.0, diff) * 0.55);
  col += vec3(1.0, 0.74, 0.60) * spec * 0.92;
  col *= 1.0 - 0.23 * dimple;
  col += vec3(0.62, 0.050, 0.055) * rim * 0.38;
  col *= 0.86 + 0.26 * shade;

  float shA = (1.0 - smoothstep(0.58, 1.36, length(p - vec2(0.24, 0.29)))) * 0.36;
  vec3 shC = vec3(0.015, 0.002, 0.014);
  vec3 rgb = col * aa + shC * shA * (1.0 - aa);
  return vec4(rgb, aa + shA * (1.0 - aa));
}

vec4 platelet(vec2 p, vec4 pose) {
  float angle = pose.x, phase = pose.y, state = pose.z, act = clamp(pose.w, 0.0, 1.0);
  float ca = cos(angle), sa = sin(angle);
  vec2 q = vec2(ca * p.x + sa * p.y, -sa * p.x + ca * p.y);
  float l = length(q);
  float a = atan(q.y, q.x);
  float shape = 0.62 + 0.09 * sin(a * 3.0 + phase * 1.9) + 0.055 * sin(a * 5.0 - phase * 1.3);
  float edge = mix(0.58, 0.86, smoothstep(0.0, 0.9, act)) * shape;
  float aa = 1.0 - smoothstep(edge - 0.12, edge + 0.02, l);
  float rn = clamp(l / max(edge, 0.01), 0.0, 1.0);
  vec2 nq = q / max(edge, 0.01);
  float h = sqrt(max(1.0 - rn * rn, 0.0));
  vec3 n = normalize(vec3(nq.x * 0.82, nq.y * 0.82, 0.40 + h * 0.60));
  vec3 L = normalize(vec3(-0.48, -0.55, 0.74));
  float diff = max(dot(n, L), 0.0);
  float spec = pow(max(dot(n, normalize(L + vec3(0.0, 0.0, 1.0))), 0.0), 26.0);

  vec3 restCol = mix(vec3(0.36, 0.20, 0.075), vec3(0.83, 0.56, 0.24), smoothstep(0.0, 0.9, diff));
  restCol += vec3(1.0, 0.82, 0.55) * spec * 0.55;
  vec3 glowCol = mix(vec3(0.94, 0.47, 0.16), vec3(1.12, 0.84, 0.40), smoothstep(0.12, 0.9, diff));
  glowCol += vec3(1.0, 0.92, 0.70) * spec * 1.25;
  vec3 col = mix(restCol, glowCol, act);
  col *= 0.87 + 0.22 * hash21(floor(q * 5.0) + floor(phase * 3.0));

  float halo = exp(-l * l * 0.82) * act * 0.46;
  float spark = exp(-l * l * 7.5) * act * 0.30;
  float shA = (1.0 - smoothstep(0.50, 1.45, length(p - vec2(0.24, 0.28)))) * 0.18;
  vec3 shC = vec3(0.015, 0.002, 0.012);
  vec3 glow = vec3(1.05, 0.68, 0.24) * halo + vec3(1.0, 0.90, 0.62) * spark;
  float rgbA = aa + shA * (1.0 - aa);
  vec3 rgb = col * aa + shC * shA * (1.0 - aa) + glow;
  return vec4(rgb, clamp(rgbA, 0.0, 1.0));
}

vec4 whiteCell(vec2 p, vec4 pose) {
  float phase = pose.y;
  float wob = 0.026 * sin(phase * 1.4 + p.y * 1.8);
  vec2 q = vec2(p.x / (1.0 + wob), p.y / (1.0 - wob));
  float r = length(q);
  float body = 1.0 - smoothstep(0.86, 1.0, r);
  float rc = min(r, 1.0);
  float h = sqrt(max(1.0 - rc * rc, 0.0));
  vec3 n = normalize(vec3(q.x * 0.90, q.y * 0.90, 0.45 + h * 0.65));
  vec3 L = normalize(vec3(-0.48, -0.55, 0.74));
  float diff = max(dot(n, L), 0.0);
  float spec = pow(max(dot(n, normalize(L + vec3(0.0, 0.0, 1.0))), 0.0), 30.0);
  vec3 col = mix(vec3(0.29, 0.22, 0.50), vec3(0.78, 0.71, 0.93), smoothstep(0.05, 0.9, diff));
  col += vec3(0.95, 0.90, 1.0) * spec * 0.45;
  col += vec3(0.86, 0.72, 1.0) * smoothstep(0.34, 0.80, r) * (1.0 - smoothstep(0.86, 0.99, r)) * 0.22;

  float pa = phase * 0.45, ca = cos(pa), sa = sin(pa);
  vec2 nq = vec2(ca * q.x + sa * q.y, -sa * q.x + ca * q.y);
  float nuc = 0.0;
  nuc = max(nuc, 1.0 - smoothstep(0.14, 0.34, length(nq - vec2(-0.26, 0.10))));
  nuc = max(nuc, 1.0 - smoothstep(0.12, 0.31, length(nq - vec2(0.14, -0.18))));
  nuc = max(nuc, 1.0 - smoothstep(0.10, 0.25, length(nq - vec2(0.30, 0.22))));
  nuc = max(nuc, 1.0 - smoothstep(0.08, 0.19, length(nq - vec2(-0.03, 0.30))));
  float nucShade = clamp(0.38 + 0.42 * diff + 0.20 * h, 0.0, 1.0);
  vec3 nucCol = mix(vec3(0.20, 0.11, 0.42), vec3(0.52, 0.36, 0.82), nucShade);
  col = mix(col, nucCol, nuc * 0.74);

  float gran = smoothstep(0.66, 0.90, hash21(floor(q * 11.0) + floor(phase * 2.0)));
  col += vec3(0.75, 0.65, 1.0) * gran * 0.13 * (1.0 - nuc);

  float halo = exp(-r * r * 1.3) * 0.075;
  float shA = (1.0 - smoothstep(0.62, 1.38, length(p - vec2(0.20, 0.24)))) * 0.36;
  vec3 shC = vec3(0.012, 0.002, 0.014);
  vec3 rgb = col * body + shC * shA * (1.0 - body) + vec3(0.70, 0.60, 0.95) * halo * body;
  return vec4(rgb, body + shA * (1.0 - body));
}

void main() {
  if (vMode < 0.5) outColor = redCell(vP, vPose);
  else if (vMode < 1.5) outColor = platelet(vP, vPose);
  else outColor = whiteCell(vP, vPose);
}`;

  // Additive gold bloom drawn over the cells so the diffusing ADP cloud reads even where
  // red cells are packed tightly around the wound.
  const SIGNAL_FS = `#version 300 es
precision highp float;
uniform vec2 uScreen;
uniform float uScale;
uniform sampler2D uGrid;
uniform sampler2D uGeom;
uniform float uFlowTime;
out vec4 outColor;
float hash21(vec2 p) { p = fract(p * vec2(123.34, 345.45)); p += dot(p, p + 34.345); return fract(p.x * p.y); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i), b = hash21(i + vec2(1.0, 0.0)), c = hash21(i + vec2(0.0, 1.0)), d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float fbm(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 3; i++) { s += a * vnoise(p); p = p * 2.03 + vec2(13.1, 7.2); a *= 0.5; } return s; }
void main() {
  vec2 frag = vec2(gl_FragCoord.x, uScreen.y - gl_FragCoord.y);
  vec2 p = (frag - uScreen * 0.5) / uScale + vec2(96.0, 54.0);
  vec2 guv = vec2(clamp(p.x / 192.0, 0.002, 0.998), clamp(p.y / 108.0, 0.002, 0.998));
  vec4 gt = texture(uGrid, guv);
  vec4 geo = texture(uGeom, vec2(guv.x, 0.5));
  float top = geo.r, bot = geo.g;
  float dEdge = min(p.y - top, bot - p.y);
  float nearMask = smoothstep(-13.0, -1.0, dEdge);
  float adp = gt.r * 1.35;
  float sig = smoothstep(0.012, 0.33, adp);
  float smoke = 0.55 + 0.45 * fbm(vec2(p.x * 0.24 - uFlowTime * 0.11, p.y * 0.29 + fbm(p * 0.09 + 2.0) * 1.3));
  vec3 c = vec3(1.0, 0.60, 0.21) * sig * smoke * 0.34 * nearMask;
  float inj = max(gt.g, gt.b);
  c += vec3(1.0, 0.35, 0.18) * smoothstep(0.03, 0.55, inj) * exp(-abs(dEdge) * 0.75) * 0.24;
  outColor = vec4(c, 0.0);
}`;

  const BRIGHT_FS = `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform float uThresh;
in vec2 vUv;
out vec4 outColor;
void main() {
  vec3 c = texture(uTex, vUv).rgb;
  float l = max(c.r, max(c.g, c.b));
  float k = smoothstep(uThresh, uThresh + 0.38, l);
  outColor = vec4(c * k, 1.0);
}`;

  const BLUR_FS = `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform vec2 uDir;
in vec2 vUv;
out vec4 outColor;
void main() {
  vec3 c = texture(uTex, vUv).rgb * 0.227027;
  c += (texture(uTex, vUv + uDir * 1.384615).rgb + texture(uTex, vUv - uDir * 1.384615).rgb) * 0.316216;
  c += (texture(uTex, vUv + uDir * 3.230769).rgb + texture(uTex, vUv - uDir * 3.230769).rgb) * 0.070270;
  outColor = vec4(c, 1.0);
}`;

  const COMP_FS = `#version 300 es
precision highp float;
uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform float uBloomStrength;
in vec2 vUv;
out vec4 outColor;
float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 345.45));
  p += dot(p, p + 34.345);
  return fract(p.x * p.y);
}
void main() {
  vec3 scene = texture(uScene, vUv).rgb;
  vec3 bloom = texture(uBloom, vUv).rgb;
  vec3 col = scene + bloom * uBloomStrength;
  col = max(col, 0.0);
  col = col / (1.0 + 0.20 * max(col - 0.74, 0.0));
  col = clamp(col, 0.0, 1.0);
  col += (hash21(gl_FragCoord.xy + 3.7) - 0.5) / 255.0;
  outColor = vec4(col, 1.0);
}`;

  // ── DOM / UI state ────────────────────────────────────────────────────────

  const ui = {
    hint: $('hint'), milestone: $('milestone'), toast: $('toast'), about: $('about'),
    status: $('status'), statusText: $('status-text'),
    clotPct: $('clot-pct'), clotBar: $('clot-bar'), flowPct: $('flow-pct'), flowBar: $('flow-bar'),
    nRbc: $('n-rbc'), nPlt: $('n-plt'), nWbc: $('n-wbc'),
    seedLabel: $('seed-label'),
    flow: $('flow'), injury: $('injury'), hep: $('hep'),
    flowVal: $('flow-val'), injuryVal: $('injury-val'), hepVal: $('hep-val'),
  };
  const STATUS = ['FLOWING', 'INJURED', 'CLOTTING', 'SEALED'];

  function clamp(x, lo, hi) { return x < lo ? lo : x > hi ? hi : x; }
  function fmtInt(n) { return Math.round(n).toLocaleString('en-US'); }

  // Load shared parameters from the hash. Everything has a deterministic default.
  function readHash() {
    const q = new URLSearchParams(location.hash.replace(/^#/, ''));
    let seed = DEFAULT_SEED >>> 0;
    if (q.has('seed')) {
      const raw = q.get('seed').trim();
      const n = Number(raw);
      if (Number.isFinite(n)) seed = (Math.floor(n) >>> 0);
    }
    let sp = 1.0, ir = 5.0, hp = 0;
    if (q.has('speed')) { const n = Number(q.get('speed')); if (Number.isFinite(n)) sp = clamp(n, 0.35, 1.8); }
    if (q.has('injury')) { const n = Number(q.get('injury')); if (Number.isFinite(n)) ir = clamp(n, 3, 12); }
    if (q.has('hep')) hp = (q.get('hep') === '1' || q.get('hep') === 'on' || q.get('hep') === 'true') ? 1 : 0;
    return { seed, sp, ir, hp };
  }
  const initial = readHash();
  let seed = initial.seed >>> 0;
  let speedValue = initial.sp;
  let injuryRadius = initial.ir;
  let hepValue = initial.hp;

  function writeHashString() {
    const p = new URLSearchParams();
    p.set('seed', String(seed));
    p.set('speed', String(speedValue));
    p.set('injury', String(injuryRadius));
    p.set('hep', hepValue ? '1' : '0');
    return p.toString();
  }
  function syncHash() {
    try { history.replaceState(null, '', '#' + writeHashString()); } catch (_) { /* file:// or sandboxed */ }
    ui.seedLabel.textContent = '0x' + seed.toString(16).toUpperCase().padStart(8, '0');
  }

  function paintRange(input) {
    const lo = Number(input.min), hi = Number(input.max), v = Number(input.value);
    const pct = clamp((v - lo) / (hi - lo), 0, 1) * 100;
    input.style.setProperty('--val', pct + '%');
  }
  function syncControlLabels() {
    ui.flow.value = String(speedValue);
    ui.injury.value = String(injuryRadius);
    ui.hep.value = String(hepValue);
    ui.flowVal.textContent = Number(speedValue).toFixed(2) + '×';
    ui.injuryVal.textContent = Number(injuryRadius).toFixed(1);
    ui.hepVal.textContent = hepValue ? 'ON' : 'OFF';
    ui.hep.setAttribute('aria-valuetext', hepValue ? 'On — slows clotting' : 'Off');
    paintRange(ui.flow); paintRange(ui.injury); paintRange(ui.hep);
  }

  let toastTimer = 0;
  function toast(msg, ms) {
    ui.toast.textContent = msg;
    ui.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => ui.toast.classList.remove('show'), ms || 1800);
  }

  // ── WebGL setup ───────────────────────────────────────────────────────────

  const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, stencil: false, premultipliedAlpha: false, powerPreference: 'high-performance' });
  if (!gl) throw new Error('This browser could not create a WebGL 2 context. Try a recent desktop browser with hardware acceleration enabled.');

  function compileShader(type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh) || 'shader compile error';
      gl.deleteShader(sh);
      throw new Error('Shader failure: ' + log);
    }
    return sh;
  }
  function makeProgram(vsSrc, fsSrc) {
    const vs = compileShader(gl.VERTEX_SHADER, vsSrc);
    const fs = compileShader(gl.FRAGMENT_SHADER, fsSrc);
    const p = gl.createProgram();
    gl.attachShader(p, vs); gl.attachShader(p, fs); gl.linkProgram(p);
    gl.deleteShader(vs); gl.deleteShader(fs);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('Link failure: ' + (gl.getProgramInfoLog(p) || 'unknown'));
    const uniforms = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const info = gl.getActiveUniform(p, i);
      if (!info) continue;
      const name = info.name.replace(/\[0\]$/, '');
      uniforms[name] = gl.getUniformLocation(p, name);
    }
    return { program: p, uniforms };
  }

  const pBg = makeProgram(PASS_VS, BG_FS);
  const pCell = makeProgram(CELL_VS, CELL_FS);
  const pSignal = makeProgram(PASS_VS, SIGNAL_FS);
  const pBright = makeProgram(PASS_VS, BRIGHT_FS);
  const pBlur = makeProgram(PASS_VS, BLUR_FS);
  const pComp = makeProgram(PASS_VS, COMP_FS);

  const emptyVAO = gl.createVertexArray();
  const cellVAO = gl.createVertexArray();
  const cellVBO = gl.createBuffer();
  gl.bindVertexArray(cellVAO);
  gl.bindBuffer(gl.ARRAY_BUFFER, cellVBO);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 32, 0);
  gl.vertexAttribDivisor(0, 1);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 32, 16);
  gl.vertexAttribDivisor(1, 1);
  gl.bindVertexArray(null);
  gl.bindBuffer(gl.ARRAY_BUFFER, null);

  // Pick a float render target if this WebGL2 implementation can render to RGBA16F.
  const canHalfFloat = !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'));
  let targetFormat = canHalfFloat
    ? { internal: gl.RGBA16F, type: gl.HALF_FLOAT, hdr: true }
    : { internal: gl.RGBA8, type: gl.UNSIGNED_BYTE, hdr: false };
  let hdrEnabled = false;

  function makeTexture(internal, format, type, w, h, filter) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }
  function makeRT(w, h) {
    const tex = makeTexture(targetFormat.internal, gl.RGBA, targetFormat.type, w, h, gl.LINEAR);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { tex, fbo, w, h, ok };
  }
  // Probe RGBA16F renderability and fall back cleanly if the driver refuses it.
  if (targetFormat.hdr) {
    const test = makeRT(4, 4);
    hdrEnabled = test.ok;
    gl.deleteFramebuffer(test.fbo); gl.deleteTexture(test.tex);
    if (!test.ok) targetFormat = { internal: gl.RGBA8, type: gl.UNSIGNED_BYTE, hdr: false };
  }

  // Vessel geometry texture (256 x 1) and chemistry grid (96 x 54).
  const geomTex = makeTexture(gl.RGBA16F, gl.RGBA, gl.FLOAT, GEOM_N, 1, gl.LINEAR);
  const gridBytes = new Uint8Array(GRID_W * GRID_H * 4);
  const gridTex = makeTexture(gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, GRID_W, GRID_H, gl.LINEAR);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

  let sceneRT = null, bloomRT1 = null, bloomRT2 = null;
  let cw = 0, ch = 0, bw = 0, bh = 0;

  function disposeRT(t) { if (t) { gl.deleteFramebuffer(t.fbo); gl.deleteTexture(t.tex); } }
  function recreateTargets() {
    disposeRT(sceneRT); disposeRT(bloomRT1); disposeRT(bloomRT2);
    sceneRT = makeRT(cw, ch);
    bw = Math.max(1, cw >> 2); bh = Math.max(1, ch >> 2);
    bloomRT1 = makeRT(bw, bh);
    bloomRT2 = makeRT(bw, bh);
    if (!sceneRT.ok || !bloomRT1.ok || !bloomRT2.ok) throw new Error('WebGL could not create a render target on this device.');
  }

  function ensureCanvasSize() {
    const scaleCap = Math.min(window.devicePixelRatio || 1, 1.5, 2560 / Math.max(window.innerWidth, 1));
    const dpr = Math.max(0.6, scaleCap);
    const nw = Math.max(1, Math.round(window.innerWidth * dpr));
    const nh = Math.max(1, Math.round(window.innerHeight * dpr));
    if (nw === cw && nh === ch && sceneRT) return;
    cw = nw; ch = nh;
    canvas.width = cw; canvas.height = ch;
    recreateTargets();
  }

  // ── Blood WebAssembly core ────────────────────────────────────────────────

  async function loadWasm() {
    const data = $('wasm-data').textContent.trim();
    const raw = atob(data);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    const { instance } = await WebAssembly.instantiate(bytes, {});
    const W = instance.exports;
    if (W.__wasm_call_ctors) W.__wasm_call_ctors();
    return W;
  }
  const W = await loadWasm();
  if (!W.corpuscle_init || !W.corpuscle_step || !W.corpuscle_injure || !W.blood_alloc) throw new Error('The Blood WebAssembly module is missing a required export.');

  function allocFloats(n) {
    const ptr = W.blood_alloc(n * 4, 16) >>> 0;
    if (!ptr) throw new Error('WebAssembly allocation failed');
    return { ptr, n };
  }
  const NB = {
    rbc: allocFloats(N_RBC * 8),
    plt: allocFloats(N_PLT * 8),
    wbc: allocFloats(N_WBC * 8),
    grid: allocFloats(GRID_W * GRID_H * 4),
    plug: allocFloats(PLUG_BINS * 4),
    geom: allocFloats(GEOM_N * 4),
    stats: allocFloats(STATS_N),
    scratch: allocFloats(HASH_BINS + N_RBC),
  };
  const V = {};
  function bindViews() {
    const buf = W.memory.buffer;
    V.rbc = new Float32Array(buf, NB.rbc.ptr, NB.rbc.n);
    V.plt = new Float32Array(buf, NB.plt.ptr, NB.plt.n);
    V.wbc = new Float32Array(buf, NB.wbc.ptr, NB.wbc.n);
    V.grid = new Float32Array(buf, NB.grid.ptr, NB.grid.n);
    V.plug = new Float32Array(buf, NB.plug.ptr, NB.plug.n);
    V.geom = new Float32Array(buf, NB.geom.ptr, NB.geom.n);
    V.stats = new Float32Array(buf, NB.stats.ptr, NB.stats.n);
    V.scratch = new Uint32Array(buf, NB.scratch.ptr, NB.scratch.n);
  }
  bindViews();
  const SL = (name) => [NB[name].ptr, NB[name].n];

  function callInit(seedValue) {
    W.corpuscle_init(seedValue >>> 0, ...SL('rbc'), ...SL('plt'), ...SL('wbc'), ...SL('grid'), ...SL('plug'), ...SL('geom'), ...SL('stats'));
  }
  function callStep(step, sp, hp) {
    W.corpuscle_step(seed >>> 0, step >>> 0, sp, hp, ...SL('scratch'), ...SL('rbc'), ...SL('plt'), ...SL('wbc'), ...SL('grid'), ...SL('plug'), ...SL('geom'), ...SL('stats'));
  }
  function callInjure(x, r, side) {
    return W.corpuscle_injure(x, r, side >>> 0, ...SL('grid'), ...SL('plug'), ...SL('stats'));
  }

  // ── Simulation scheduling ────────────────────────────────────────────────

  let paused = false;
  let stepCount = 0;
  let acc = 0;
  let flowTime = 0;
  let prevPhase = -1;
  // Virtual clock for frame-by-frame launch-clip capture; null during normal real-time use.
  let captureNow = null;
  function clockNow() { return captureNow === null ? performance.now() : captureNow; }

  function runSimStep(sp, hp) {
    const s = sp === undefined ? speedValue : sp;
    const h = hp === undefined ? hepValue : hp;
    callStep(stepCount, s, h);
    stepCount += 1;
    // Visual flow streaks advance with the simulated hydraulic conductance, not wall time.
    const fl = clamp(V.stats[1], 0, 1);
    flowTime += FIXED * (0.20 + 0.80 * fl * s);
  }

  let hintUntil = 0;
  let milestoneOutAt = 0, milestoneHideAt = 0;

  function hideMilestone() {
    ui.milestone.hidden = true;
    ui.milestone.classList.remove('out');
  }
  function showMilestone(now) {
    ui.milestone.hidden = false;
    ui.milestone.classList.remove('out');
    void ui.milestone.offsetWidth;
    milestoneOutAt = now + 5200;
    milestoneHideAt = now + 6150;
  }

  function updateCounts() {
    ui.nRbc.textContent = fmtInt(V.stats[3] || N_RBC);
    ui.nPlt.textContent = fmtInt(V.stats[4] || N_PLT);
    ui.nWbc.textContent = fmtInt(V.stats[5] || N_WBC);
  }

  function resetWorld(nextSeed, now) {
    if (nextSeed !== undefined) seed = nextSeed >>> 0;
    drag = null;
    callInit(seed);
    stepCount = 0; acc = 0; flowTime = 0;
    prevPhase = -1;
    hideMilestone();
    pokeStart = -1;
    for (let i = 0; i < WARM_TICKS; i++) runSimStep(1.0, 0);
    prevPhase = clamp(Math.round(V.stats[2]), 0, 3);
    ui.hint.classList.remove('gone');
    hintUntil = now + 9000;
    updateCounts();
    syncHash();
    updateHud(now);
  }

  // ── Input: poke and drag the vessel wall ──────────────────────────────────

  function geomAt(x) {
    const G = V.geom;
    const f = clamp(x / 0.75 - 0.5, 0, 255);
    const i0 = Math.floor(f), i1 = Math.min(255, i0 + 1), t = f - i0;
    const a = i0 * 4, b = i1 * 4;
    return [G[a] + (G[b] - G[a]) * t, G[a + 1] + (G[b + 1] - G[a + 1]) * t];
  }
  function worldFromClient(clientX, clientY) {
    const r = canvas.getBoundingClientRect();
    const sc = r.width / 192;
    return {
      x: (clientX - r.left) / sc,
      y: 54 + (clientY - r.top - r.height * 0.5) / sc,
    };
  }
  function classifyPoke(w) {
    if (w.x < 5 || w.x > 187) return null;
    const g = geomAt(clamp(w.x, 0, 192));
    const top = g[0], bot = g[1];
    const inTop = w.y >= top - 14.5 && w.y <= top + 9.2;
    const inBot = w.y >= bot - 9.2 && w.y <= bot + 14.5;
    if (!inTop && !inBot) return null;
    if (inTop && inBot) return w.y <= (top + bot) * 0.5 ? 0 : 1;
    return inTop ? 0 : 1;
  }

  let pokeStart = -1, pokeX = 0, pokeY = 0, pokeR = 5;
  let drag = null;

  function applyInjury(wx, side, radius, now, silent) {
    const x = clamp(wx, 6, 186);
    const r = clamp(radius, 2.2, 17);
    callInjure(x, r, side);
    if (!silent) {
      const g = geomAt(x);
      pokeX = x; pokeY = side === 0 ? g[0] : g[1]; pokeR = r; pokeStart = now;
    }
    ui.hint.classList.add('gone');
    hintUntil = 0;
  }

  function onPointerMove(e) {
    const w = worldFromClient(e.clientX, e.clientY);
    if (!drag) {
      canvas.classList.toggle('hot', classifyPoke(w) !== null);
      return;
    }
    if (e.pointerId !== drag.id) return;
    const side = drag.side;
    const moved = Math.abs(w.x - drag.startX);
    const grow = clamp(moved / 26, 0, 1) * 0.95;
    const rNow = Math.min(17, injuryRadius * (1 + grow));
    const ex = clamp(w.x, 6, 186);
    const now = clockNow();
    if (ex - drag.lastApplyX > 0.55 || Math.abs(ex - drag.lastApplyX) > 0.55 || rNow - drag.lastRadius > 0.22) {
      applyInjury(ex, side, rNow, now, false);
      drag.points.push({ x: ex, r: rNow });
      if (drag.points.length > 70) drag.points.shift();
      drag.lastApplyX = ex;
      drag.lastRadius = rNow;
    }
  }
  function endDrag(e, canceled) {
    if (!drag || (e && e.pointerId !== drag.id)) return;
    const d = drag;
    drag = null;
    if (!canceled) {
      // Re-stamp the whole dragged segment at the final (larger) radius so the wound grows evenly.
      const pts = d.points;
      if (pts.length > 1) {
        const last = pts[pts.length - 1];
        const finalR = last.r;
        const a = d.startX, b = last.x;
        const span = Math.abs(b - a);
        if (span > 2) {
          const n = Math.min(28, Math.ceil(span / Math.max(2.4, finalR * 0.45)));
          for (let k = 0; k <= n; k++) {
            const x = a + (b - a) * (k / n);
            applyInjury(x, d.side, finalR, clockNow(), true);
          }
          applyInjury(b, d.side, finalR, clockNow(), false);
        }
      }
    }
    if (canvas.releasePointerCapture && d.id !== undefined) {
      try { canvas.releasePointerCapture(d.id); } catch (_) { /* pointer already released */ }
    }
  }
  function onPointerDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (drag) return;
    const w = worldFromClient(e.clientX, e.clientY);
    const side = classifyPoke(w);
    if (side === null) {
      toast('POKE CLOSER TO THE VESSEL WALL', 1400);
      return;
    }
    e.preventDefault();
    if (canvas.setPointerCapture) { try { canvas.setPointerCapture(e.pointerId); } catch (_) { } }
    const x0 = clamp(w.x, 6, 186);
    const now = clockNow();
    drag = { id: e.pointerId, side, startX: x0, lastApplyX: x0, lastRadius: injuryRadius, points: [{ x: x0, r: injuryRadius }] };
    applyInjury(x0, side, injuryRadius, now, false);
  }
  // A small ring drawn over the page so screen recordings made without an OS pointer can still
  // show where the poke happened. It is hidden for ordinary visitors.
  const clipCursor = $('clipcursor');
  let clipCursorOn = false;
  window.addEventListener('pointermove', (e) => {
    if (!clipCursorOn) return;
    clipCursor.style.left = e.clientX + 'px';
    clipCursor.style.top = e.clientY + 'px';
    const w = worldFromClient(e.clientX, e.clientY);
    clipCursor.classList.toggle('hot', classifyPoke(w) !== null);
  }, { passive: true });
  window.addEventListener('pointerdown', (e) => {
    if (!clipCursorOn) return;
    clipCursor.style.left = e.clientX + 'px';
    clipCursor.style.top = e.clientY + 'px';
    clipCursor.classList.add('down');
  }, { passive: true });
  window.addEventListener('pointerup', () => { if (clipCursorOn) clipCursor.classList.remove('down'); }, { passive: true });
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', (e) => endDrag(e, false));
  canvas.addEventListener('pointercancel', (e) => endDrag(e, true));
  canvas.addEventListener('pointerleave', () => { if (!drag) canvas.classList.remove('hot'); });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  // ── Controls, sheet, share, keyboard ─────────────────────────────────────

  function setFlow(v) { speedValue = clamp(Number(v), 0.35, 1.8); syncControlLabels(); syncHash(); }
  function setInjury(v) { injuryRadius = clamp(Number(v), 3, 12); syncControlLabels(); syncHash(); }
  function setHep(v, announce) {
    hepValue = v ? 1 : 0;
    syncControlLabels(); syncHash();
    if (announce) toast(hepValue ? 'HEPARIN ON · CLOTTING SLOWED' : 'HEPARIN OFF', 1700);
  }
  ui.flow.addEventListener('input', () => setFlow(ui.flow.value));
  ui.injury.addEventListener('input', () => setInjury(ui.injury.value));
  ui.hep.addEventListener('input', () => setHep(Number(ui.hep.value) >= 0.5, true));
  $('reset').addEventListener('click', () => {
    resetWorld(seed, performance.now());
    toast('DROP RESET · SEED 0x' + seed.toString(16).toUpperCase().padStart(8, '0'), 1500);
  });
  $('share').addEventListener('click', async () => {
    const url = location.href.split('#')[0] + '#' + writeHashString();
    let ok = false;
    try {
      if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(url); ok = true; }
    } catch (_) { ok = false; }
    if (!ok) {
      try {
        const ta = document.createElement('textarea');
        ta.value = url; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select(); ok = document.execCommand('copy'); ta.remove();
      } catch (_) { ok = false; }
    }
    if (ok) toast('LINK COPIED · THIS DROP REPLAYS', 1900);
    else { window.prompt('Copy this link to replay the drop:', url); }
  });
  function openAbout() {
    if (!ui.about.open) {
      syncHash();
      ui.about.showModal();
    }
  }
  $('info-btn').addEventListener('click', openAbout);
  $('close-about').addEventListener('click', () => ui.about.close());
  ui.about.addEventListener('click', (e) => { if (e.target === ui.about) ui.about.close(); });
  window.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (ui.about.open) return;
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA') {
      if (e.key === '?') { e.preventDefault(); openAbout(); }
      return;
    }
    if (e.key === 'r' || e.key === 'R') { e.preventDefault(); resetWorld(seed, performance.now()); toast('DROP RESET', 1100); }
    else if (e.key === 'h' || e.key === 'H') { e.preventDefault(); setHep(!hepValue, true); }
    else if (e.key === '?' || e.key === 'i' || e.key === 'I') { e.preventDefault(); openAbout(); }
  });

  // ── HUD ───────────────────────────────────────────────────────────────────

  function updateHud(now) {
    const phase = clamp(Math.round(V.stats[2]), 0, 3);
    const clotRaw = clamp(V.stats[0], 0, 1);
    const flow = clamp(V.stats[1], 0, 1);
    const clotShown = phase === 3 ? 1 : clotRaw;
    const clotPct = Math.round(clotShown * 100);
    const flowPct = Math.round(flow * 100);

    if (phase !== prevPhase) {
      if (phase === 3) showMilestone(now);
      else if (!ui.milestone.hidden) hideMilestone();
      prevPhase = phase;
    }
    ui.status.dataset.phase = String(phase);
    ui.statusText.textContent = STATUS[phase];
    ui.clotPct.textContent = clotPct + '%';
    ui.clotBar.style.width = (clotPct) + '%';
    ui.flowPct.textContent = flowPct + '%';
    ui.flowBar.style.width = (flowPct) + '%';

    if (!ui.milestone.hidden) {
      if (!ui.milestone.classList.contains('out') && now >= milestoneOutAt) ui.milestone.classList.add('out');
      if (now >= milestoneHideAt) hideMilestone();
    }
    if (!ui.hint.classList.contains('gone') && hintUntil > 0 && now >= hintUntil) ui.hint.classList.add('gone');
  }

  // ── Painting ──────────────────────────────────────────────────────────────

  function uploadFrameData(now) {
    // Vessel geometry (linear filtered half-float lookup).
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, geomTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, GEOM_N, 1, gl.RGBA, gl.FLOAT, V.geom);

    // Chemistry: pack ADP and injury fields into an 8-bit RGBA grid. Linear filtering smooths it.
    const g = V.grid;
    for (let i = 0, k = 0, n = GRID_W * GRID_H; i < n; i++, k += 4) {
      const gi = i * 4;
      const adp = g[gi + 2];
      g2[k] = adp <= 0 ? 0 : Math.min(255, Math.round(adp * 215));
      g2[k + 1] = g[gi] <= 0 ? 0 : Math.min(255, Math.round(g[gi] * 255));
      g2[k + 2] = g[gi + 1] <= 0 ? 0 : Math.min(255, Math.round(g[gi + 1] * 255));
      g2[k + 3] = 0;
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, gridTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, GRID_W, GRID_H, gl.RGBA, gl.UNSIGNED_BYTE, g2);

    // Poke ring uniforms.
    let age = -1;
    if (pokeStart >= 0) {
      age = (now - pokeStart) / 850;
      if (age > 1.2) { age = -1; pokeStart = -1; }
    }
    pokeVec[0] = pokeX; pokeVec[1] = pokeY; pokeVec[2] = age; pokeVec[3] = pokeR;
  }
  const g2 = new Uint8Array(GRID_W * GRID_H * 4);
  const pokeVec = new Float32Array(4);

  function drawFullscreen(rt, program) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, rt ? rt.fbo : null);
    if (rt) gl.viewport(0, 0, rt.w, rt.h);
    else gl.viewport(0, 0, cw, ch);
    gl.useProgram(program.program);
    gl.bindVertexArray(emptyVAO);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  function render(now) {
    ensureCanvasSize();
    uploadFrameData(now);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);

    // 1. Scene: plasma, walls, signal, plug → offscreen.
    gl.bindFramebuffer(gl.FRAMEBUFFER, sceneRT.fbo);
    gl.viewport(0, 0, cw, ch);
    gl.disable(gl.BLEND);
    gl.clearColor(0.06, 0.02, 0.08, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.useProgram(pBg.program);
    gl.uniform2f(pBg.uniforms.uScreen, cw, ch);
    gl.uniform1f(pBg.uniforms.uScale, cw / 192);
    gl.uniform1f(pBg.uniforms.uFlowTime, flowTime);
    gl.uniform4fv(pBg.uniforms.uPoke, pokeVec);
    gl.uniform1i(pBg.uniforms.uGrid, 0);
    gl.uniform1i(pBg.uniforms.uGeom, 1);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, gridTex);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, geomTex);
    gl.bindVertexArray(emptyVAO);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 2. Cells: red → white → platelets, all premultiplied over the plasma.
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(pCell.program);
    gl.uniform2f(pCell.uniforms.uScreen, cw, ch);
    gl.uniform1f(pCell.uniforms.uScale, cw / 192);
    gl.bindVertexArray(cellVAO);
    gl.bindBuffer(gl.ARRAY_BUFFER, cellVBO);

    const drawCells = (data, count, mode, radius, box) => {
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
      gl.uniform1f(pCell.uniforms.uMode, mode);
      gl.uniform1f(pCell.uniforms.uRadius, radius);
      gl.uniform1f(pCell.uniforms.uBox, box);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count);
    };
    drawCells(V.rbc, N_RBC, 0, 1.16, 1.60);
    drawCells(V.wbc, N_WBC, 2, 2.35, 1.46);
    drawCells(V.plt, N_PLT, 1, 0.62, 2.80);
    gl.bindVertexArray(null);

    // 2b. Additive gold ADP bloom over the cells (colour only; destination alpha stays 1).
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE);
    gl.useProgram(pSignal.program);
    gl.uniform2f(pSignal.uniforms.uScreen, cw, ch);
    gl.uniform1f(pSignal.uniforms.uScale, cw / 192);
    gl.uniform1f(pSignal.uniforms.uFlowTime, flowTime);
    gl.uniform1i(pSignal.uniforms.uGrid, 0);
    gl.uniform1i(pSignal.uniforms.uGeom, 1);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, gridTex);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, geomTex);
    drawFullscreen(sceneRT, pSignal);

    // 3. Bloom: threshold → blur horizontally/vertically twice.
    gl.disable(gl.BLEND);
    gl.useProgram(pBright.program);
    gl.uniform1i(pBright.uniforms.uTex, 0);
    gl.uniform1f(pBright.uniforms.uThresh, targetFormat.hdr ? 0.70 : 0.55);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, sceneRT.tex);
    drawFullscreen(bloomRT1, pBright);

    gl.useProgram(pBlur.program);
    gl.uniform1i(pBlur.uniforms.uTex, 0);
    const blur = (src, dst, dx, dy) => {
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, src.tex);
      gl.uniform2f(pBlur.uniforms.uDir, dx / bw, dy / bh);
      drawFullscreen(dst, pBlur);
    };
    blur(bloomRT1, bloomRT2, 1.0, 0.0);
    blur(bloomRT2, bloomRT1, 0.0, 1.0);
    blur(bloomRT1, bloomRT2, 1.75, 0.0);
    blur(bloomRT2, bloomRT1, 0.0, 1.75);

    // 4. Composite the lit scene and its bloom onto the screen.
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, cw, ch);
    gl.useProgram(pComp.program);
    gl.uniform1i(pComp.uniforms.uScene, 0);
    gl.uniform1i(pComp.uniforms.uBloom, 1);
    gl.uniform1f(pComp.uniforms.uBloomStrength, hdrEnabled ? 0.95 : 0.8);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, sceneRT.tex);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, bloomRT1.tex);
    drawFullscreen(null, pComp);
    gl.bindVertexArray(null);
  }

  // ── Test / automation hooks (harmless to the page; used by the headless check) ──

  function summary() {
    return {
      seed, phase: clamp(Math.round(V.stats[2]), 0, 3),
      clot: V.stats[0], flow: V.stats[1],
      rbc: Math.round(V.stats[3]), plt: Math.round(V.stats[4]), wbc: Math.round(V.stats[5]),
      activated: Math.round(V.stats[6]), adhered: Math.round(V.stats[7]), stuck: Math.round(V.stats[8]),
      adp: V.stats[9], target: V.stats[10], steps: stepCount,
      speed: speedValue, injury: injuryRadius, heparin: hepValue,
      hdr: hdrEnabled, canvas: [cw, ch],
    };
  }
  window.__corpuscle = {
    pause() { paused = true; acc = 0; return summary(); },
    resume() { paused = false; acc = 0; return summary(); },
    captureStart() { captureNow = 0; document.body.classList.add('capture'); paused = true; acc = 0; return true; },
    captureAt(ms) { captureNow = Number(ms) || 0; return captureNow; },
    captureEnd() { captureNow = null; document.body.classList.remove('capture'); paused = false; lastFrame = performance.now(); acc = 0; return true; },
    step(n, sp, hp) { const count = Math.max(0, Math.floor(n || 0)); for (let i = 0; i < count; i++) runSimStep(sp, hp); return summary(); },
    injure(x, r, side) { applyInjury(x, side === undefined ? 0 : side, r === undefined ? injuryRadius : r, performance.now(), false); return summary(); },
    reset(s) { paused = false; resetWorld(s, performance.now()); return summary(); },
    state: summary,
    screenToWorld(clientX, clientY) { return worldFromClient(clientX, clientY); },
    worldToScreen(x, y) {
      const r = canvas.getBoundingClientRect();
      const sc = r.width / 192;
      return { x: r.left + x * sc, y: r.top + r.height * 0.5 + (y - 54) * sc };
    },
    cursor(on) {
      clipCursorOn = !!on;
      clipCursor.hidden = !clipCursorOn;
      clipCursor.classList.remove('down', 'hot');
      return clipCursorOn;
    },
    title(on) {
      const el = $('titlecard');
      if (on) {
        el.hidden = false;
        void el.offsetWidth;
        el.classList.add('show');
      } else {
        el.classList.remove('show');
        setTimeout(() => { if (!el.classList.contains('show')) el.hidden = true; }, 1250);
      }
      return !!on;
    },
    wallAt(x) { const g = geomAt(clamp(x, 0, 192)); return { top: g[0], bottom: g[1] }; },
    bounds(x) { const g = geomAt(clamp(x, 0, 192)); return { top: g[0], bottom: g[1] }; },
  };

  // ── Boot, animation loop, resize ────────────────────────────────────────────

  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); toast('GRAPHICS CONTEXT LOST — RELOAD', 4000); });
  let resizeTimer = 0;
  window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { try { ensureCanvasSize(); } catch (e) { fatal(e.message); } }, 40); });
  document.addEventListener('visibilitychange', () => { acc = 0; });

  syncControlLabels();
  resetWorld(seed, performance.now());

  let lastFrame = performance.now();
  function frame(now) {
    requestAnimationFrame(frame);
    const dt = Math.min(0.075, Math.max(0, (now - lastFrame) / 1000));
    lastFrame = now;
    if (!paused && !document.hidden) {
      acc += dt;
      let sub = 0;
      while (acc >= FIXED && sub < 3) {
        runSimStep(speedValue, hepValue);
        acc -= FIXED;
        sub += 1;
      }
      if (sub === 3) acc = 0;
    } else {
      acc = 0;
    }
    try {
      const uiTime = captureNow === null ? now : captureNow;
      render(uiTime);
      updateHud(uiTime);
    } catch (err) {
      console.error(err);
      paused = true;
      fatal(err && err.message ? err.message : String(err));
    }
  }

  ensureCanvasSize();
  render(performance.now());
  updateHud(performance.now());
  requestAnimationFrame(frame);
})().catch((err) => {
  console.error(err);
  const box = document.getElementById('fatal');
  const txt = document.getElementById('fatal-text');
  if (box) { box.hidden = false; if (txt) txt.textContent = (err && err.message) ? err.message : String(err); }
});
