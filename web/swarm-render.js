/* CORPUSCLE: SWARM — custom WebGL2 3D renderer (v2 "next-level 3D").
 * Plain script (no imports, no external assets). Exposes window.SwarmRenderer.create(canvas, opts).
 * See swarm/ABI.md for the contract. All geometry/tube math mirrors the shared ABI formulas.
 *
 * Usage:
 *   var R = window.SwarmRenderer.create(canvas, { onReady, hdr });   // throws on failure
 *   R.ok                     -> true once the GL context, programs and targets are ready
 *   R.resize()               -> re-read the CSS size (render() also self-checks every frame)
 *   R.render(frame, timeMs)  -> draw one frame from the wasm buffers in `frame` (see ABI.md)
 *   R.project(x, y, z)       -> { x, y, visible } normalized [0..1], y down, exact camera of last render()
 *   R.info                   -> { hdr, renderer, software, msaa, samples, width, height, dpr, glError, api }
 *   R.dispose()              -> optional cleanup
 *
 * Optional extra opts: msaa (default 4 on hardware GL, 0 on software rasterizers), bloom (multiplier, default 1),
 * debug (fills info.glError after each render), hide ("bg,rbc,..." debugging aid for the probe), preserveDrawingBuffer.
 * Optional frame.story (0|1): cinematic pulled-back camera + depth-of-field/bokeh + chapter grade.
 *
 * Pipeline (v2):
 *   scene FBO (MSAA HDR): tissue backdrop -> halo shell -> back wall -> 1600 instanced 3D biconcave RBC meshes
 *     -> 220 3D gold platelets -> plasma dust -> swarm additive halos -> breach impostors -> 3D spheres
 *     (clot fibrin lumps, leaking droplets, WBC silhouettes, swarm cores)
 *   resolve -> glass pass (scene copy + inner membrane + outer wall with screen-space refraction/Fresnel)
 *   -> bloom (quarter + eighth) + anamorphic horizontal streak + DOF blur -> composite
 *   (ACES tonemap, chromatic aberration, DOF mix, bloom/streak, danger/win/lose/story grade, vignette, grain).
 * RGBA16F targets when EXT_color_buffer_float is present, clean RGBA8 fallback.
 */
(function () {
  'use strict';

  var TAU = Math.PI * 2;
  var N_RBC = 1600, N_PLT = 220, N_SWARM = 32, N_BREACH = 7;
  var LINE_N = 28;
  var MAX_SPH = 800;

  // ------------------------------------------------------------------ shared tube geometry
  function centerY(x) { return 1.10 * Math.sin(0.21 * x) + 0.45 * Math.sin(0.43 * x + 0.6); }
  function centerZ(x) { return 0.70 * Math.sin(0.17 * x + 0.9); }
  function radiusAt(x) { var d = (x - 2.5) / 4.2; return 4.15 - 0.85 * Math.exp(-d * d) + 0.25 * Math.sin(0.33 * x + 0.5); }
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function num(v, d) { return (typeof v === 'number' && isFinite(v)) ? v : d; }
  function fract(x) { return x - Math.floor(x); }
  function hash1(n) { var s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); }
  function smooth(a, b, x) { var t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }

  // ------------------------------------------------------------------ mat4 helpers (column-major)
  function mat4Perspective(out, fovy, aspect, near, far) {
    var f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
    out[0] = f / aspect; out[1] = 0; out[2] = 0; out[3] = 0;
    out[4] = 0; out[5] = f; out[6] = 0; out[7] = 0;
    out[8] = 0; out[9] = 0; out[10] = (far + near) * nf; out[11] = -1;
    out[12] = 0; out[13] = 0; out[14] = 2 * far * near * nf; out[15] = 0;
    return out;
  }
  function mat4LookAt(out, ex, ey, ez, cx, cy, cz, ux, uy, uz) {
    var zx = ex - cx, zy = ey - cy, zz = ez - cz;
    var zl = Math.hypot(zx, zy, zz) || 1; zx /= zl; zy /= zl; zz /= zl;
    var xx = uy * zz - uz * zy, xy = uz * zx - ux * zz, xz = ux * zy - uy * zx;
    var xl = Math.hypot(xx, xy, xz) || 1; xx /= xl; xy /= xl; xz /= xl;
    var yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
    out[0] = xx; out[1] = yx; out[2] = zx; out[3] = 0;
    out[4] = xy; out[5] = yy; out[6] = zy; out[7] = 0;
    out[8] = xz; out[9] = yz; out[10] = zz; out[11] = 0;
    out[12] = -(xx * ex + xy * ey + xz * ez);
    out[13] = -(yx * ex + yy * ey + yz * ez);
    out[14] = -(zx * ex + zy * ey + zz * ez);
    out[15] = 1;
    return out;
  }
  function mat4Mul(out, a, b) {
    for (var c = 0; c < 4; c++) {
      var b0 = b[c * 4], b1 = b[c * 4 + 1], b2 = b[c * 4 + 2], b3 = b[c * 4 + 3];
      out[c * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
      out[c * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
      out[c * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
      out[c * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
    }
    return out;
  }

  // ------------------------------------------------------------------ GLSL shared chunks
  var NOISE = [
    'float ss(float a, float b, float x){ float t = clamp((x - a) / (b - a), 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }',
    'float hash11(float p){ p = fract(p * 0.1031); p += p * 34.7; p *= p + 33.33; p *= p + p; return fract(p); }',
    'float hash21(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }',
    'vec2 hash22(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.xx + p3.yz) * p3.zy); }',
    'float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); float a = hash21(i), b = hash21(i + vec2(1.0, 0.0)), c = hash21(i + vec2(0.0, 1.0)), d = hash21(i + vec2(1.0, 1.0)); return mix(mix(a, b, f.x), mix(c, d, f.x), f.y); }',
    'float fbm(vec2 p){ float s = 0.0, a = 0.5; mat2 m = mat2(1.6, 1.2, -1.2, 1.6); for (int i = 0; i < 4; i++){ s += a * vnoise(p); p = m * p + vec2(11.3, 7.1); a *= 0.5; } return s; }'
  ].join('\n');

  var VS_FULL = `#version 300 es
out vec2 vUv;
void main(){
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

  // ------------------------------------------------------------------ background: living tissue + bokeh layers
  var FS_BG = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 outColor;
uniform float uTime, uAspect, uPx, uPy, uStory;
uniform int uLineN;
uniform vec3 uLine[${LINE_N}];
${NOISE}
void main(){
  float t = uTime;
  vec2 u = vec2(vUv.x * uAspect, vUv.y);
  vec2 uq = u + vec2(-uPx * 0.05, uPy * 0.05) * (1.0 - 0.6 * uStory);
  vec2 p = uq * vec2(2.1, 2.4);
  vec2 w = vec2(fbm(p + vec2(t * 0.020, 0.0)), fbm(p + vec2(5.2, 1.3) - vec2(0.0, t * 0.016)));
  float f = fbm(p * 1.35 + w * 1.8 + vec2(0.0, t * 0.012));
  float f2 = fbm(p * 3.3 - w * 0.8 + 9.1);
  vec3 cDeep = vec3(0.014, 0.004, 0.026);
  vec3 cMid  = vec3(0.060, 0.013, 0.078);
  vec3 cWarm = vec3(0.140, 0.028, 0.072);
  vec3 col = mix(cDeep, cMid, ss(0.20, 0.75, f));
  col = mix(col, cWarm, ss(0.50, 0.98, f2) * 0.55);
  float rn = abs(fbm(p * 2.2 + w * 1.3 + 3.7) - 0.5);
  col += vec3(0.17, 0.035, 0.07) * ss(0.030, 0.0, rn) * 0.50;
  // organic cell field (far layer, soft)
  {
    vec2 g = uq * vec2(6.2, 7.6);
    vec2 gi = floor(g), gf = fract(g);
    float d1 = 9.0, d2 = 9.0;
    for (int j = -1; j <= 1; j++){
      for (int i = -1; i <= 1; i++){
        vec2 o = vec2(float(i), float(j));
        vec2 h = hash22(gi + o);
        vec2 c = o + 0.5 + 0.42 * sin(t * 0.42 + 6.2831 * h) - gf;
        float d = dot(c, c);
        if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) { d2 = d; }
      }
    }
    float e = sqrt(d2) - sqrt(d1);
    float memb = ss(0.11, 0.015, e);
    float core = ss(0.46, 0.02, sqrt(d1));
    col += vec3(0.062, 0.018, 0.066) * core * 0.85;
    col += vec3(0.20, 0.058, 0.115) * memb * 0.45;
    col *= 1.0 - 0.22 * memb;
  }
  // pseudo-3D bokeh orbs (near layer, depth-parallaxed with pointer)
  {
    vec2 g = (uq + vec2(uPx * 0.06, -uPy * 0.05)) * vec2(2.6, 3.1) + 2.3;
    vec2 gi = floor(g), gf = fract(g);
    for (int j = -1; j <= 1; j++){
      for (int i = -1; i <= 1; i++){
        vec2 o = vec2(float(i), float(j));
        vec2 h = hash22(gi + o + 11.0);
        vec2 c = o + 0.5 + 0.35 * sin(t * 0.33 + 6.2831 * h) - gf;
        float d = length(c);
        float disc = ss(0.34, 0.20, d);
        float ring = exp(-pow((d - 0.28) / 0.055, 2.0));
        float tint = h.x;
        vec3 bc = mix(vec3(0.30, 0.075, 0.20), vec3(0.42, 0.14, 0.09), tint);
        col += bc * (disc * 0.085 + ring * 0.10) * (0.6 + 0.4 * sin(t * 0.6 + h.y * 9.0));
      }
    }
  }
  // warm glow around projected vessel
  float dmin = 1e3;
  for (int i = 0; i < ${LINE_N - 1}; i++){
    if (i >= uLineN - 1) break;
    vec2 a = uLine[i].xy, b = uLine[i + 1].xy;
    vec2 pa = uq - a, ba = b - a;
    float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-7), 0.0, 1.0);
    float d = length(pa - ba * h) - mix(uLine[i].z, uLine[i + 1].z, h);
    if (d < dmin) dmin = d;
  }
  float db = max(dmin, 0.0);
  col += vec3(0.85, 0.17, 0.20) * exp(-db * 15.0) * 0.26;
  col += vec3(0.36, 0.055, 0.17) * exp(-db * 2.8) * 0.20;
  // soft volumetric light shafts from upper-left
  float sha = 0.0;
  for (int i = 0; i < 3; i++){
    float fi = float(i);
    float ang = 0.55 + fi * 0.42;
    vec2 dir = vec2(cos(ang), sin(ang));
    float cross2 = dot(uq - vec2(-0.15, 1.15), vec2(-dir.y, dir.x));
    sha += exp(-pow((cross2 - 0.10 * sin(t * 0.11 + fi * 2.3)) / (0.10 + 0.05 * fi), 2.0)) * (0.5 + 0.5 * sin(t * 0.21 + fi * 1.7));
  }
  col += vec3(0.42, 0.14, 0.20) * sha * 0.031;
  vec2 vc = vUv - 0.5;
  col *= 1.0 - 0.35 * ss(0.35, 0.95, length(vc * vec2(1.1, 1.35)));
  col += (hash21(gl_FragCoord.xy + fract(t)) - 0.5) * 0.004;
  outColor = vec4(max(col, 0.0), 1.0);
}`;

  // ------------------------------------------------------------------ tube (mesh) shaders
  var VS_TUBE = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec3 aUv;
uniform mat4 uView, uProj;
out vec3 vWorld; out vec3 vNormal; out vec3 vUv;
void main(){
  vWorld = aPos; vNormal = aNormal; vUv = aUv;
  gl_Position = uProj * uView * vec4(aPos, 1.0);
}`;

  var FS_HALO = `#version 300 es
precision highp float;
in vec3 vWorld; in vec3 vNormal; in vec3 vUv;
out vec4 outColor;
uniform vec3 uCam;
void main(){
  vec3 N = normalize(vNormal);
  vec3 V = normalize(uCam - vWorld);
  float f = 1.0 - abs(dot(N, V));
  float g = pow(f, 3.4);
  float endFade = 1.0 - smoothstep(21.0, 30.0, abs(vUv.x));
  vec3 col = vec3(0.95, 0.22, 0.27) * g * 0.28 + vec3(0.42, 0.06, 0.22) * pow(f, 3.0) * 0.055;
  col *= endFade;
  outColor = vec4(col, 1.0);
}`;

  var FS_BACK = `#version 300 es
precision highp float;
in vec3 vWorld; in vec3 vNormal; in vec3 vUv;
out vec4 outColor;
uniform vec3 uCam; uniform float uTime;
${NOISE}
void main(){
  vec3 N = normalize(vNormal);
  vec3 V = normalize(uCam - vWorld);
  float ndv = dot(N, V);
  if (ndv > 0.0) discard; // far (inner) half only
  float ndvi = -ndv;
  float t = uTime;
  float s = vUv.x, ang = vUv.y;
  vec2 ca = vec2(cos(ang), sin(ang));
  vec2 tp = vec2(s * 0.42 + t * 0.03, ang * 2.0);
  float f = fbm(tp + ca * 0.7);
  float f2 = fbm(tp * 2.6 + vec2(3.3, 1.7) - vec2(t * 0.05, 0.0));
  vec3 cA = vec3(0.016, 0.005, 0.028);
  vec3 cB = vec3(0.062, 0.012, 0.044);
  vec3 cC = vec3(0.150, 0.028, 0.058);
  vec3 col = mix(cA, cB, ss(0.22, 0.78, f));
  col = mix(col, cC, ss(0.55, 0.96, f2) * 0.42);
  // endothelial cobblestone cells
  vec2 g = vec2(ang * 7.0, s * 0.62);
  vec2 gi = floor(g), gf = fract(g);
  float d1 = 9.0, d2 = 9.0;
  for (int j = -1; j <= 1; j++){
    for (int i = -1; i <= 1; i++){
      vec2 o = vec2(float(i), float(j));
      vec2 h = hash22(gi + o);
      vec2 c = o + 0.5 + 0.38 * sin(h * 6.28 + s * 0.11) - gf;
      float d = dot(c, c);
      if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) { d2 = d; }
    }
  }
  float e = sqrt(d2) - sqrt(d1);
  float memb = ss(0.10, 0.02, e);
  float core = ss(0.42, 0.03, sqrt(d1));
  col += vec3(0.070, 0.014, 0.040) * core * 0.60;
  col += vec3(0.21, 0.045, 0.085) * memb * 0.55;
  col *= 1.0 - 0.25 * memb;
  // longitudinal vessels
  float vn = abs(vnoise(vec2(ang * 6.5 + 3.0, s * 0.26 + t * 0.10)) - 0.5);
  col += vec3(0.24, 0.035, 0.065) * ss(0.040, 0.0, vn) * 0.50;
  // drifting plasma wisps on far wall
  float wisp = vnoise(vec2(s * 0.30 - t * 0.85, ang * 2.1 + 1.6 * sin(s * 0.24 + t * 0.18)));
  wisp = pow(wisp, 3.2);
  col += vec3(0.40, 0.070, 0.105) * wisp * 0.50 * (0.30 + 0.70 * ndvi);
  col *= (0.55 + 0.62 * ndvi) * (0.72 + 0.40 * exp(-pow(s / 16.0, 2.0)));
  float dist = length(uCam - vWorld);
  float fog = smoothstep(23.0, 55.0, dist);
  col = mix(col, vec3(0.032, 0.008, 0.042), fog * 0.66);
  float endFade = 1.0 - smoothstep(20.0, 29.5, abs(s));
  col *= 0.35 + 0.65 * endFade;
  col += (hash21(gl_FragCoord.xy) - 0.5) * 0.003;
  outColor = vec4(max(col, 0.0), 1.0);
}`;

  // Glassy thick-walled capillary: screen-space refraction + Fresnel + specular streak + thickness rim.
  var FS_GLASS = `#version 300 es
precision highp float;
in vec3 vWorld; in vec3 vNormal; in vec3 vUv;
out vec4 outColor;
uniform vec3 uCam; uniform float uTime, uFlow, uInner, uStory, uHold;
uniform sampler2D uScene; uniform vec2 uRes;
${NOISE}
void main(){
  vec3 N = normalize(vNormal);
  vec3 V = normalize(uCam - vWorld);
  float ndv = dot(N, V);
  if (ndv < 0.0) discard; // camera-facing half only
  float t = uTime * uFlow;
  float s = vUv.x, ang = vUv.y;
  float ndc = clamp(ndv, 0.0, 1.0);
  float fres = pow(1.0 - ndc, 3.0);
  float fresSoft = pow(1.0 - ndc, 1.5);
  // screen-space refraction of the rendered scene behind the membrane
  vec2 off = N.xy * (0.020 + 0.050 * fres) * (1.0 - 0.55 * uInner);
  off += vec2(sin(ang * 7.0 + s * 0.8 + t * 1.3), cos(ang * 5.0 - s * 0.5)) * 0.0022;
  vec2 uvC = gl_FragCoord.xy / uRes;
  float ca = 0.12 + 0.35 * fres;
  vec3 refr;
  refr.r = texture(uScene, clamp(uvC + off * (1.0 + ca), 0.001, 0.999)).r;
  refr.g = texture(uScene, clamp(uvC + off, 0.001, 0.999)).g;
  refr.b = texture(uScene, clamp(uvC + off * (1.0 - ca), 0.001, 0.999)).b;
  // plasma flow shimmer
  vec2 fp = vec2(s * 0.62 - t * 7.0, ang * 3.0);
  float streak = vnoise(fp) * vnoise(vec2(fp.x * 0.45 - 3.0, fp.y * 1.7 + 4.0));
  streak = ss(0.20, 0.62, streak);
  float fil = ss(0.020, 0.0, abs(vnoise(vec2(ang * 11.0 + s * 0.25, s * 0.42 - t * 2.6)) - 0.5));
  float ridge = 0.5 + 0.5 * sin(s * 6.5 + sin(ang * 3.0 + s * 0.35) * 1.3);
  float ridgeGlow = pow(ridge, 10.0);
  // lights
  vec3 L1 = normalize(vec3(-0.35, 0.85, 0.55));
  vec3 H1 = normalize(L1 + V);
  float ndh = max(dot(N, H1), 0.0);
  float spec = pow(ndh, 190.0);
  float gloss = pow(ndh, 32.0) * (0.50 + 0.50 * vnoise(vec2(s * 0.55 - t * 1.6, 2.0 + ang * 0.5)));
  float sheen = pow(ndh, 14.0);
  vec3 L2 = normalize(vec3(0.55, -0.55, 0.62));
  float spec2 = pow(max(dot(N, normalize(L2 + V)), 0.0), 26.0);
  float upBias = 0.62 + 0.38 * N.y;
  // thick-wall edge glow: inner wall has stronger grazing rim (sees the wall cross-section)
  float wallRim = mix(fres, pow(1.0 - ndc, 4.5) * 2.4, 1.0) * (1.0 + 1.3 * uInner);
  vec3 rimCol = mix(vec3(1.10, 0.30, 0.38), vec3(1.35, 0.52, 0.42), uInner);
  vec3 specCol = vec3(1.0, 0.78, 0.70);
  vec3 glowCol = vec3(1.0, 0.30, 0.28);
  vec3 add = vec3(0.0);
  add += rimCol * wallRim * 0.42 * upBias;
  add += specCol * (spec * 0.62 + gloss * 0.42 + spec2 * 0.11);
  add += vec3(0.80, 0.18, 0.22) * sheen * 0.022 * upBias;
  add += glowCol * streak * (0.018 + 0.32 * fres) * 0.20;
  add += vec3(1.0, 0.55, 0.46) * fil * (0.018 + 0.25 * fres) * 0.18;
  add += vec3(1.0, 0.44, 0.32) * ridgeGlow * fres * 0.07;
  add += vec3(1.6, 0.85, 0.42) * (0.010 + 0.035 * uHold) * fil * (0.3 + 0.7 * fres);
  add *= 0.82;
  // membrane tint / opacity (inner wall is thinner and a bit more translucent)
  vec3 tint = mix(vec3(0.92, 0.70, 0.82), vec3(0.86, 0.52, 0.62), uInner);
  float alpha = clamp((0.055 + 0.26 * fres + 0.12 * streak * (0.35 + fres) + 0.06 * fil + spec * 0.40) * (0.72 + 0.45 * uInner), 0.0, 0.62);
  alpha = mix(alpha, 0.019 + 0.22 * fres, 0.55); // keep the lumen readable: mostly transparent glass
  vec3 base = vec3(0.20, 0.030, 0.075) * (0.35 + 0.65 * upBias);
  vec3 col = refr * tint * alpha + base * alpha + add;
  float endFade = 1.0 - smoothstep(20.0, 29.5, abs(s));
  col *= 0.15 + 0.85 * endFade;
  alpha *= 0.3 + 0.7 * endFade;
  outColor = vec4(max(col, 0.0), alpha);
}`;

  var FS_COPY = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 outColor;
uniform sampler2D uTex;
void main(){ outColor = vec4(texture(uTex, vUv).rgb, 1.0); }`;

  // ------------------------------------------------------------------ 3D instanced red cells / gold platelets
  var VS_CELL = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aVPos;
layout(location = 1) in vec4 aVNor; // nx,ny,nz, radial
layout(location = 2) in vec3 aPos;
layout(location = 3) in vec4 aA;    // phase, stretch, shade, size
layout(location = 4) in vec4 aB;    // s, angle, radial, speedNorm
layout(location = 5) in float aSalt;
uniform mat4 uView, uProj;
uniform float uTime, uGold;
out vec3 vN; out vec3 vW; out vec3 vLocal;
out float vR, vShade, vSalt, vDepth, vFog, vAxial;
void main(){
  float phase = aA.x;
  float stretch = clamp(aA.y, 0.0, 0.6);
  float shade = clamp(aA.z, 0.0, 1.0);
  float size = aA.w;
  float salt = aSalt;
  // object-space scale (gold platelets are thinner)
  vec3 p = aVPos;
  vec3 n = aVNor.xyz;
  float thick = mix(1.0, 0.58, uGold);
  p.y *= thick;
  n.y *= inversesqrt(thick);
  p *= size * mix(0.94, 0.92, uGold);
  // 3D tumble: rotate around X, Z, Y driven by phase & salt
  float a1 = phase * 1.35 + salt * 5.3;
  float c1 = cos(a1), s1 = sin(a1);
  float a2 = phase * 0.92 + salt * 2.9 + 0.7;
  float c2 = cos(a2), s2 = sin(a2);
  float a3 = phase * 0.55 + salt * 2.1 + uTime * 0.12;
  float c3 = cos(a3), s3 = sin(a3);
  vec3 q = vec3(p.x, c1 * p.y - s1 * p.z, s1 * p.y + c1 * p.z);
  n = vec3(n.x, c1 * n.y - s1 * n.z, s1 * n.y + c1 * n.z);
  q = vec3(c2 * q.x - s2 * q.y, s2 * q.x + c2 * q.y, q.z);
  n = vec3(c2 * n.x - s2 * n.y, s2 * n.x + c2 * n.y, n.z);
  q = vec3(c3 * q.x + s3 * q.z, q.y, -s3 * q.x + c3 * q.z);
  n = vec3(c3 * n.x + s3 * n.z, n.y, -s3 * n.x + c3 * n.z);
  // flow stretch along vessel axis (world X)
  float sx = 1.0 + stretch * 1.25;
  q.x *= sx; q.y *= inversesqrt(sx); q.z *= inversesqrt(sx);
  n.x /= sx; n.y *= sqrt(sx); n.z *= sqrt(sx);
  vec3 world = aPos + q;
  vec4 vp = uView * vec4(world, 1.0);
  float dist = -vp.z;
  gl_Position = uProj * vp;
  vN = n; vW = world; vLocal = aVPos;
  vR = aVNor.w; vShade = shade; vSalt = salt;
  vDepth = mix(0.42, 1.0, smoothstep(38.5, 26.5, dist));
  vFog = smoothstep(30.0, 58.0, dist);
  vAxial = 1.0 - smoothstep(17.0, 31.0, abs(aB.x));
}`;

  var FS_CELL = `#version 300 es
precision highp float;
in vec3 vN; in vec3 vW; in vec3 vLocal;
in float vR, vShade, vSalt, vDepth, vFog, vAxial;
out vec4 outColor;
uniform vec3 uCam; uniform float uTime, uGold;
float ss(float a, float b, float x){ float t = clamp((x - a) / (b - a), 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }
float vnoise2(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); float a = fract(sin(dot(i, vec2(127.1, 311.7))) * 43758.5453); float b = fract(sin(dot(i + vec2(1.0, 0.0), vec2(127.1, 311.7))) * 43758.5453); float c = fract(sin(dot(i + vec2(0.0, 1.0), vec2(127.1, 311.7))) * 43758.5453); float d = fract(sin(dot(i + vec2(1.0, 1.0), vec2(127.1, 311.7))) * 43758.5453); return mix(mix(a, b, f.x), mix(c, d, f.x), f.y); }
void main(){
  vec3 N = normalize(vN);
  vec3 V = normalize(uCam - vW);
  vec3 L = normalize(vec3(-0.42, 0.68, 0.60));
  vec3 L2 = normalize(vec3(0.68, -0.22, 0.70));
  float ndv = max(dot(N, V), 0.0);
  float fres = pow(1.0 - ndv, 2.6);
  float r = vR;
  if (uGold < 0.5) {
    // --- red blood cell: wrapped SSS crimson + central pallor + wet specular + rim
    float wrap = clamp((dot(N, L) + 0.52) / 1.52, 0.0, 1.0);
    float wrap2 = clamp((dot(N, L2) + 0.45) / 1.45, 0.0, 1.0);
    float thick = exp(-pow((r - 0.58) / 0.25, 2.0));
    float pall = exp(-pow(r / 0.36, 2.0));
    vec3 deep = vec3(0.085, 0.002, 0.011);
    vec3 mid  = vec3(0.44, 0.015, 0.023);
    vec3 pallor = vec3(0.60, 0.070, 0.056);
    vec3 base = mix(mid, deep, thick * 0.82);
    base *= 0.24 + 0.98 * wrap + 0.20 * wrap2;
    base = mix(base, pallor * (0.40 + 0.85 * wrap), pall * (0.60 - 0.30 * thick));
    // slight translucency wobble across the rim
    base *= mix(vec3(0.90, 0.84, 0.98), vec3(1.16, 1.00, 0.82), vShade);
    base *= 0.80 + 0.38 * vShade;
    // rim/SSS glow (light bleeding through thin edge)
    vec3 rimC = vec3(1.05, 0.20, 0.24) * fres * (0.30 + 0.70 * wrap) * 0.85;
    vec3 H = normalize(V + L);
    float ndh = max(dot(N, H), 0.0);
    float spec = pow(ndh, 92.0);
    float specW = pow(ndh, 18.0);
    vec3 sheen = vec3(1.0, 0.82, 0.74) * spec * 1.30 + vec3(0.55, 0.05, 0.04) * specW * 0.32;
    vec3 col = base + rimC + sheen;
    col *= vDepth * (0.62 + 0.38 * vAxial);
    col = mix(col, vec3(0.030, 0.008, 0.040), vFog * 0.72);
    outColor = vec4(max(col, 0.0), 1.0);
  } else {
    // --- ambient gold platelet: metallic, sparkling
    float d = max(dot(N, L), 0.0);
    vec3 H = normalize(V + L);
    float ndh = max(dot(N, H), 0.0);
    float spec = pow(ndh, 70.0);
    float spec2 = pow(ndh, 12.0);
    vec3 c1 = vec3(0.50, 0.24, 0.045), c2 = vec3(1.55, 1.00, 0.36);
    vec3 col = mix(c1, c2, clamp(d * d * 1.25 + 0.12, 0.0, 1.0));
    col += vec3(2.3, 1.65, 0.80) * spec * 1.05 + vec3(0.95, 0.58, 0.22) * spec2 * 0.25;
    col += vec3(1.20, 0.80, 0.32) * fres * 0.60;
    float tw = 0.72 + 0.28 * sin(uTime * 3.2 + vSalt * 41.0 + r * 5.0);
    col *= (0.58 + 0.54 * tw) * vDepth * (0.62 + 0.38 * vAxial);
    col = mix(col, vec3(0.10, 0.035, 0.035), vFog * 0.70);
    outColor = vec4(max(col, 0.0), 1.0);
  }
}`;

  // ------------------------------------------------------------------ instanced lit spheres (clots, droplets, WBC, swarm cores)
  var VS_SPHERE = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aVPos;
layout(location = 1) in vec3 aVNor;
layout(location = 2) in vec4 aI0; // world pos, radius
layout(location = 3) in vec4 aI1; // rgb, emissive
layout(location = 4) in vec4 aI2; // seed, kind, bulge, extra
uniform mat4 uView, uProj;
out vec3 vN; out vec3 vW; out vec3 vLocal; out vec4 vI1; out vec4 vI2;
void main(){
  vec3 world = aI0.xyz + aVPos * aI0.w;
  gl_Position = uProj * uView * vec4(world, 1.0);
  vN = aVNor; vW = world; vLocal = aVPos; vI1 = aI1; vI2 = aI2;
}`;

  var FS_SPHERE = `#version 300 es
precision highp float;
in vec3 vN; in vec3 vW; in vec3 vLocal; in vec4 vI1; in vec4 vI2;
out vec4 outColor;
uniform vec3 uCam; uniform float uTime;
float hash21(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x), mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x), f.y); }
void main(){
  float seed = vI2.x, kind = vI2.y, bulge = vI2.z;
  vec3 N = normalize(vN);
  if (bulge > 0.01) {
    // lumpy fibrin / membrane bump
    float n1 = vn(vLocal.xy * 3.1 + seed * 31.0) - 0.5;
    float n2 = vn(vLocal.yz * 3.3 + seed * 17.0 + 4.0) - 0.5;
    float n3 = vn(vLocal.xz * 3.7 + seed * 23.0 + 9.0) - 0.5;
    N = normalize(N + bulge * 1.25 * (n1 * vec3(1.0, 0.3, 0.0) + n2 * vec3(0.3, 1.0, 0.4) + n3 * vec3(0.0, 0.4, 1.0)));
  }
  vec3 V = normalize(uCam - vW);
  vec3 L = normalize(vec3(-0.42, 0.68, 0.60));
  float wrap = clamp((dot(N, L) + 0.48) / 1.48, 0.0, 1.0);
  float fres = pow(1.0 - max(dot(N, V), 0.0), 2.4);
  vec3 H = normalize(V + L);
  float ndh = max(dot(N, H), 0.0);
  float spec = pow(ndh, 64.0) * (0.45 + 0.55 * max(vI1.r, vI1.g));
  // kind 1 = WBC: softer translucent membrane with subtle mottled nucleus shading
  float mott = 0.85 + 0.30 * vn(vLocal.xy * 2.4 + seed * 13.0 + uTime * 0.15);
  vec3 base = vI1.rgb * (0.26 + 0.92 * wrap) * mix(1.0, mott, kind);
  vec3 col = base;
  col += vec3(1.0, 0.78, 0.66) * spec * 0.85;
  col += vI1.rgb * fres * (0.45 + 0.75 * vI1.a) * mix(1.0, 0.55, kind);
  col += vI1.rgb * vI1.a * (0.55 + 0.22 * sin(uTime * 3.1 + seed * 20.0));
  outColor = vec4(max(col, 0.0), 1.0);
}`;

  // ------------------------------------------------------------------ player swarm halos (HDR additive billboards)
  var VS_SWARM = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aA; // pos, phase
layout(location = 2) in vec4 aB; // size, glow, mode, seed
uniform mat4 uView, uProj;
uniform vec3 uCamRight, uCamUp;
uniform float uTime;
out vec2 vQ; out float vGlow; out float vMode; out float vPhase; out float vSeed;
void main(){
  float phase = aA.w, size = aB.x, glow = clamp(aB.y, 0.0, 1.5), mode = aB.z, seed = aB.w;
  float act = clamp(glow * 0.90 + mode * 0.75 + 0.32, 0.0, 1.35);
  float R = size * (3.3 + 1.1 * glow + 1.4 * mode);
  R *= 1.0 + 0.07 * sin(uTime * 5.2 + phase * 6.283 + seed * 9.0);
  vec3 world = aA.xyz + (uCamRight * aCorner.x + uCamUp * aCorner.y) * R;
  gl_Position = uProj * uView * vec4(world, 1.0);
  vQ = aCorner; vGlow = act; vMode = mode; vPhase = phase; vSeed = seed;
}`;

  var FS_SWARM = `#version 300 es
precision highp float;
in vec2 vQ; in float vGlow; in float vMode; in float vPhase; in float vSeed;
out vec4 outColor;
uniform float uTime;
void main(){
  vec2 p = vQ;
  float r = length(p);
  if (r > 1.0) discard;
  float act = vGlow;
  float ang = atan(p.y, p.x);
  float edgeFade = 1.0 - smoothstep(0.80, 1.0, r);
  float ball = smoothstep(0.205, 0.115, r);
  float body = smoothstep(0.19, 0.13, r) * (0.30 + 0.16 * sin(vSeed * 40.0 + uTime * 3.0));
  float core = exp(-r * r * 95.0) * (1.95 + 2.10 * act);
  float inner = exp(-r * r * 26.0) * (0.48 + 0.64 * act);
  float halo = exp(-r * 5.6) * (0.15 + 0.24 * act);
  float star = pow(max(0.0, cos(ang * 2.0 + vPhase * 2.0 + uTime * 1.3)), 26.0) * exp(-r * 4.6) * (0.40 + 0.95 * act);
  float ring = exp(-pow((r - 0.38 - 0.04 * sin(uTime * 4.0 + vPhase * 6.0)) / 0.028, 2.0)) * (0.10 + 0.46 * vMode);
  float ang2 = ang + uTime * (1.6 + vPhase * 0.8);
  float spk = pow(max(0.0, cos(ang2 * 3.0 + vPhase * 9.0 + vSeed * 12.0)), 48.0) * exp(-pow((r - 0.48) / 0.045, 2.0)) * (0.28 + 0.85 * act);
  vec3 warm = vec3(1.0, 0.68, 0.24);
  vec3 hot = vec3(1.0, 0.92, 0.72);
  vec3 col = hot * (core + star * 0.65 + ball * (0.50 + 0.62 * act)) + warm * (inner + halo * 1.35 + ring * 0.9 + spk + body);
  col *= edgeFade;
  outColor = vec4(col, 1.0);
}`;

  // ------------------------------------------------------------------ swarm streak trails (additive ribbons)
  var VS_TRAIL = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aA; // cur.xyz, width
layout(location = 2) in vec4 aB; // tail.xyz, intensity
uniform mat4 uView, uProj;
uniform vec3 uCamRight, uCamUp;
out vec2 vQ; out float vInt;
void main(){
  vec3 cur = aA.xyz, tail = aB.xyz;
  vec4 vc = uView * vec4(cur, 1.0), vt = uView * vec4(tail, 1.0);
  vec2 d = vc.xy - vt.xy;
  float l = length(d);
  float t = aCorner.x * 0.5 + 0.5;
  vec3 along = mix(tail, cur, t);
  vec2 pp = l > 1e-4 ? vec2(-d.y, d.x) / l : vec2(0.0, 1.0);
  float w = aA.w * (0.30 + 0.70 * t) * (0.5 + 0.5 * min(l * 6.0, 1.0));
  vec3 wpos = along + (uCamRight * pp.x + uCamUp * pp.y) * aCorner.y * w;
  gl_Position = uProj * uView * vec4(wpos, 1.0);
  vQ = aCorner; vInt = aB.w;
}`;

  var FS_TRAIL = `#version 300 es
precision highp float;
in vec2 vQ; in float vInt;
out vec4 outColor;
void main(){
  float t = vQ.x * 0.5 + 0.5;
  float a = exp(-vQ.y * vQ.y * 4.2) * smoothstep(0.0, 0.28, t) * (0.35 + 0.65 * t);
  vec3 col = mix(vec3(0.95, 0.42, 0.12), vec3(1.6, 1.25, 0.7), a) * a * vInt;
  outColor = vec4(max(col, 0.0), 1.0);
}`;

  // ------------------------------------------------------------------ breach impostors
  var VS_BREACH = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aA; // pos, state
layout(location = 2) in vec4 aB; // clot, age, size, leak
layout(location = 3) in vec4 aC; // angle, s, wave, seed
uniform mat4 uView, uProj;
uniform vec3 uCamRight, uCamUp;
uniform float uTime;
uniform int uFocus;
out vec2 vP; out vec4 vA; out float vLeak; out float vSize; out float vFocus;
void main(){
  float state = aA.w;
  if (state < 0.5) { vP = vec2(0.0); vA = vec4(0.0); vLeak = 0.0; vSize = 1.0; vFocus = 0.0; gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float size = clamp(aB.z, 0.35, 3.0);
  float halfR = 3.25 * size;
  // outward wall normal from the breach angle (camera-facing wall => +Z)
  vec3 nrm = vec3(0.0, cos(aC.x), sin(aC.x));
  vec3 world = aA.xyz + nrm * 0.07 + uCamRight * (aCorner.x * halfR) + uCamUp * (aCorner.y * halfR);
  gl_Position = uProj * uView * vec4(world, 1.0);
  vP = aCorner * 3.25;
  vA = vec4(state, clamp(aB.x, 0.0, 1.0), max(aB.y, 0.0), aC.w);
  vLeak = max(aB.w, 0.0);
  vSize = size;
  vFocus = (gl_InstanceID == uFocus) ? 1.0 : 0.0;
}`;

  var FS_BREACH = `#version 300 es
precision highp float;
in vec2 vP; in vec4 vA; in float vLeak; in float vSize; in float vFocus;
out vec4 outColor;
uniform float uTime;
uniform int uHoldI;
${NOISE}
float pnoise(float a, float f, float seed){ return vnoise(vec2(cos(a), sin(a)) * f + seed * 17.0); }
void main(){
  float state = vA.x;
  if (state < 0.5) discard;
  float clot = vA.y, age = vA.z, seed = vA.w;
  float t = uTime;
  float bleeding = step(state, 1.5);
  float sealed = 1.0 - bleeding;
  vec2 p = vec2(vP.x / 1.22, vP.y);
  float r = length(p);
  if (r > 3.25) discard;
  float quadFade = 1.0 - smoothstep(2.35, 3.15, length(vec2(vP.x * 0.86, vP.y)));
  float ang = atan(p.y, p.x);
  float R = 1.0
    + 0.20 * pnoise(ang, 1.05, seed)
    + 0.13 * pnoise(ang, 2.30, seed + 3.7)
    + 0.06 * pnoise(ang, 4.90, seed + 9.1)
    + 0.035 * sin(ang * 13.0 + seed * 61.0)
    + bleeding * 0.050 * sin(t * 5.5 + seed * 30.0 + ang * 4.0);
  for (int i = 0; i < 4; i++){
    float a0 = seed * 6.28 + float(i) * 1.63 + 0.6;
    float da = atan(sin(ang - a0), cos(ang - a0));
    R += 0.21 * exp(-pow(da / 0.085, 2.0)) * (0.55 + 0.45 * sin(t * 3.2 + float(i) * 2.0 + seed * 20.0));
  }
  float dAbs = r - R;
  float rn = r / R;
  float aa = fwidth(r) * 1.15 + 1e-4;
  float pulse = 0.80 + 0.20 * sin(age * 6.5 - t * 1.5 + seed * 9.0);
  vec3 hotGold = vec3(1.95, 1.05, 0.32);
  vec3 hotCrim = vec3(2.10, 0.16, 0.16);
  vec3 deepCrim = vec3(0.88, 0.03, 0.055);
  vec3 cream = vec3(1.75, 1.32, 0.72);
  float rimMixN = pnoise(ang, 3.1, seed + 5.0);
  vec3 rimCol = mix(hotCrim, hotGold, clamp(rimMixN * 1.25 - 0.10 + 0.30 * clot, 0.0, 1.0));
  rimCol = mix(rimCol, cream, 0.30 * clot);
  vec3 col = vec3(0.0);
  float alpha = 0.0;
  vec2 ldir = normalize(vec2(-0.45, 0.62));
  float side = clamp(dot(normalize(p + vec2(1e-4)), ldir), 0.0, 1.0);
  // soft blood stain / halo on the wall
  float halo = exp(-max(dAbs, 0.0) * (1.65 - 0.35 * clot));
  col += vec3(0.85, 0.055, 0.10) * halo * 0.19 * (bleeding * 0.85 + 0.42) * (0.72 + 0.28 * pulse);
  col += vec3(1.0, 0.55, 0.20) * exp(-max(dAbs, 0.0) * 2.1) * sealed * 0.22 * (0.75 + 0.25 * sin(t * 2.2 + seed * 15.0));
  // torn pale tissue lip
  float lipW = 0.30 + 0.11 * pnoise(ang, 4.0, seed + 11.0);
  float lip = ss(0.01, 0.07, dAbs) * (1.0 - ss(lipW * 0.50, lipW, dAbs));
  float lipFib = 0.50 + 0.50 * pnoise(ang, 26.0, seed + 13.0);
  vec3 lipCol = vec3(0.62, 0.115, 0.135) * (0.34 + 0.86 * side) * (0.50 + 0.60 * lipFib);
  col += lipCol * lip * (1.10 - 0.55 * clot) * (bleeding * (0.75 + 0.25 * pulse) + sealed * 0.42);
  alpha = max(alpha, lip * 0.72);
  // dark hole body
  float inside = 1.0 - smoothstep(-aa, aa, dAbs);
  vec3 holeCol = vec3(0.009, 0.002, 0.004);
  col = mix(col, holeCol, inside * 0.965);
  alpha = max(alpha, inside);
  // torn inner bevel (wall thickness catching light)
  float bev = ss(-0.20, -0.045, dAbs) * inside;
  vec3 bevCol = mix(vec3(0.060, 0.008, 0.015), vec3(0.50, 0.055, 0.060), side * side) * (0.72 + 0.36 * pnoise(ang, 18.0, seed + 5.0));
  col = mix(col, bevCol + deepCrim * 0.22 * (0.4 + 0.6 * side), bev * 0.92);
  // glow spilling from rim into the hole
  float innerGlow = exp(-max(-dAbs, 0.0) * 4.5) * (1.0 - smoothstep(-0.10, 0.015, dAbs));
  col += deepCrim * innerGlow * 0.34 * (0.55 + 0.45 * pulse) * bleeding;
  // hot fibrous ragged rim
  float rimFib = 0.48 + 0.52 * pnoise(ang, 30.0, seed + 2.0);
  float rim = exp(-pow(dAbs / 0.060, 2.0)) * (0.42 + 0.58 * rimFib);
  float creamLine = exp(-pow((dAbs + 0.012) / 0.030, 2.0)) * rimFib;
  float rimGlow = exp(-max(dAbs, 0.0) * 2.8) * (1.0 - inside);
  col += rimCol * (rim * 1.55 + rimGlow * 0.36) * (bleeding * pulse + sealed * 0.92);
  col += cream * creamLine * 0.80 * (bleeding * pulse + sealed * 0.55);
  alpha = max(alpha, clamp(rim * 1.15 + inside, 0.0, 1.0));
  // ---- clot: soft fibrin membrane / strands under the 3D lump mass
  if (clot > 0.002) {
    float cover = 1.0 - clot;
    float insideMask = 1.0 - smoothstep(-aa, aa, dAbs);
    float inClot = smoothstep(cover - 0.06, cover + 0.025, rn) * insideMask;
    if (inClot > 0.003) {
      vec2 gp = p / max(R, 0.4) * 3.4 + vec2(seed * 13.0, seed * 7.0);
      gp += 0.07 * vec2(sin(t * 1.3 + seed * 10.0), cos(t * 1.1 + seed * 7.0));
      vec2 gi = floor(gp), gf = fract(gp);
      float f1 = 9.0, f2 = 9.0;
      for (int j = -1; j <= 1; j++){
        for (int i = -1; i <= 1; i++){
          vec2 o = vec2(float(i), float(j));
          vec2 h = hash22(gi + o);
          vec2 c = o + 0.15 + 0.70 * h - gf;
          float dd = dot(c, c);
          if (dd < f1) { f2 = f1; f1 = dd; } else if (dd < f2) { f2 = dd; }
        }
      }
      f1 = sqrt(f1); f2 = sqrt(f2);
      float strand = ss(0.20, 0.035, f2 - f1);
      vec3 meshCol = cream * strand * 1.35 + hotGold * 0.18 * (0.5 + 0.5 * clot);
      float lead = exp(-pow((rn - cover) / 0.085, 2.0)) * bleeding * step(0.02, clot);
      vec3 fillCol = meshCol * (0.75 + 0.4 * clot) + hotGold * lead * (1.5 + 0.5 * sin(t * 9.0 + seed * 5.0));
      col = mix(col, fillCol, inClot * 0.42);
      alpha = max(alpha, inClot * 0.42);
    }
  }
  // ---- leak tendrils / mist (bleeding only)
  if (bleeding > 0.5) {
    float leakAmt = clamp(vLeak * 1.15, 0.35, 1.55);
    float fadeByClot = 1.0 - 0.68 * clot;
    vec3 tcol = vec3(0.0);
    float tAlpha = 0.0;
    for (int k = 0; k < 4; k++){
      float fk = float(k);
      float a0 = -1.92 + fk * 0.44 + 0.22 * sin(seed * 17.0 + fk * 1.7);
      vec2 sp = vec2(cos(a0), sin(a0)) * 0.80;
      float flowLen = 1.15 + 0.50 * hash11(seed * 31.0 + fk * 3.1);
      float tt = (sp.y - p.y) / flowLen;
      if (tt > -0.05 && tt < 1.22) {
        float wob = sin(tt * 4.6 - t * (2.3 + fk * 0.45) + seed * 12.0 + fk * 2.1) * 0.18 * tt;
        float drift = 0.14 * tt * tt * sin(seed * 20.0 + fk * 1.3);
        float xc = sp.x * (1.0 + 0.22 * tt) + wob + drift + 0.09 * sin(tt * 9.0 - t * 3.1 + fk);
        float w = (0.120 * (1.0 - tt * 0.72) + 0.018) * (0.8 + 0.3 * sin(seed * 7.0 + fk * 2.0));
        float dens = exp(-pow((p.x - xc) / w, 2.0));
        dens *= smoothstep(-0.04, 0.09, tt) * (1.0 - smoothstep(0.74, 1.08, tt));
        float coreS = exp(-pow((p.x - xc) / (w * 0.32), 2.0));
        float ph = fract(t * (0.78 + 0.22 * hash11(seed + fk * 3.3)) + hash11(seed * 5.0 + fk * 1.7));
        float bead = exp(-pow((tt - ph) / 0.070, 2.0)) * 1.9 + 1.0;
        float flick = 0.74 + 0.26 * sin(t * 11.0 + fk * 2.0 + seed * 9.0);
        vec3 dc = mix(hotCrim, deepCrim, 0.38);
        tcol += (dc * dens * bead * flick + vec3(1.35, 0.16, 0.14) * coreS * 0.55 * flick) * 1.55;
        tAlpha = max(tAlpha, clamp(dens * 0.95 + coreS * 0.5, 0.0, 1.0));
      }
    }
    float mist = exp(-length((p - vec2(0.0, -1.05)) / vec2(0.55, 0.8)) * 2.6);
    tcol += vec3(1.15, 0.07, 0.12) * mist * 0.40;
    float k = leakAmt * fadeByClot * (0.55 + 0.45 * pulse);
    col = col * (1.0 - 0.35 * tAlpha * fadeByClot) + tcol * k;
    alpha = max(alpha, clamp(tAlpha * fadeByClot * 0.85, 0.0, 0.9));
  }
  if (vFocus > 0.5) col *= 1.0 + 0.07 * float(uHoldI) + 0.05 * sin(t * 6.0);
  col *= quadFade;
  alpha *= quadFade;
  outColor = vec4(max(col, 0.0), clamp(alpha, 0.0, 1.0));
}`;

  // ------------------------------------------------------------------ plasma dust / flow streaks
  var VS_DUST = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aSeed;
uniform mat4 uView, uProj;
uniform vec3 uCamRight, uCamUp;
uniform float uTime, uFlow;
out vec2 vQ; out float vB; out float vFog;
float cy(float x){ return 1.10 * sin(0.21 * x) + 0.45 * sin(0.43 * x + 0.6); }
float czf(float x){ return 0.70 * sin(0.17 * x + 0.9); }
float rad(float x){ float d = (x - 2.5) / 4.2; return 4.15 - 0.85 * exp(-d * d) + 0.25 * sin(0.33 * x + 0.5); }
void main(){
  float speed = (15.0 + 10.0 * aSeed.y) * uFlow;
  float s = mod(aSeed.x * 51.0 + uTime * speed, 51.0) - 25.5;
  float ang = aSeed.z * 6.2831;
  float rf = (aSeed.w * 2.0 - 1.0) * 0.86;
  float r = rad(s) * rf;
  vec3 c = vec3(s, cy(s) + r * cos(ang), czf(s) + r * sin(ang));
  float len = (0.45 + 0.9 * fract(aSeed.y * 7.3)) * (1.0 + 0.5 * uFlow);
  float wid = 0.022 + 0.030 * fract(aSeed.z * 3.7);
  vec3 world = c + uCamRight * (aCorner.x * len) + uCamUp * (aCorner.y * wid);
  vec4 vp = uView * vec4(world, 1.0);
  gl_Position = uProj * vp;
  vQ = aCorner;
  vB = 0.45 + 0.55 * fract(aSeed.w * 5.1);
  vFog = smoothstep(28.0, 56.0, -vp.z);
}`;

  var FS_DUST = `#version 300 es
precision highp float;
in vec2 vQ; in float vB; in float vFog;
out vec4 outColor;
float ss(float a, float b, float x){ float t = clamp((x - a) / (b - a), 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }
void main(){
  float x = vQ.x, y = vQ.y;
  float a = exp(-x * x * 3.0) * exp(-y * y * 3.0);
  a *= 1.0 - ss(0.72, 1.0, abs(x));
  vec3 col = mix(vec3(1.0, 0.32, 0.40), vec3(1.0, 0.68, 0.52), x * 0.5 + 0.5) * a * vB * 0.19;
  col *= 1.0 - vFog * 0.85;
  outColor = vec4(col, 1.0);
}`;

  // ------------------------------------------------------------------ post
  var FS_BRIGHT = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 outColor;
uniform sampler2D uTex;
uniform vec2 uTexel;
uniform float uThr, uKnee;
void main(){
  vec3 c = texture(uTex, vUv + uTexel * vec2(-1.0, -1.0)).rgb;
  c += texture(uTex, vUv + uTexel * vec2(1.0, -1.0)).rgb;
  c += texture(uTex, vUv + uTexel * vec2(-1.0, 1.0)).rgb;
  c += texture(uTex, vUv + uTexel * vec2(1.0, 1.0)).rgb;
  c *= 0.25;
  c = min(max(c, 0.0), vec3(16.0));
  if (uThr < -0.5) { outColor = vec4(c, 1.0); return; } // plain downsample / blur-seed pass
  float m = max(c.r, max(c.g, c.b));
  float soft = clamp(m - uThr + uKnee, 0.0, 2.0 * uKnee);
  soft = soft * soft / (4.0 * uKnee + 1e-4);
  float w = max(soft, m - uThr) / max(m, 1e-4);
  outColor = vec4(c * max(w, 0.0), 1.0);
}`;

  var FS_BLUR = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 outColor;
uniform sampler2D uTex;
uniform vec2 uStep;
void main(){
  vec3 c = texture(uTex, vUv).rgb * 0.227027;
  c += texture(uTex, vUv + uStep * 1.384615).rgb * 0.316216;
  c += texture(uTex, vUv - uStep * 1.384615).rgb * 0.316216;
  c += texture(uTex, vUv + uStep * 3.230769).rgb * 0.070270;
  c += texture(uTex, vUv - uStep * 3.230769).rgb * 0.070270;
  outColor = vec4(c, 1.0);
}`;

  var FS_COMPOSITE = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 outColor;
uniform sampler2D uScene, uBloomQ, uBloomE, uAna, uDof;
uniform float uTime, uAspect, uBlood, uPhase, uShake, uFocusGlow, uBloomMul, uHold, uStory, uStoryAmt;
float ss(float a, float b, float x){ float t = clamp((x - a) / (b - a), 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }
float hash21(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
void main(){
  vec2 uv = vUv;
  vec2 cen = uv - 0.5;
  float r2 = dot(cen, cen);
  // chromatic aberration (stronger toward edges, a bit more in story look)
  vec2 ca = cen * (0.0012 + 0.0036 * r2) * (1.0 + 0.55 * uStoryAmt);
  vec3 col;
  col.r = texture(uScene, uv + ca).r;
  col.g = texture(uScene, uv).g;
  col.b = texture(uScene, uv - ca).b;
  // story depth-of-field: mix with blurred scene toward the frame edges / corners
  if (uStoryAmt > 0.001) {
    vec3 dofS = texture(uDof, uv).rgb;
    float coc = ss(0.08, 0.55, length(cen * vec2(1.0, 0.72)));
    coc = clamp(coc * 0.94 + 0.04, 0.0, 1.0) * uStoryAmt;
    col = mix(col, dofS, coc * 0.86);
  }
  vec3 bq = texture(uBloomQ, uv).rgb;
  vec3 be = texture(uBloomE, uv).rgb;
  vec3 an = texture(uAna, uv).rgb;
  float win = (uPhase > 0.5 && uPhase < 1.5) ? 1.0 : 0.0;
  float lose = (uPhase > 1.5) ? 1.0 : 0.0;
  float dng = ss(0.45, 0.0, uBlood);
  float beat = 0.5 + 0.5 * sin(uTime * 5.2);
  float bloomStr = (0.56 + 0.28 * win + 0.10 * dng + 0.07 * min(uFocusGlow, 1.0) + 0.04 * uHold + 0.06 * uStoryAmt);
  col = max(col, 0.0) * (0.97 - 0.11 * uStoryAmt);
  col += (bq * 0.27 + be * 0.21) * bloomStr * uBloomMul;
  // anamorphic gold streak
  col += an * vec3(1.25, 0.78, 0.30) * (0.36 + 0.22 * uFocusGlow + 0.30 * uHold + 0.30 * win) * bloomStr * uBloomMul;
  col *= 1.0 + 0.10 * win - 0.10 * lose;
  // phase / danger / story grade
  float luma = dot(col, vec3(0.299, 0.587, 0.114));
  col = mix(col, col * vec3(1.10, 0.78, 0.76) + vec3(0.020, 0.0, 0.0), dng * 0.55);
  col = mix(col, col * vec3(0.72, 0.80, 1.06) * (0.82 + 0.18 * luma), uStoryAmt * 0.35);
  col = mix(col, col * vec3(1.08, 1.02, 0.88) + vec3(0.030, 0.020, 0.0), win * 0.85);
  col = mix(col, mix(vec3(luma), col, 0.32) * vec3(0.72, 0.55, 0.60), lose * 0.82);
  // ACES filmic tonemap (fit)
  col = max(col, 0.0);
  vec3 nume = col * (col * 2.51 + 0.03);
  vec3 deno = col * (col * 2.43 + 0.59) + 0.14;
  col = clamp(nume / deno, 0.0, 1.0);
  float l2 = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = mix(vec3(l2), col, 1.10);
  // vignette (aspect-adaptive) + danger / win / story edge grade
  vec2 vs = vec2(max(1.0, uAspect / 1.7778), max(1.0, 1.7778 / uAspect));
  float vr = length(cen * vs) * 1.32;
  float vig = 1.0 - ss(0.30 - 0.10 * uStoryAmt, 1.05, vr);
  col *= mix(0.32 - 0.08 * uStoryAmt, 1.0, vig);
  col += vec3(0.62, 0.012, 0.04) * (1.0 - vig) * dng * (0.42 + 0.40 * beat);
  col += vec3(0.32, 0.21, 0.06) * (1.0 - vig) * win * 0.45;
  col += vec3(0.30, 0.0, 0.03) * (1.0 - vig) * (0.22 + 0.14 * uFocusGlow + 0.10 * uHold);
  // film grain + 8-bit dither
  float g = hash21(gl_FragCoord.xy + vec2(uTime * 61.3, uTime * 37.7)) - 0.5;
  col += g * (0.042 + 0.020 * dng);
  col += (hash21(gl_FragCoord.xy + 7.3) - 0.5) / 255.0;
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`;

  // ================================================================== geometries
  function buildTube(x0, x1, rings, radialSegs, expand) {
    var cols = radialSegs + 1;
    var pos = new Float32Array((rings + 1) * cols * 3);
    var nor = new Float32Array((rings + 1) * cols * 3);
    var uv = new Float32Array((rings + 1) * cols * 3);
    var e = 0.02;
    for (var i = 0; i <= rings; i++) {
      var x = x0 + (x1 - x0) * i / rings;
      var cy = centerY(x), cz = centerZ(x), r = radiusAt(x) + expand;
      var dr = ((radiusAt(x + e) - radiusAt(x - e)) / (2 * e));
      var dcy = ((centerY(x + e) - centerY(x - e)) / (2 * e));
      var dcz = ((centerZ(x + e) - centerZ(x - e)) / (2 * e));
      for (var j = 0; j <= radialSegs; j++) {
        var a = (j / radialSegs) * TAU;
        var ca = Math.cos(a), sa = Math.sin(a);
        var o = (i * cols + j) * 3;
        pos[o] = x; pos[o + 1] = cy + r * ca; pos[o + 2] = cz + r * sa;
        var nx, ny, nz;
        if (expand !== 0) { nx = 0; ny = ca; nz = sa; }
        else {
          nx = -(sa * (dcz + dr * sa) + ca * (dcy + dr * ca));
          ny = ca; nz = sa;
        }
        var nl = Math.hypot(nx, ny, nz) || 1;
        nor[o] = nx / nl; nor[o + 1] = ny / nl; nor[o + 2] = nz / nl;
        uv[o] = x; uv[o + 1] = a; uv[o + 2] = 1;
      }
    }
    var idx = new Uint16Array(rings * radialSegs * 6);
    var k = 0;
    for (var ii = 0; ii < rings; ii++) {
      for (var jj = 0; jj < radialSegs; jj++) {
        var a0 = ii * cols + jj, b0 = a0 + 1, c0 = a0 + cols, d0 = c0 + 1;
        idx[k++] = a0; idx[k++] = c0; idx[k++] = b0;
        idx[k++] = b0; idx[k++] = c0; idx[k++] = d0;
      }
    }
    return { pos: pos, nor: nor, uv: uv, idx: idx, count: idx.length };
  }

  // Unit biconcave red-cell mesh: radius 1 in XZ, thickness ~0.1 (dimple) .. 0.26 (rim), Y up.
  function buildRBCMesh() {
    var segs = 16;
    var rr = [0.0, 0.30, 0.58, 0.80, 0.94, 1.0];
    function h(r) { return 0.36 * Math.sqrt(Math.max(0, 1 - r * r)) - 0.26 * Math.exp(-(r * r) / 0.16); }
    function hp(r) {
      if (r <= 1e-4) return 0;
      var d = 0.0015;
      var a = Math.max(0, r - d), b = Math.min(0.9995, r + d);
      var v = (h(b) - h(a)) / Math.max(b - a, 1e-6);
      return clamp(v, -4.5, 4.5);
    }
    var pos = [], nor = [];
    var perHalf = (rr.length - 1) * (segs + 1) + 1;
    for (var s = 0; s < 2; s++) {
      var sgn = s === 0 ? 1 : -1;
      // center vertex
      pos.push(0, sgn * h(0), 0);
      nor.push(0, sgn, 0, 0);
      for (var k = 1; k < rr.length; k++) {
        var r = rr[k];
        var hh = h(r), slope = hp(r);
        for (var j = 0; j <= segs; j++) {
          var a = (j / segs) * TAU;
          var ca = Math.cos(a), sa = Math.sin(a);
          pos.push(r * ca, sgn * hh, r * sa);
          var nx = -slope * ca, ny = sgn, nz = -slope * sa;
          var nl = Math.hypot(nx, ny, nz) || 1;
          nor.push(nx / nl, ny / nl, nz / nl, r);
        }
      }
    }
    var idx = [];
    for (var half = 0; half < 2; half++) {
      var base = half * perHalf;
      // center fan to ring 1
      for (var j0 = 0; j0 < segs; j0++) {
        idx.push(base, base + 1 + j0, base + 1 + j0 + 1);
      }
      // bands between rings
      for (var k0 = 1; k0 < rr.length - 1; k0++) {
        var rA = base + 1 + (k0 - 1) * (segs + 1);
        var rB = base + 1 + k0 * (segs + 1);
        for (var j1 = 0; j1 < segs; j1++) {
          idx.push(rA + j1, rB + j1, rA + j1 + 1);
          idx.push(rA + j1 + 1, rB + j1, rB + j1 + 1);
        }
      }
    }
    return { pos: new Float32Array(pos), nor: new Float32Array(nor), idx: new Uint16Array(idx), count: idx.length };
  }

  // Unit UV sphere (lat 6 x lon 10) for lumps / droplets / swarm cores / WBC.
  function buildSphereMesh() {
    var lat = 6, lon = 10;
    var pos = [], nor = [];
    for (var i = 0; i <= lat; i++) {
      var th = Math.PI * i / lat;
      var st = Math.sin(th), ct = Math.cos(th);
      for (var j = 0; j <= lon; j++) {
        var ph = TAU * j / lon;
        var x = st * Math.cos(ph), y = ct, z = st * Math.sin(ph);
        pos.push(x, y, z); nor.push(x, y, z);
      }
    }
    var idx = [];
    for (var i2 = 0; i2 < lat; i2++) {
      for (var j2 = 0; j2 < lon; j2++) {
        var a = i2 * (lon + 1) + j2, b = a + 1, c = a + lon + 1, d = c + 1;
        idx.push(a, c, b); idx.push(b, c, d);
      }
    }
    return { pos: new Float32Array(pos), nor: new Float32Array(nor), idx: new Uint16Array(idx), count: idx.length };
  }

  // ================================================================== renderer factory
  function create(canvas, opts) {
    if (!canvas || typeof canvas.getContext !== 'function') throw new Error('SwarmRenderer: canvas element required');
    opts = opts || {};
    var ctxOpts = {
      alpha: false, antialias: false, depth: false, stencil: false,
      premultipliedAlpha: false, preserveDrawingBuffer: !!opts.preserveDrawingBuffer,
      powerPreference: 'high-performance', failIfMajorPerformanceCaveat: false
    };
    var gl = canvas.getContext('webgl2', ctxOpts);
    if (!gl) throw new Error('SwarmRenderer: WebGL2 context unavailable');

    var dbgInfo = gl.getExtension('WEBGL_debug_renderer_info');
    var rendererStr = String(dbgInfo ? gl.getParameter(dbgInfo.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    var isSoftware = /swiftshader|llvmpipe|softpipe|software rasterizer|basic render/i.test(rendererStr);

    var HIDE = Object.create(null);
    (opts.hide || '').split(',').forEach(function (k) { if (k.trim()) HIDE[k.trim()] = true; });
    var state = {
      canvas: canvas,
      w: 0, h: 0, cssW: 0, cssH: 0, aspect: 16 / 9,
      hdr: false, wantSamples: opts.msaa != null ? (opts.msaa | 0) : (isSoftware ? 0 : 4),
      samples: 0,
      time: 0, lastMs: null, camInit: false,
      px: 0, py: 0, storyAmt: 0,
      cam: {
        ex: 0, ey: 2.2, ez: 32.5,
        view: new Float32Array(16), proj: new Float32Array(16), viewProj: new Float32Array(16),
        right: [1, 0, 0], up: [0, 1, 0], pos: [0, 2.2, 32.5]
      },
      line: new Float32Array(LINE_N * 3),
      focus: 7, hold: 0, blood: 1, phase: 0, mode: 0, shake: 0, story: 0,
      debug: !!opts.debug, glError: 0,
      bloom: opts.bloom != null ? num(+opts.bloom, 1) : 1.0,
      targets: null, disposed: false,
      // dynamic sphere/trail data
      sphData: new Float32Array(MAX_SPH * 12),
      trailData: new Float32Array(N_SWARM * 8),
      trailPos: new Float32Array(N_SWARM * 3),
      trailInit: false
    };

    // ---------------- shader helpers
    function compile(type, src, label) {
      var sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS) && !gl.isContextLost()) {
        var log = gl.getShaderInfoLog(sh);
        gl.deleteShader(sh);
        throw new Error('SwarmRenderer: shader compile failed (' + label + '): ' + log);
      }
      return sh;
    }
    function Prog(name, vsSrc, fsSrc) {
      this.name = name;
      var vs = compile(gl.VERTEX_SHADER, vsSrc, name + '.vert');
      var fs = compile(gl.FRAGMENT_SHADER, fsSrc, name + '.frag');
      var p = gl.createProgram();
      gl.attachShader(p, vs); gl.attachShader(p, fs);
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) {
        var log = gl.getProgramInfoLog(p);
        gl.deleteShader(vs); gl.deleteShader(fs); gl.deleteProgram(p);
        throw new Error('SwarmRenderer: program link failed (' + name + '): ' + log);
      }
      gl.deleteShader(vs); gl.deleteShader(fs);
      this.p = p;
      this.locs = Object.create(null);
    }
    Prog.prototype.loc = function (n) {
      var l = this.locs[n];
      if (l === undefined) { l = gl.getUniformLocation(this.p, n); this.locs[n] = l; }
      return l;
    };
    Prog.prototype.use = function () { gl.useProgram(this.p); return this; };

    var progs = {
      bg: new Prog('bg', VS_FULL, FS_BG),
      halo: new Prog('halo', VS_TUBE, FS_HALO),
      back: new Prog('back', VS_TUBE, FS_BACK),
      glass: new Prog('glass', VS_TUBE, FS_GLASS),
      copy: new Prog('copy', VS_FULL, FS_COPY),
      cell: new Prog('cell', VS_CELL, FS_CELL),
      sphere: new Prog('sphere', VS_SPHERE, FS_SPHERE),
      swarm: new Prog('swarm', VS_SWARM, FS_SWARM),
      trail: new Prog('trail', VS_TRAIL, FS_TRAIL),
      breach: new Prog('breach', VS_BREACH, FS_BREACH),
      dust: new Prog('dust', VS_DUST, FS_DUST),
      bright: new Prog('bright', VS_FULL, FS_BRIGHT),
      blur: new Prog('blur', VS_FULL, FS_BLUR),
      composite: new Prog('composite', VS_FULL, FS_COMPOSITE)
    };

    // ---------------- upload helpers for meshes
    function uploadTubeMesh(mesh) {
      var vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      var pb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, pb); gl.bufferData(gl.ARRAY_BUFFER, mesh.pos, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
      var nb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, nb); gl.bufferData(gl.ARRAY_BUFFER, mesh.nor, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);
      var ub = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, ub); gl.bufferData(gl.ARRAY_BUFFER, mesh.uv, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 0, 0);
      var ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.idx, gl.STATIC_DRAW);
      gl.bindVertexArray(null);
      return { vao: vao, count: mesh.count };
    }
    var tubeMesh = uploadTubeMesh(buildTube(-30.0, 30.0, 210, 64, 0.0));
    var innerMesh = uploadTubeMesh(buildTube(-30.0, 30.0, 180, 48, -0.17));
    var haloMesh = uploadTubeMesh(buildTube(-30.0, 30.0, 110, 44, 0.85));

    // fullscreen VAO + unit quad corner buffer
    var fsVAO = gl.createVertexArray();
    var cornerBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, cornerBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    // ---------------- instanced cell VAO (mesh + instance buffer)
    function makeCellPass(maxCount) {
      var vbo = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, maxCount * 12 * 4, gl.DYNAMIC_DRAW);
      var vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      // cell mesh buffers (loc 0/1)
      var rb = buildRBCMesh();
      var mb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, mb); gl.bufferData(gl.ARRAY_BUFFER, rb.pos, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
      var nb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, nb); gl.bufferData(gl.ARRAY_BUFFER, rb.nor, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 0, 0);
      var ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, rb.idx, gl.STATIC_DRAW);
      // instance attributes loc 2..5
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      var attrs = [{ loc: 2, size: 3, off: 0 }, { loc: 3, size: 4, off: 3 }, { loc: 4, size: 4, off: 7 }, { loc: 5, size: 1, off: 11 }];
      for (var i = 0; i < attrs.length; i++) {
        var a = attrs[i];
        gl.enableVertexAttribArray(a.loc);
        gl.vertexAttribPointer(a.loc, a.size, gl.FLOAT, false, 12 * 4, a.off * 4);
        gl.vertexAttribDivisor(a.loc, 1);
      }
      gl.bindVertexArray(null);
      return { vbo: vbo, vao: vao, count: rb.count, max: maxCount };
    }
    var cellRbc = makeCellPass(N_RBC);
    var cellPlt = makeCellPass(N_PLT);

    // ---------------- instanced sphere pass (mesh 0/1 + instance attrs 2..4)
    var sphVBO = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, sphVBO);
    gl.bufferData(gl.ARRAY_BUFFER, MAX_SPH * 12 * 4, gl.DYNAMIC_DRAW);
    var sphPass = (function () {
      var sm = buildSphereMesh();
      var vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      var pb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, pb); gl.bufferData(gl.ARRAY_BUFFER, sm.pos, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
      var nb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, nb); gl.bufferData(gl.ARRAY_BUFFER, sm.nor, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);
      var ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, sm.idx, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, sphVBO);
      var attrs = [{ loc: 2, size: 4, off: 0 }, { loc: 3, size: 4, off: 4 }, { loc: 4, size: 4, off: 8 }];
      for (var i = 0; i < attrs.length; i++) {
        var a = attrs[i];
        gl.enableVertexAttribArray(a.loc);
        gl.vertexAttribPointer(a.loc, a.size, gl.FLOAT, false, 12 * 4, a.off * 4);
        gl.vertexAttribDivisor(a.loc, 1);
      }
      gl.bindVertexArray(null);
      return { vao: vao, count: sm.count };
    })();

    // ---------------- instanced billboard passes
    function makeBillboardPass(stride, attrs, maxCount, data, usage) {
      var vbo = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      if (data) gl.bufferData(gl.ARRAY_BUFFER, data, usage || gl.STATIC_DRAW);
      else gl.bufferData(gl.ARRAY_BUFFER, maxCount * stride * 4, usage || gl.DYNAMIC_DRAW);
      var vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, cornerBuf);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0); gl.vertexAttribDivisor(0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      for (var i = 0; i < attrs.length; i++) {
        var a = attrs[i];
        gl.enableVertexAttribArray(a.loc);
        gl.vertexAttribPointer(a.loc, a.size, gl.FLOAT, false, stride * 4, a.off * 4);
        gl.vertexAttribDivisor(a.loc, 1);
      }
      gl.bindVertexArray(null);
      return { vbo: vbo, vao: vao, max: maxCount, stride: stride };
    }
    var passSwarm = makeBillboardPass(8, [{ loc: 1, size: 4, off: 0 }, { loc: 2, size: 4, off: 4 }], N_SWARM);
    var passTrail = makeBillboardPass(8, [{ loc: 1, size: 4, off: 0 }, { loc: 2, size: 4, off: 4 }], N_SWARM);
    var passBreach = makeBillboardPass(12, [{ loc: 1, size: 4, off: 0 }, { loc: 2, size: 4, off: 4 }, { loc: 3, size: 4, off: 8 }], N_BREACH);

    // procedural plasma dust seeds (static)
    var N_DUST = 140;
    var dustSeeds = new Float32Array(N_DUST * 4);
    (function () {
      var s = 0x9e3779b9;
      for (var i = 0; i < N_DUST * 4; i++) { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; dustSeeds[i] = s / 4294967296; }
    })();
    var passDust = makeBillboardPass(4, [{ loc: 1, size: 4, off: 0 }], N_DUST, dustSeeds, gl.STATIC_DRAW);

    // static lump distribution table for 3D clot masses (uniform disc, rim->center order by radius)
    var LUMP_K = 44;
    var LUMPS = [];
    (function () {
      for (var k = 0; k < LUMP_K; k++) {
        var h1 = hash1(k * 1.7 + 1.0), h2 = hash1(k * 3.1 + 5.0), h3 = hash1(k * 5.3 + 9.0), h4 = hash1(k * 7.7 + 13.0);
        var ang = h1 * TAU, rad = Math.sqrt(h2);
        LUMPS.push({ dx: Math.cos(ang) * rad, dy: Math.sin(ang) * rad, dist: rad, var1: h3, var2: h4 });
      }
    })();
    var WBC_N = 10;

    // ---------------- framebuffer targets
    function deleteTargets(t) {
      if (!t) return;
      var fbs = [t.sceneFbo, t.msFbo, t.glassFbo, t.qFbo0, t.qFbo1, t.eFbo0, t.eFbo1, t.aFbo0, t.aFbo1, t.dFbo0, t.dFbo1];
      for (var i = 0; i < fbs.length; i++) if (fbs[i]) gl.deleteFramebuffer(fbs[i]);
      var texs = [t.sceneTex, t.glassTex, t.qTex0, t.qTex1, t.eTex0, t.eTex1, t.aTex0, t.aTex1, t.dTex0, t.dTex1];
      for (var j = 0; j < texs.length; j++) if (texs[j]) gl.deleteTexture(texs[j]);
      if (t.depthRb) gl.deleteRenderbuffer(t.depthRb);
      if (t.msColorRb) gl.deleteRenderbuffer(t.msColorRb);
      if (t.msDepthRb) gl.deleteRenderbuffer(t.msDepthRb);
    }
    function makeTex(w, h, fmt, type) {
      var tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, fmt, w, h, 0, gl.RGBA, type, null);
      return tex;
    }
    function attachTexFbo(tex) {
      var fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      return fbo;
    }
    function buildTargetsWith(w, h, hdr, samples) {
      var fmt = hdr ? gl.RGBA16F : gl.RGBA8;
      var type = hdr ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;
      var t = {
        w: w, h: h, hdr: hdr, samples: 0,
        qw: Math.max(1, w >> 2), qh: Math.max(1, h >> 2),
        ew: Math.max(1, w >> 3), eh: Math.max(1, h >> 3),
        dw: Math.max(1, w >> 2), dh: Math.max(1, h >> 2)
      };
      var ok = true;
      t.sceneTex = makeTex(w, h, fmt, type);
      t.sceneFbo = attachTexFbo(t.sceneTex);
      t.glassTex = makeTex(w, h, fmt, type);
      t.glassFbo = attachTexFbo(t.glassTex);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) ok = false;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      if (ok && samples > 0) {
        var maxS = gl.getParameter(gl.MAX_SAMPLES) | 0;
        samples = Math.min(samples, maxS);
        if (samples >= 2) {
          t.msFbo = gl.createFramebuffer();
          gl.bindFramebuffer(gl.FRAMEBUFFER, t.msFbo);
          t.msColorRb = gl.createRenderbuffer();
          gl.bindRenderbuffer(gl.RENDERBUFFER, t.msColorRb);
          gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, fmt, w, h);
          gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, t.msColorRb);
          t.msDepthRb = gl.createRenderbuffer();
          gl.bindRenderbuffer(gl.RENDERBUFFER, t.msDepthRb);
          gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.DEPTH_COMPONENT24, w, h);
          gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, t.msDepthRb);
          if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE) {
            t.samples = samples;
          } else {
            gl.deleteFramebuffer(t.msFbo); t.msFbo = null;
            gl.deleteRenderbuffer(t.msColorRb); t.msColorRb = null;
            gl.deleteRenderbuffer(t.msDepthRb); t.msDepthRb = null;
          }
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        }
      }
      if (!t.msFbo) {
        // non-MSAA path: sceneFbo needs its own depth buffer
        gl.bindFramebuffer(gl.FRAMEBUFFER, t.sceneFbo);
        t.depthRb = gl.createRenderbuffer();
        gl.bindRenderbuffer(gl.RENDERBUFFER, t.depthRb);
        gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, t.depthRb);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) ok = false;
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      }
      // bloom targets
      t.qTex0 = makeTex(t.qw, t.qh, fmt, type); t.qFbo0 = attachTexFbo(t.qTex0);
      t.qTex1 = makeTex(t.qw, t.qh, fmt, type); t.qFbo1 = attachTexFbo(t.qTex1);
      t.eTex0 = makeTex(t.ew, t.eh, fmt, type); t.eFbo0 = attachTexFbo(t.eTex0);
      t.eTex1 = makeTex(t.ew, t.eh, fmt, type); t.eFbo1 = attachTexFbo(t.eTex1);
      t.aTex0 = makeTex(t.ew, t.eh, fmt, type); t.aFbo0 = attachTexFbo(t.aTex0);
      t.aTex1 = makeTex(t.ew, t.eh, fmt, type); t.aFbo1 = attachTexFbo(t.aTex1);
      t.dTex0 = makeTex(t.dw, t.dh, fmt, type); t.dFbo0 = attachTexFbo(t.dTex0);
      t.dTex1 = makeTex(t.dw, t.dh, fmt, type); t.dFbo1 = attachTexFbo(t.dTex1);
      var bloomFbos = [t.qFbo0, t.qFbo1, t.eFbo0, t.eFbo1, t.aFbo0, t.aFbo1, t.dFbo0, t.dFbo1];
      for (var i = 0; i < bloomFbos.length; i++) {
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) ok = false;
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      if (!ok) { deleteTargets(t); return null; }
      return t;
    }
    function ensureTargets(w, h) {
      if (state.targets && state.targets.w === w && state.targets.h === h) return;
      deleteTargets(state.targets); state.targets = null;
      var t = buildTargetsWith(w, h, state.hdr, state.wantSamples);
      if (!t && state.hdr) {
        state.hdr = false;
        t = buildTargetsWith(w, h, false, state.wantSamples);
      }
      if (!t) t = buildTargetsWith(w, h, false, 0);
      if (!t) throw new Error('SwarmRenderer: unable to create render targets');
      state.targets = t;
      state.samples = t.samples;
      info.hdr = state.hdr;
      info.samples = t.samples;
      info.width = w; info.height = h;
    }

    // ---------------- capability detection
    var hasFloat = !!gl.getExtension('EXT_color_buffer_float');
    var hasHalf = !!gl.getExtension('EXT_color_buffer_half_float');
    state.hdr = opts.hdr !== false && (hasFloat || hasHalf);

    var info = {
      hdr: state.hdr, renderer: rendererStr, software: isSoftware,
      msaa: 0, samples: 0, width: 0, height: 0, dpr: 1, glError: 0, api: 'SwarmRenderer v2'
    };

    function resize() {
      if (state.disposed) return;
      var cw = canvas.clientWidth, ch = canvas.clientHeight;
      if (!cw || !ch) {
        cw = canvas.width || (typeof window !== 'undefined' ? window.innerWidth : 960) || 960;
        ch = canvas.height || (typeof window !== 'undefined' ? window.innerHeight : 540) || 540;
      }
      var dpr = Math.min((typeof window !== 'undefined' && window.devicePixelRatio) || 1, 1.5);
      var w = Math.max(1, Math.round(cw * dpr));
      var h = Math.max(1, Math.round(ch * dpr));
      if (w > 2560) { h = Math.max(1, Math.round(h * 2560 / w)); w = 2560; }
      var maxPix = 2560 * 1440;
      if (w * h > maxPix) { var s = Math.sqrt(maxPix / (w * h)); w = Math.max(1, Math.floor(w * s)); h = Math.max(1, Math.floor(h * s)); }
      state.cssW = canvas.clientWidth; state.cssH = canvas.clientHeight;
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      state.w = w; state.h = h; state.aspect = w / h;
      ensureTargets(w, h);
      info.dpr = dpr; info.width = w; info.height = h; info.msaa = state.wantSamples;
    }

    // ---------------- camera (v1 motion + optional story pullback / orbit / DOF look)
    function updateCamera(frame, time, dt) {
      var cam = state.cam;
      var par = (frame && frame.parallax) || {};
      var sv = frame && frame.story;
      var storyTarget = clamp(typeof sv === 'number' && isFinite(sv) ? sv : (sv ? 1 : 0), 0, 1);
      if (dt > 0) {
        state.storyAmt += (storyTarget - state.storyAmt) * (1 - Math.exp(-dt * 3.0));
      } else if (!state.camInit) {
        state.storyAmt = storyTarget;
      }
      var st = state.storyAmt;
      var tx = clamp(num(par.x, 0), -1, 1), ty = clamp(num(par.y, 0), -1, 1);
      tx *= (1 - 0.75 * st); ty *= (1 - 0.75 * st);
      if (dt > 0) {
        var k = 1 - Math.exp(-dt * 5.0);
        state.px += (tx - state.px) * k;
        state.py += (ty - state.py) * k;
      } else if (!state.camInit) {
        state.px = tx; state.py = ty;
      }
      var px = state.px, py = state.py;
      var shake = clamp(num(frame && frame.shake, 0), 0, 1);
      var aspect = state.aspect;
      var ds = clamp(1.5 / aspect, 0.74, 1.9);
      var t = time;
      // idle drift
      var dx = Math.sin(t * 0.21) * 0.55 + Math.sin(t * 0.13 + 1.1) * 0.28;
      var dy = Math.sin(t * 0.17 + 0.5) * 0.30;
      var dtx = Math.sin(t * 0.19 + 0.3) * 0.55;
      var dty = Math.sin(t * 0.23 + 0.8) * 0.22;
      var ex = (0 + dx + px * 2.2) * ds;
      var ey = 2.2 + (dy - py * 1.25) * ds;
      var ez = 32.5 * ds;
      var cx = (dtx + px * 1.15) * ds;
      var cyy = -0.15 + (dty - py * 0.55) * ds;
      var cz = 0.0;
      var roll = 0.0;
      var fov = 45.0 * Math.PI / 180;
      // story: pulled-back cinematic framing, slow orbit, slight roll, narrower FOV
      if (st > 0.001) {
        var orbit = Math.sin(t * 0.13) * 2.6 + Math.sin(t * 0.07 + 1.0) * 1.2;
        ex += orbit * st * ds;
        ey += (2.25 + Math.sin(t * 0.11) * 0.40) * st * ds;
        ez += 6.6 * st * ds;
        cx += (orbit * 0.25 + Math.sin(t * 0.09 + 2.0) * 0.8) * st * ds;
        cyy += 0.30 * st;
        roll += 0.040 * st * Math.sin(t * 0.15 + 0.4);
        fov *= 1.0 - 0.095 * st;
      }
      if (shake > 0.0001) {
        var s = shake;
        ex += (Math.sin(t * 47.0) * 0.55 + Math.sin(t * 71.3 + 1.3) * 0.35) * 0.42 * s * ds;
        ey += (Math.sin(t * 53.0 + 0.7) * 0.55 + Math.sin(t * 83.0 + 2.1) * 0.30) * 0.34 * s * ds;
        cx += (Math.sin(t * 61.0 + 2.0) * 0.50 + Math.sin(t * 39.0) * 0.30) * 0.34 * s * ds;
        cyy += (Math.sin(t * 67.0 + 1.0) * 0.60) * 0.30 * s * ds;
        roll += shake * 0.032 * Math.sin(t * 43.0);
        fov *= 1.0 + 0.012 * shake * Math.sin(t * 57.0);
      }
      var upx = Math.sin(roll), upy = Math.cos(roll), upz = 0;
      mat4LookAt(cam.view, ex, ey, ez, cx, cyy, cz, upx, upy, upz);
      mat4Perspective(cam.proj, fov, aspect, 0.45, 160.0);
      mat4Mul(cam.viewProj, cam.proj, cam.view);
      cam.right[0] = cam.view[0]; cam.right[1] = cam.view[4]; cam.right[2] = cam.view[8];
      cam.up[0] = cam.view[1]; cam.up[1] = cam.view[5]; cam.up[2] = cam.view[9];
      cam.pos[0] = ex; cam.pos[1] = ey; cam.pos[2] = ez;
      state.camInit = true;
      // projected centreline for the background halo
      var line = state.line;
      for (var i = 0; i < LINE_N; i++) {
        var x = -30 + (60 * i) / (LINE_N - 1);
        var cyp = centerY(x), czp = centerZ(x), rp = radiusAt(x);
        projectInternal(cam.viewProj, x, cyp, czp);
        var p0x = _pj.x, p0y = _pj.y;
        projectInternal(cam.viewProj, x, cyp + rp, czp);
        var p1y = _pj.y;
        line[i * 3] = p0x * aspect;
        line[i * 3 + 1] = 1.0 - p0y;
        line[i * 3 + 2] = Math.abs(p1y - p0y);
      }
    }

    var _pj = { x: 0, y: 0, w: 0, z: 0 };
    function projectInternal(m, x, y, z) {
      var cw = m[3] * x + m[7] * y + m[11] * z + m[15];
      var cx = m[0] * x + m[4] * y + m[8] * z + m[12];
      var cy = m[1] * x + m[5] * y + m[9] * z + m[13];
      var cz = m[2] * x + m[6] * y + m[10] * z + m[14];
      if (!(Math.abs(cw) > 1e-6)) { _pj.x = 0.5; _pj.y = 0.5; _pj.w = cw; _pj.z = 0; return _pj; }
      _pj.x = cx / cw * 0.5 + 0.5; _pj.y = 0.5 - cy / cw * 0.5; _pj.w = cw; _pj.z = cz / cw;
      return _pj;
    }
    function project(x, y, z) {
      projectInternal(state.cam.viewProj, num(x, 0), num(y, 0), num(z, 0));
      return { x: _pj.x, y: _pj.y, visible: _pj.w > 1e-4 && _pj.z >= -1 && _pj.z <= 1 };
    }

    // ---------------- dynamic instance upload
    function upload(view, count, stride, pass) {
      if (!view || typeof view.length !== 'number') return 0;
      var avail = Math.floor(view.length / stride);
      var n = Math.min(count, avail, pass.max);
      if (n <= 0) return 0;
      gl.bindBuffer(gl.ARRAY_BUFFER, pass.vbo);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, view, 0, n * stride);
      return n;
    }
    function putSph(buf, idx, x, y, z, r, cr, cg, cb, em, seed, kind, bulge, extra) {
      var o = idx * 12;
      buf[o] = x; buf[o + 1] = y; buf[o + 2] = z; buf[o + 3] = r;
      buf[o + 4] = cr; buf[o + 5] = cg; buf[o + 6] = cb; buf[o + 7] = em;
      buf[o + 8] = seed; buf[o + 9] = kind; buf[o + 10] = bulge; buf[o + 11] = extra;
    }

    // Build 3D sphere instances: clot lumps + leaking droplets + ambient WBCs + swarm cores.
    function buildSphereInstances(frame, time, dt) {
      var buf = state.sphData;
      var n = 0;
      var br = frame.breach;
      var t = time;
      if (br && br.length >= 12) {
        var nb = Math.min(num((frame.count && frame.count.breach), N_BREACH) | 0, N_BREACH, Math.floor(br.length / 12));
        for (var b = 0; b < nb; b++) {
          var o = b * 12;
          var stateB = br[o + 3];
          if (!(stateB >= 0.5)) continue; // state 0 hidden (also drops NaN)
          var bx = num(br[o], 0), by = num(br[o + 1], 0), bz = num(br[o + 2], 0);
          var clot = clamp(num(br[o + 4], 0), 0, 1);
          var age = Math.max(0, num(br[o + 5], 0));
          var size = clamp(num(br[o + 6], 1), 0.35, 3.0);
          var leak = Math.max(0, num(br[o + 7], 0));
          var ang = num(br[o + 8], Math.PI * 0.5);
          var seed = num(br[o + 11], 0.5);
          var bleeding = stateB < 1.5 ? 1 : 0;
          if (stateB > 1.5) clot = 1.0;
          var sa = Math.sin(ang), ca = Math.cos(ang);
          var nx = 0, ny = ca, nz = sa;           // outward wall normal (world)
          var btx = 0, bty = sa, btz = -ca;       // tangential ("up/down" around circumference)
          var R = size * 1.0;
          // ---- 3D fibrin/platelet clot mass filling rim -> centre as clot -> 1
          if (clot > 0.02) {
            var pulse = bleeding ? 0.20 + 0.40 * clot : 0.55 + 0.30 * (0.5 + 0.5 * Math.sin(t * 2.2 + seed * 15.0));
            for (var k = 0; k < LUMP_K && n < MAX_SPH - 60; k++) {
              var L = LUMPS[k];
              var fill = 1.0 - L.dist;
              if (fill > clot * 1.06 + 0.04) continue;
              var lead = fill > clot * 1.06 - 0.10 ? 1 : 0; // frontier lumps glow hotter
              var dxw = L.dx * 1.16 * R * 0.92;
              var dyw = L.dy * R * 0.90;
              var bulge = (0.05 + 0.15 * (1.0 - L.dist) * (0.35 + 0.65 * clot) + 0.11 * L.var1) * size;
              var px = bx + dxw + nx * (0.04 + bulge);
              var py = by + bty * dyw + ny * (0.04 + bulge);
              var pz = bz + btz * dyw + nz * (0.04 + bulge);
              var lr = size * (0.185 + 0.13 * L.var1) * (0.42 + 0.58 * clot);
              var goldness = clamp(0.18 + 0.50 * clot + 0.42 * L.var2, 0, 1);
              var cr = 0.60 + (1.48 - 0.60) * goldness;
              var cg = 0.055 + (0.78 - 0.055) * goldness * goldness;
              var cb = 0.065 + (0.28 - 0.065) * goldness * goldness;
              var em = pulse + (lead && bleeding ? 0.35 : 0) + (bleeding ? 0 : 0.25);
              putSph(buf, n, px, py, pz, lr, cr, cg, cb, em, seed + k * 0.137, 0.0, 1.0, 0.0);
              n++;
            }
          }
          // ---- leaking droplets / spurts in 3D (bleeding only)
          if (bleeding && clot < 0.96) {
            var leakAmt = clamp(leak * 1.15, 0.35, 1.8);
            var dropN = Math.min(26, Math.round(10 + 9 * leakAmt));
            var dropFade = 1.0 - 0.75 * clot;
            for (var d = 0; d < dropN && n < MAX_SPH - 12; d++) {
              var h1 = hash1(seed * 37.1 + d * 1.37), h2 = hash1(seed * 53.7 + d * 2.71), h3 = hash1(seed * 71.3 + d * 3.91), h4 = hash1(seed * 91.7 + d * 5.33);
              if (h4 > 0.35 + 0.65 * dropFade) continue;
              var tt = fract(t * (0.65 + 0.55 * h1) * (0.8 + 0.35 * leakAmt) + h2 * 7.0 + d * 0.37);
              var sx = (h3 * 2 - 1) * 0.80;
              var sy = -0.62 - 0.42 * h4;
              var outN = (0.04 + (0.42 + 0.85 * h1) * (tt - 0.28 * tt * tt)) * R;
              var fall = (-0.55 * tt - 2.05 * tt * tt) * R;
              var driftX = (0.25 * h3 - 0.5 * h1) * tt * R;
              var ppx = bx + nx * (0.06 + outN) + btx * (sy * R + fall) + sx * 1.05 * R + driftX;
              var ppy = by + ny * (0.06 + outN) + bty * (sy * R + fall);
              var ppz = bz + nz * (0.06 + outN) + btz * (sy * R + fall);
              var dr = Math.max(0.018, R * (0.050 + 0.085 * h3) * (1.15 - 0.85 * tt));
              var de = 1.35 + 0.55 * h2;
              putSph(buf, n, ppx, ppy, ppz, dr, 2.45, 0.14 + 0.12 * h1, 0.13, de, seed + d, 1.0, 0.35, 0.0);
              n++;
            }
          }
        }
      }
      // ---- ambient white blood cells drifting slowly through the lumen (purely visual)
      if (!HIDE.wbc && n < MAX_SPH - 40) {
        for (var w = 0; w < WBC_N; w++) {
          var s1 = hash1(w * 3.1 + 0.5), s2 = hash1(w * 5.7 + 1.5), s3 = hash1(w * 7.3 + 2.5), s4 = hash1(w * 9.9 + 3.5);
          var sxw = (s1 * 51.0 + t * (4.5 + 5.0 * s2)) % 51.0; if (sxw < 0) sxw += 51.0; sxw -= 25.5;
          var angw = s3 * TAU;
          var rf = (s4 * 2 - 1) * 0.62;
          var rw = radiusAt(sxw) * rf;
          var fx2 = sxw, fy2 = centerY(sxw) + rw * Math.cos(angw), fz2 = centerZ(sxw) + rw * Math.sin(angw);
          var radW = 0.42 + 0.30 * s2;
          var fadeW = smooth(29, 21, Math.abs(sxw));
          putSph(buf, n, fx2, fy2, fz2, radW, 0.86 * fadeW, 0.74 * fadeW, 0.90 * fadeW, 0.16, w * 0.173 + 0.1, 1.0, 0.55, 0.0);
          n++;
        }
      }
      // ---- swarm cores: true little 3D spheres inside the additive halos
      var sw = frame.swarm;
      if (sw && sw.length >= 8 && !HIDE.swarm) {
        var ns = Math.min(num((frame.count && frame.count.swarm), N_SWARM) | 0, N_SWARM, Math.floor(sw.length / 8));
        for (var i = 0; i < ns && n < MAX_SPH; i++) {
          var so = i * 8;
          var spx = num(sw[so], 0), spy = num(sw[so + 1], 0), spz = num(sw[so + 2], 0);
          var ssz = clamp(num(sw[so + 4], 0.2), 0.05, 1.0);
          var glow = clamp(num(sw[so + 5], 0), 0, 1.5), mode = clamp(num(sw[so + 6], 0), 0, 1);
          var sseed = num(sw[so + 7], 0.5);
          var coreR = ssz * (0.50 + 0.20 * mode);
          var heat = clamp(0.35 + 0.55 * glow + 0.35 * mode, 0, 1.4);
          putSph(buf, n, spx, spy, spz, coreR, 1.15 + 0.85 * heat, 0.68 + 0.55 * heat, 0.22 + 0.30 * heat, 0.65 + 0.85 * heat, sseed, 2.0, 0.0, 0.0);
          n++;
        }
      }
      return n;
    }

    // Build additive swarm trail instances [cur.xyz,width, tail.xyz,intensity].
    function buildTrails(frame, time, dt) {
      var sw = frame.swarm;
      if (!sw || sw.length < 8 || HIDE.swarm || HIDE.trail) return 0;
      var ns = Math.min(num((frame.count && frame.count.swarm), N_SWARM) | 0, N_SWARM, Math.floor(sw.length / 8));
      var td = state.trailData, tp = state.trailPos;
      var k = dt > 0 ? (1 - Math.exp(-dt * 7.0)) : 1;
      if (!state.trailInit && ns > 0) { k = 1; state.trailInit = true; }
      var cnt = 0;
      for (var i = 0; i < ns; i++) {
        var o = i * 8;
        var cx2 = num(sw[o], 0), cy2 = num(sw[o + 1], 0), cz2 = num(sw[o + 2], 0);
        var size = clamp(num(sw[o + 4], 0.2), 0.05, 1.0);
        var glow = clamp(num(sw[o + 5], 0), 0, 1.5), mode = clamp(num(sw[o + 6], 0), 0, 1);
        var t3 = i * 3;
        if (!state.trailInit) { tp[t3] = cx2; tp[t3 + 1] = cy2; tp[t3 + 2] = cz2; }
        else {
          tp[t3] += (cx2 - tp[t3]) * k;
          tp[t3 + 1] += (cy2 - tp[t3 + 1]) * k;
          tp[t3 + 2] += (cz2 - tp[t3 + 2]) * k;
        }
        var dx = cx2 - tp[t3], dy = cy2 - tp[t3 + 1], dz = cz2 - tp[t3 + 2];
        var speed = Math.sqrt(dx * dx + dy * dy + dz * dz);
        var inten = clamp(speed * 2.4, 0, 1) * (0.22 + 0.65 * glow + 0.55 * mode);
        if (inten < 0.015) continue;
        var to = cnt * 8;
        td[to] = cx2; td[to + 1] = cy2; td[to + 2] = cz2; td[to + 3] = size * (0.42 + 0.35 * glow);
        td[to + 4] = tp[t3]; td[to + 5] = tp[t3 + 1]; td[to + 6] = tp[t3 + 2]; td[to + 7] = inten;
        cnt++;
      }
      if (cnt > 0) {
        gl.bindBuffer(gl.ARRAY_BUFFER, passTrail.vbo);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, td, 0, cnt * 8);
      }
      return cnt;
    }

    // ---------------- render passes
    function bindSceneTarget() {
      var t = state.targets;
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.msFbo || t.sceneFbo);
      gl.viewport(0, 0, t.w, t.h);
    }

    function render(frame, timeMs) {
      if (state.disposed) return;
      frame = frame || {};
      var cw = canvas.clientWidth, ch = canvas.clientHeight;
      if ((cw && ch && (cw !== state.cssW || ch !== state.cssH)) || !state.targets) resize();
      var t = state.targets;
      var w = t.w, h = t.h;

      var ms = num(timeMs, null);
      var dt = 0;
      if (ms === null) { ms = (state.lastMs === null ? 0 : state.lastMs + 16.667); }
      if (state.lastMs !== null) dt = clamp((ms - state.lastMs) / 1000, 0, 0.1);
      state.lastMs = ms;
      state.time = ms / 1000;
      var time = state.time;

      var fi = frame.focus == null ? 7 : (frame.focus | 0);
      state.focus = (fi >= 0 && fi < N_BREACH) ? fi : 7;
      state.hold = frame.hold ? 1 : 0;
      state.blood = clamp(num(frame.blood, 1), 0, 1);
      state.phase = num(frame.phase, 0) | 0;
      state.mode = frame.mode ? 1 : 0;
      state.shake = clamp(num(frame.shake, 0), 0, 1);
      state.story = clamp(typeof frame.story === 'number' && isFinite(frame.story) ? frame.story : (frame.story ? 1 : 0), 0, 1);
      var flow = state.mode === 1 ? 1.12 : 1.0;

      updateCamera(frame, time, dt);
      var cam = state.cam;
      var aspect = state.aspect;
      var counts = frame.count || {};
      var res = [w, h];

      // ---------------- scene pass (MSAA / HDR)
      bindSceneTarget();
      gl.disable(gl.CULL_FACE);
      gl.disable(gl.BLEND);
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(true);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.depthMask(false);
      gl.colorMask(true, true, true, true);

      function setMatrices(p) {
        gl.uniformMatrix4fv(p.loc('uView'), false, cam.view);
        gl.uniformMatrix4fv(p.loc('uProj'), false, cam.proj);
        gl.uniform3f(p.loc('uCamRight'), cam.right[0], cam.right[1], cam.right[2]);
        gl.uniform3f(p.loc('uCamUp'), cam.up[0], cam.up[1], cam.up[2]);
        gl.uniform3f(p.loc('uCam'), cam.pos[0], cam.pos[1], cam.pos[2]);
      }
      function drawFS() { gl.bindVertexArray(fsVAO); gl.drawArrays(gl.TRIANGLES, 0, 3); }

      // 1) tissue backdrop
      var pr = progs.bg.use();
      gl.uniform1f(pr.loc('uTime'), time);
      gl.uniform1f(pr.loc('uAspect'), aspect);
      gl.uniform1f(pr.loc('uPx'), state.px);
      gl.uniform1f(pr.loc('uPy'), state.py);
      gl.uniform1f(pr.loc('uStory'), state.storyAmt);
      gl.uniform1i(pr.loc('uLineN'), LINE_N);
      gl.uniform3fv(pr.loc('uLine'), state.line);
      if (!HIDE.bg) drawFS();
      else { gl.clearColor(0.01, 0.004, 0.02, 1); gl.clear(gl.COLOR_BUFFER_BIT); }

      // 2) inflated halo shell (additive, no depth)
      if (!HIDE.halo) {
        gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
        pr = progs.halo.use();
        setMatrices(pr);
        gl.bindVertexArray(haloMesh.vao);
        gl.drawElements(gl.TRIANGLES, haloMesh.count, gl.UNSIGNED_SHORT, 0);
      }

      // 3) back wall (opaque, depth write)
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LESS); gl.depthMask(true);
      if (!HIDE.back) {
        gl.disable(gl.BLEND);
        pr = progs.back.use();
        setMatrices(pr);
        gl.uniform1f(pr.loc('uTime'), time);
        gl.bindVertexArray(tubeMesh.vao);
        gl.drawElements(gl.TRIANGLES, tubeMesh.count, gl.UNSIGNED_SHORT, 0);
      }

      // 4) red cells: instanced 3D biconcave meshes (opaque, depth-tested occluded 3D)
      if (frame.rbc && !HIDE.rbc) {
        var cRbc = Math.min(num(counts.rbc, N_RBC) | 0, N_RBC);
        var nRbc = upload(frame.rbc, cRbc, 12, cellRbc);
        if (nRbc > 0) {
          gl.disable(gl.BLEND);
          gl.depthMask(true);
          pr = progs.cell.use();
          setMatrices(pr);
          gl.uniform1f(pr.loc('uTime'), time);
          gl.uniform1f(pr.loc('uGold'), 0.0);
          gl.bindVertexArray(cellRbc.vao);
          gl.drawElementsInstanced(gl.TRIANGLES, cellRbc.count, gl.UNSIGNED_SHORT, 0, nRbc);
        }
      }
      // 5) ambient gold platelets: small true 3D meshes
      if (frame.plt && !HIDE.plt) {
        var cP = Math.min(num(counts.plt, N_PLT) | 0, N_PLT);
        var nP = upload(frame.plt, cP, 12, cellPlt);
        if (nP > 0) {
          gl.disable(gl.BLEND);
          gl.depthMask(true);
          pr = progs.cell.use();
          setMatrices(pr);
          gl.uniform1f(pr.loc('uTime'), time);
          gl.uniform1f(pr.loc('uGold'), 1.0);
          gl.bindVertexArray(cellPlt.vao);
          gl.drawElementsInstanced(gl.TRIANGLES, cellPlt.count, gl.UNSIGNED_SHORT, 0, nP);
        }
      }

      // 6) plasma dust streaks (additive, depth-tested, no write)
      if (!HIDE.dust) {
        gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
        gl.enable(gl.DEPTH_TEST); gl.depthMask(false);
        pr = progs.dust.use();
        setMatrices(pr);
        gl.uniform1f(pr.loc('uTime'), time);
        gl.uniform1f(pr.loc('uFlow'), flow);
        gl.bindVertexArray(passDust.vao);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, N_DUST);
      }

      // 7) player swarm halos + streak trails (additive HDR, depth-tested)
      if (frame.swarm && !HIDE.swarm) {
        var cS = Math.min(num(counts.swarm, N_SWARM) | 0, N_SWARM);
        var nS = upload(frame.swarm, cS, 8, passSwarm);
        var nT = buildTrails(frame, time, dt);
        if (nS > 0) {
          gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
          gl.enable(gl.DEPTH_TEST); gl.depthMask(false);
          pr = progs.swarm.use();
          setMatrices(pr);
          gl.uniform1f(pr.loc('uTime'), time);
          gl.bindVertexArray(passSwarm.vao);
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, nS);
        }
        if (nT > 0) {
          gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
          gl.enable(gl.DEPTH_TEST); gl.depthMask(false);
          pr = progs.trail.use();
          setMatrices(pr);
          gl.bindVertexArray(passTrail.vao);
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, nT);
        }
      }

      // 8) breach impostors (premultiplied alpha, occluded by cells)
      if (frame.breach && !HIDE.breach) {
        var cB = Math.min(num(counts.breach, N_BREACH) | 0, N_BREACH);
        var nB = upload(frame.breach, cB, 12, passBreach);
        if (nB > 0) {
          gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
          gl.enable(gl.DEPTH_TEST); gl.depthMask(false);
          pr = progs.breach.use();
          setMatrices(pr);
          gl.uniform1f(pr.loc('uTime'), time);
          gl.uniform1i(pr.loc('uFocus'), state.focus);
          gl.uniform1i(pr.loc('uHoldI'), state.hold);
          gl.bindVertexArray(passBreach.vao);
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, nB);
        }
      }

      // 9) 3D sphere instances: clot masses, droplets, WBCs, swarm cores (opaque, depth-tested + written)
      if (!HIDE.spheres) {
        var nSp = buildSphereInstances(frame, time, dt);
        if (nSp > 0) {
          gl.bindBuffer(gl.ARRAY_BUFFER, sphVBO);
          gl.bufferSubData(gl.ARRAY_BUFFER, 0, state.sphData, 0, nSp * 12);
          gl.disable(gl.BLEND);
          gl.enable(gl.DEPTH_TEST); gl.depthMask(true);
          pr = progs.sphere.use();
          setMatrices(pr);
          gl.uniform1f(pr.loc('uTime'), time);
          gl.bindVertexArray(sphPass.vao);
          gl.drawElementsInstanced(gl.TRIANGLES, sphPass.count, gl.UNSIGNED_SHORT, 0, nSp);
        }
      }

      // ---------------- resolve MSAA into sceneFbo
      var sceneFbo = t.sceneFbo;
      if (t.msFbo) {
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, t.msFbo);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, sceneFbo);
        gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      }

      // ---------------- glass pass: copy scene -> glassFbo, draw inner + outer front walls with refraction
      gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.depthMask(false);
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.glassFbo);
      gl.viewport(0, 0, w, h);
      gl.bindVertexArray(fsVAO);
      pr = progs.copy.use();
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, t.sceneTex);
      gl.uniform1i(pr.loc('uTex'), 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (!HIDE.glass) {
        gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        pr = progs.glass.use();
        setMatrices(pr);
        gl.uniform1f(pr.loc('uTime'), time);
        gl.uniform1f(pr.loc('uFlow'), flow);
        gl.uniform1f(pr.loc('uStory'), state.storyAmt);
        gl.uniform1f(pr.loc('uHold'), state.hold);
        gl.uniform2f(pr.loc('uRes'), w, h);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, t.sceneTex);
        gl.uniform1i(pr.loc('uScene'), 0);
        // inner membrane (thick wall illusion)
        gl.uniform1f(pr.loc('uInner'), 1.0);
        gl.bindVertexArray(innerMesh.vao);
        gl.drawElements(gl.TRIANGLES, innerMesh.count, gl.UNSIGNED_SHORT, 0);
        // outer glass
        gl.uniform1f(pr.loc('uInner'), 0.0);
        gl.bindVertexArray(tubeMesh.vao);
        gl.drawElements(gl.TRIANGLES, tubeMesh.count, gl.UNSIGNED_SHORT, 0);
      }

      // ---------------- bloom + anamorphic streak + DOF (all sampling glassTex)
      gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.depthMask(false);
      gl.bindVertexArray(fsVAO);
      // bright / quarter downsample
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.qFbo0);
      gl.viewport(0, 0, t.qw, t.qh);
      pr = progs.bright.use();
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, t.glassTex);
      gl.uniform1i(pr.loc('uTex'), 0);
      gl.uniform2f(pr.loc('uTexel'), 1 / w, 1 / h);
      gl.uniform1f(pr.loc('uThr'), state.hdr ? 1.22 : 0.60);
      gl.uniform1f(pr.loc('uKnee'), 0.42);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      pr = progs.blur.use();
      gl.uniform1i(pr.loc('uTex'), 0);
      function blurPass(srcTex, dstFbo, dw, dh, stepX, stepY) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, dstFbo);
        gl.viewport(0, 0, dw, dh);
        gl.bindTexture(gl.TEXTURE_2D, srcTex);
        gl.uniform2f(pr.loc('uStep'), stepX, stepY);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      if (!HIDE.bloom) {
        blurPass(t.qTex0, t.qFbo1, t.qw, t.qh, 1.0 / t.qw, 0);
        blurPass(t.qTex1, t.qFbo0, t.qw, t.qh, 0, 1.0 / t.qh);
        blurPass(t.qTex0, t.qFbo1, t.qw, t.qh, 1.25 / t.qw, 0);
        blurPass(t.qTex1, t.qFbo0, t.qw, t.qh, 0, 1.25 / t.qh);
      }
      // eighth downsample of quarter bloom + blur
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.eFbo0);
      gl.viewport(0, 0, t.ew, t.eh);
      pr = progs.bright.use();
      gl.bindTexture(gl.TEXTURE_2D, t.qTex0);
      gl.uniform1i(pr.loc('uTex'), 0);
      gl.uniform2f(pr.loc('uTexel'), 0.5 / t.ew, 0.5 / t.eh);
      gl.uniform1f(pr.loc('uThr'), -1.0);
      gl.uniform1f(pr.loc('uKnee'), 1.0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      pr = progs.blur.use();
      gl.uniform1i(pr.loc('uTex'), 0);
      if (!HIDE.bloom) {
        blurPass(t.eTex0, t.eFbo1, t.ew, t.eh, 1.0 / t.ew, 0);
        blurPass(t.eTex1, t.eFbo0, t.ew, t.eh, 0, 1.0 / t.eh);
        blurPass(t.eTex0, t.eFbo1, t.ew, t.eh, 1.2 / t.ew, 0);
        blurPass(t.eTex1, t.eFbo0, t.ew, t.eh, 0, 1.2 / t.eh);
      }
      // anamorphic gold streak: bright extract at eighth res + horizontal-only blur
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.aFbo0);
      gl.viewport(0, 0, t.ew, t.eh);
      pr = progs.bright.use();
      gl.bindTexture(gl.TEXTURE_2D, t.qTex0);
      gl.uniform1i(pr.loc('uTex'), 0);
      gl.uniform2f(pr.loc('uTexel'), 0.5 / t.ew, 0.5 / t.eh);
      gl.uniform1f(pr.loc('uThr'), state.hdr ? 0.80 : 0.45);
      gl.uniform1f(pr.loc('uKnee'), 0.5);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      pr = progs.blur.use();
      gl.uniform1i(pr.loc('uTex'), 0);
      blurPass(t.aTex0, t.aFbo1, t.ew, t.eh, 1.5 / t.ew, 0);
      blurPass(t.aTex1, t.aFbo0, t.ew, t.eh, 1.9 / t.ew, 0);
      blurPass(t.aTex0, t.aFbo1, t.ew, t.eh, 2.3 / t.ew, 0);
      blurPass(t.aTex1, t.aFbo0, t.ew, t.eh, 2.7 / t.ew, 0);
      blurPass(t.aTex0, t.aFbo1, t.ew, t.eh, 3.1 / t.ew, 0);
      // DOF blur buffer (quarter res, blurred scene copy) — used when frame.story
      if (state.storyAmt > 0.002) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, t.dFbo0);
        gl.viewport(0, 0, t.dw, t.dh);
        pr = progs.bright.use();
        gl.bindTexture(gl.TEXTURE_2D, t.glassTex);
        gl.uniform1i(pr.loc('uTex'), 0);
        gl.uniform2f(pr.loc('uTexel'), 1 / w, 1 / h);
        gl.uniform1f(pr.loc('uThr'), -1.0);
        gl.uniform1f(pr.loc('uKnee'), 1.0);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        pr = progs.blur.use();
        gl.uniform1i(pr.loc('uTex'), 0);
        blurPass(t.dTex0, t.dFbo1, t.dw, t.dh, 1.8 / t.dw, 0);
        blurPass(t.dTex1, t.dFbo0, t.dw, t.dh, 0, 1.8 / t.dh);
        blurPass(t.dTex0, t.dFbo1, t.dw, t.dh, 2.8 / t.dw, 0);
        blurPass(t.dTex1, t.dFbo0, t.dw, t.dh, 0, 2.8 / t.dh);
        blurPass(t.dTex0, t.dFbo1, t.dw, t.dh, 3.2 / t.dw, 0);
        blurPass(t.dTex1, t.dFbo0, t.dw, t.dh, 3.2 / t.dw, 0);
      }

      // ---------------- composite to canvas
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, w, h);
      pr = progs.composite.use();
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t.glassTex);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, t.qTex0);
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, t.eTex0);
      gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, t.aTex1);
      gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, t.dTex0);
      gl.uniform1i(pr.loc('uScene'), 0);
      gl.uniform1i(pr.loc('uBloomQ'), 1);
      gl.uniform1i(pr.loc('uBloomE'), 2);
      gl.uniform1i(pr.loc('uAna'), 3);
      gl.uniform1i(pr.loc('uDof'), 4);
      gl.uniform1f(pr.loc('uTime'), time);
      gl.uniform1f(pr.loc('uAspect'), aspect);
      gl.uniform1f(pr.loc('uBlood'), state.blood);
      gl.uniform1f(pr.loc('uPhase'), state.phase);
      gl.uniform1f(pr.loc('uShake'), state.shake);
      gl.uniform1f(pr.loc('uFocusGlow'), state.focus < 7 ? 1.0 : 0.0);
      gl.uniform1f(pr.loc('uBloomMul'), state.bloom);
      gl.uniform1f(pr.loc('uHold'), state.hold);
      gl.uniform1f(pr.loc('uStory'), state.story);
      gl.uniform1f(pr.loc('uStoryAmt'), state.storyAmt);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindVertexArray(null);

      if (state.debug) { state.glError = gl.getError(); info.glError = state.glError; }
    }

    function dispose() {
      if (state.disposed) return;
      state.disposed = true;
      try {
        deleteTargets(state.targets); state.targets = null;
        var bufs = [cornerBuf, cellRbc.vbo, cellPlt.vbo, sphVBO, passSwarm.vbo, passTrail.vbo, passBreach.vbo, passDust.vbo];
        for (var i = 0; i < bufs.length; i++) gl.deleteBuffer(bufs[i]);
        var vaos = [fsVAO, tubeMesh.vao, innerMesh.vao, haloMesh.vao, cellRbc.vao, cellPlt.vao, sphPass.vao, passSwarm.vao, passTrail.vao, passBreach.vao, passDust.vao];
        for (var j = 0; j < vaos.length; j++) gl.deleteVertexArray(vaos[j]);
        for (var k in progs) if (progs[k]) gl.deleteProgram(progs[k].p);
        gl.bindVertexArray(null);
        var ext = gl.getExtension('WEBGL_lose_context');
        if (ext) ext.loseContext();
      } catch (e) { /* ignore */ }
    }

    resize();
    updateCamera(null, 0, 0);

    var api = {
      ok: true,
      resize: resize,
      render: render,
      project: project,
      info: info,
      dispose: dispose
    };
    if (typeof opts.onReady === 'function') {
      try { opts.onReady(info); } catch (e) { setTimeout(function () { throw e; }, 0); }
    }
    return api;
  }

  window.SwarmRenderer = { create: create, version: '2.0' };
})();
