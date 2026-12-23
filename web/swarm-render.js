/* CORPUSCLE: SWARM — custom WebGL2 3D renderer.
 * Plain script (no imports, no external assets). Exposes window.SwarmRenderer.create(canvas, opts).
 * See swarm/ABI.md for the contract. All geometry/tube math mirrors the shared ABI formulas.
 *
 * Usage:
 *   var R = window.SwarmRenderer.create(canvas, { onReady, hdr });   // throws on failure
 *   R.ok                     -> true once the GL context, programs and targets are ready
 *   R.resize()               -> re-read the CSS size (render() also self-checks every frame)
 *   R.render(frame, timeMs)  -> draw one frame from the wasm buffers in `frame` (see ABI.md)
 *   R.project(x, y, z)       -> { x, y, visible } normalized [0..1], y down, exact camera of the last render()
 *   R.info                   -> { hdr, renderer, software, msaa, samples, width, height, dpr, glError, api }
 *   R.dispose()              -> optional cleanup
 *
 * Optional extra opts (beyond the contract): msaa (default 4 on hardware GL, 0 on software rasterizers),
 * bloom (multiplier, default 1), debug (populates info.glError after each render; used by the probe),
 * hide ("bg,rbc,..." debugging aid used by tests/render_probe.mjs), preserveDrawingBuffer.
 *
 * Pipeline: tissue backdrop -> inflated halo shell -> inner back wall (depth) -> 1600 instanced
 * red cells -> 220 ambient gold platelets -> plasma dust streaks -> 32 HDR swarm orbs -> 7 breach
 * impostors -> translucent front glass -> [MSAA resolve] -> quarter-res bright/blur + eighth-res
 * bloom -> composite (bloom, filmic tonemap, grade, vignette, grain) to the canvas.
 * RGBA16F scene/bloom targets when EXT_color_buffer_float is available, clean RGBA8 fallback.
 */
(function () {
  'use strict';

  var TAU = Math.PI * 2;
  var N_RBC = 1600, N_PLT = 220, N_SWARM = 32, N_BREACH = 7;
  var LINE_N = 28;

  // ------------------------------------------------------------------ shared tube geometry
  function centerY(x) { return 1.10 * Math.sin(0.21 * x) + 0.45 * Math.sin(0.43 * x + 0.6); }
  function centerZ(x) { return 0.70 * Math.sin(0.17 * x + 0.9); }
  function radiusAt(x) { var d = (x - 2.5) / 4.2; return 4.15 - 0.85 * Math.exp(-d * d) + 0.25 * Math.sin(0.33 * x + 0.5); }
  function tubePoint(x, rf, a) { var r = radiusAt(x) * rf; return [x, centerY(x) + r * Math.cos(a), centerZ(x) + r * Math.sin(a)]; }

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function num(v, d) { return (typeof v === 'number' && isFinite(v)) ? v : d; }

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
    // x = normalize(cross(up, z))
    var xx = uy * zz - uz * zy, xy = uz * zx - ux * zz, xz = ux * zy - uy * zx;
    var xl = Math.hypot(xx, xy, xz) || 1; xx /= xl; xy /= xl; xz /= xl;
    // y = cross(z, x)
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

  var VS_FULL = [
    '#version 300 es',
    'out vec2 vUv;',
    'void main(){',
    '  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));',
    '  vUv = p;',
    '  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);',
    '}'
  ].join('\n');

  // ------------------------------------------------------------------ background: living tissue
  var FS_BG = [
    '#version 300 es',
    'precision highp float;',
    'in vec2 vUv; out vec4 outColor;',
    'uniform float uTime, uAspect, uPx, uPy;',
    'uniform int uLineN;',
    'uniform vec3 uLine[' + LINE_N + '];',
    NOISE,
    'void main(){',
    '  float t = uTime;',
    '  vec2 u = vec2(vUv.x * uAspect, vUv.y);',
    '  vec2 uq = u + vec2(-uPx * 0.05, uPy * 0.05);',
    '  vec2 p = uq * vec2(2.1, 2.4);',
    '  vec2 w = vec2(fbm(p + vec2(t * 0.020, 0.0)), fbm(p + vec2(5.2, 1.3) - vec2(0.0, t * 0.016)));',
    '  float f = fbm(p * 1.35 + w * 1.8 + vec2(0.0, t * 0.012));',
    '  float f2 = fbm(p * 3.3 - w * 0.8 + 9.1);',
    '  vec3 cDeep = vec3(0.014, 0.004, 0.026);',
    '  vec3 cMid  = vec3(0.058, 0.013, 0.074);',
    '  vec3 cWarm = vec3(0.135, 0.028, 0.070);',
    '  vec3 col = mix(cDeep, cMid, ss(0.20, 0.75, f));',
    '  col = mix(col, cWarm, ss(0.50, 0.98, f2) * 0.55);',
    '  float rn = abs(fbm(p * 2.2 + w * 1.3 + 3.7) - 0.5);',
    '  col += vec3(0.17, 0.035, 0.07) * ss(0.030, 0.0, rn) * 0.50;',
    // organic cell field
    '  {',
    '    vec2 g = uq * vec2(6.2, 7.6);',
    '    vec2 gi = floor(g), gf = fract(g);',
    '    float d1 = 9.0, d2 = 9.0;',
    '    for (int j = -1; j <= 1; j++){',
    '      for (int i = -1; i <= 1; i++){',
    '        vec2 o = vec2(float(i), float(j));',
    '        vec2 h = hash22(gi + o);',
    '        vec2 c = o + 0.5 + 0.42 * sin(t * 0.42 + 6.2831 * h) - gf;',
    '        float d = dot(c, c);',
    '        if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) { d2 = d; }',
    '      }',
    '    }',
    '    float e = sqrt(d2) - sqrt(d1);',
    '    float memb = ss(0.11, 0.015, e);',
    '    float core = ss(0.46, 0.02, sqrt(d1));',
    '    col += vec3(0.062, 0.018, 0.066) * core * 0.85;',
    '    col += vec3(0.20, 0.058, 0.115) * memb * 0.45;',
    '    col *= 1.0 - 0.22 * memb;',
    '  }',
    // second smaller cell layer (subtle)
    '  {',
    '    vec2 g = uq * vec2(15.0, 17.5) + 3.1;',
    '    vec2 gi = floor(g), gf = fract(g);',
    '    float d1 = 9.0, d2 = 9.0;',
    '    for (int j = -1; j <= 1; j++){',
    '      for (int i = -1; i <= 1; i++){',
    '        vec2 o = vec2(float(i), float(j));',
    '        vec2 h = hash22(gi + o);',
    '        vec2 c = o + 0.25 + 0.5 * h - gf;',
    '        float d = dot(c, c);',
    '        if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) { d2 = d; }',
    '      }',
    '    }',
    '    float e = sqrt(d2) - sqrt(d1);',
    '    col += vec3(0.075, 0.025, 0.055) * ss(0.08, 0.0, e) * 0.15;',
    '  }',
    // warm glow around projected vessel
    '  float dmin = 1e3;',
    '  for (int i = 0; i < ' + (LINE_N - 1) + '; i++){',
    '    if (i >= uLineN - 1) break;',
    '    vec2 a = uLine[i].xy, b = uLine[i + 1].xy;',
    '    vec2 pa = uq - a, ba = b - a;',
    '    float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-7), 0.0, 1.0);',
    '    float d = length(pa - ba * h) - mix(uLine[i].z, uLine[i + 1].z, h);',
    '    if (d < dmin) dmin = d;',
    '  }',
    '  float db = max(dmin, 0.0);',
    '  col += vec3(0.85, 0.17, 0.20) * exp(-db * 15.0) * 0.26;',
    '  col += vec3(0.36, 0.055, 0.17) * exp(-db * 2.8) * 0.20;',
    '  vec2 vc = vUv - 0.5;',
    '  col *= 1.0 - 0.35 * ss(0.35, 0.95, length(vc * vec2(1.1, 1.35)));',
    '  col += (hash21(gl_FragCoord.xy + fract(t)) - 0.5) * 0.004;',
    '  outColor = vec4(max(col, 0.0), 1.0);',
    '}'
  ].join('\n');

  // ------------------------------------------------------------------ tube (mesh) shaders
  var VS_TUBE = [
    '#version 300 es',
    'precision highp float;',
    'layout(location = 0) in vec3 aPos;',
    'layout(location = 1) in vec3 aNormal;',
    'layout(location = 2) in vec3 aUv;',
    'uniform mat4 uView, uProj;',
    'out vec3 vWorld; out vec3 vNormal; out vec3 vUv;',
    'void main(){',
    '  vWorld = aPos; vNormal = aNormal; vUv = aUv;',
    '  gl_Position = uProj * uView * vec4(aPos, 1.0);',
    '}'
  ].join('\n');

  var FS_HALO = [
    '#version 300 es',
    'precision highp float;',
    'in vec3 vWorld; in vec3 vNormal; in vec3 vUv;',
    'out vec4 outColor;',
    'uniform vec3 uCam;',
    'void main(){',
    '  vec3 N = normalize(vNormal);',
    '  vec3 V = normalize(uCam - vWorld);',
    '  float f = 1.0 - abs(dot(N, V));',
    '  float g = pow(f, 3.4);',
    '  float endFade = 1.0 - smoothstep(21.0, 30.0, abs(vUv.x));',
    '  vec3 col = vec3(0.95, 0.22, 0.27) * g * 0.28 + vec3(0.42, 0.06, 0.22) * pow(f, 3.0) * 0.055;',
    '  col *= endFade;',
    '  outColor = vec4(col, 1.0);',
    '}'
  ].join('\n');

  var FS_BACK = [
    '#version 300 es',
    'precision highp float;',
    'in vec3 vWorld; in vec3 vNormal; in vec3 vUv;',
    'out vec4 outColor;',
    'uniform vec3 uCam; uniform float uTime;',
    NOISE,
    'void main(){',
    '  vec3 N = normalize(vNormal);',
    '  vec3 V = normalize(uCam - vWorld);',
    '  float ndv = dot(N, V);',
    '  if (ndv > 0.0) discard;', // keep only the far (inner) half of the tube
    '  float ndvi = -ndv;',
    '  float t = uTime;',
    '  float s = vUv.x, ang = vUv.y;',
    '  vec2 ca = vec2(cos(ang), sin(ang));',
    '  vec2 tp = vec2(s * 0.42 + t * 0.03, ang * 2.0);',
    '  float f = fbm(tp + ca * 0.7);',
    '  float f2 = fbm(tp * 2.6 + vec2(3.3, 1.7) - vec2(t * 0.05, 0.0));',
    '  vec3 cA = vec3(0.016, 0.005, 0.028);',
    '  vec3 cB = vec3(0.062, 0.012, 0.044);',
    '  vec3 cC = vec3(0.150, 0.028, 0.058);',
    '  vec3 col = mix(cA, cB, ss(0.22, 0.78, f));',
    '  col = mix(col, cC, ss(0.55, 0.96, f2) * 0.42);',
    // endothelial cobblestone cells
    '  vec2 g = vec2(ang * 7.0, s * 0.62);',
    '  vec2 gi = floor(g), gf = fract(g);',
    '  float d1 = 9.0, d2 = 9.0;',
    '  for (int j = -1; j <= 1; j++){',
    '    for (int i = -1; i <= 1; i++){',
    '      vec2 o = vec2(float(i), float(j));',
    '      vec2 h = hash22(gi + o);',
    '      vec2 c = o + 0.5 + 0.38 * sin(h * 6.28 + s * 0.11) - gf;',
    '      float d = dot(c, c);',
    '      if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) { d2 = d; }',
    '    }',
    '  }',
    '  float e = sqrt(d2) - sqrt(d1);',
    '  float memb = ss(0.10, 0.02, e);',
    '  float core = ss(0.42, 0.03, sqrt(d1));',
    '  col += vec3(0.070, 0.014, 0.040) * core * 0.60;',
    '  col += vec3(0.21, 0.045, 0.085) * memb * 0.55;',
    '  col *= 1.0 - 0.25 * memb;',
    // faint longitudinal vessels (flow lines)
    '  float vn = abs(vnoise(vec2(ang * 6.5 + 3.0, s * 0.26 + t * 0.10)) - 0.5);',
    '  col += vec3(0.24, 0.035, 0.065) * ss(0.040, 0.0, vn) * 0.50;',
    // drifting plasma wisps sliding along the far wall (gives the lumen life)
    '  float wisp = vnoise(vec2(s * 0.30 - t * 0.85, ang * 2.1 + 1.6 * sin(s * 0.24 + t * 0.18)));',
    '  wisp = pow(wisp, 3.2);',
    '  col += vec3(0.40, 0.070, 0.105) * wisp * 0.50 * (0.30 + 0.70 * ndvi);',
    // inner wall bounce from lumen light: brighter toward grazing edges gives depth, warmed toward mid-vessel
    '  col *= (0.55 + 0.62 * ndvi) * (0.72 + 0.40 * exp(-pow(s / 16.0, 2.0)));',
    // depth fog
    '  float dist = length(uCam - vWorld);',
    '  float fog = smoothstep(23.0, 55.0, dist);',
    '  col = mix(col, vec3(0.032, 0.008, 0.042), fog * 0.66);',
    '  float endFade = 1.0 - smoothstep(20.0, 29.5, abs(s));',
    '  col *= 0.35 + 0.65 * endFade;',
    '  col += (hash21(gl_FragCoord.xy) - 0.5) * 0.003;',
    '  outColor = vec4(max(col, 0.0), 1.0);',
    '}'
  ].join('\n');

  var FS_GLASS = [
    '#version 300 es',
    'precision highp float;',
    'in vec3 vWorld; in vec3 vNormal; in vec3 vUv;',
    'out vec4 outColor;',
    'uniform vec3 uCam; uniform float uTime, uFlow;',
    NOISE,
    'void main(){',
    '  vec3 N = normalize(vNormal);',
    '  vec3 V = normalize(uCam - vWorld);',
    '  float ndv = dot(N, V);',
    '  if (ndv < 0.0) discard;', // camera-facing outer half only
    '  float t = uTime * uFlow;',
    '  float s = vUv.x, ang = vUv.y;',
    '  float ndc = clamp(ndv, 0.0, 1.0);',
    '  float fres = pow(1.0 - ndc, 3.0);',
    // flow shimmer: streaks sliding along the vessel, wrapped around the circumference
    '  vec2 fp = vec2(s * 0.62 - t * 7.0, ang * 3.0);',
    '  float streak = vnoise(fp) * vnoise(vec2(fp.x * 0.45 - 3.0, fp.y * 1.7 + 4.0));',
    '  streak = ss(0.20, 0.62, streak);',
    '  float fil = ss(0.020, 0.0, abs(vnoise(vec2(ang * 11.0 + s * 0.25, s * 0.42 - t * 2.6)) - 0.5));',
    // endothelial ridge shimmer
    '  float ridge = 0.5 + 0.5 * sin(s * 6.5 + sin(ang * 3.0 + s * 0.35) * 1.3);',
    '  float ridgeGlow = pow(ridge, 10.0);',
    // lights
    '  vec3 L1 = normalize(vec3(-0.35, 0.85, 0.55));',
    '  vec3 H1 = normalize(L1 + V);',
    '  float ndh = max(dot(N, H1), 0.0);',
    '  float spec = pow(ndh, 170.0);',
    '  float gloss = pow(ndh, 34.0) * (0.50 + 0.50 * vnoise(vec2(s * 0.55 - t * 1.6, 2.0 + ang * 0.5)));',
    '  float sheen = pow(ndh, 14.0);',
    '  vec3 L2 = normalize(vec3(0.55, -0.55, 0.62));',
    '  float spec2 = pow(max(dot(N, normalize(L2 + V)), 0.0), 24.0);',
    '  float upBias = 0.62 + 0.38 * N.y;',
    '  vec3 rimCol = vec3(1.10, 0.30, 0.38);',
    '  vec3 specCol = vec3(1.0, 0.76, 0.70);',
    '  vec3 glowCol = vec3(1.0, 0.30, 0.28);',
    '  vec3 add = vec3(0.0);',
    '  add += rimCol * fres * 0.40 * upBias;',
    '  add += specCol * (spec * 0.50 + gloss * 0.40);',
    '  add += vec3(0.80, 0.18, 0.22) * sheen * 0.020 * upBias;',
    '  add += glowCol * streak * (0.018 + 0.30 * fres) * 0.19;',
    '  add += vec3(1.0, 0.55, 0.46) * fil * (0.018 + 0.25 * fres) * 0.17;',
    '  add += vec3(1.0, 0.42, 0.32) * ridgeGlow * fres * 0.06;',
    '  add += specCol * spec2 * 0.11;',
    '  float alpha = clamp(0.022 + 0.22 * fres + 0.15 * streak * (0.35 + fres) + 0.07 * fil + spec * 0.40, 0.0, 0.55);',
    '  vec3 base = vec3(0.22, 0.030, 0.085) * (0.35 + 0.65 * upBias);',
    '  vec3 col = base * alpha + add;',
    '  float endFade = 1.0 - smoothstep(20.0, 29.5, abs(s));',
    '  col *= 0.15 + 0.85 * endFade;',
    '  alpha *= 0.3 + 0.7 * endFade;',
    '  outColor = vec4(col, alpha);',
    '}'
  ].join('\n');

  // ------------------------------------------------------------------ red cells (instanced billboards)
  var VS_RBC = [
    '#version 300 es',
    'precision highp float;',
    'layout(location = 0) in vec3 aPos;',
    'layout(location = 1) in vec4 aA;', // phase, stretch, shade, size
    'layout(location = 2) in vec4 aB;', // s, angle, radial, speedNorm
    'layout(location = 3) in float aSalt;',
    'layout(location = 4) in vec2 aCorner;',
    'uniform mat4 uView, uProj;',
    'uniform vec3 uCamRight, uCamUp;',
    'uniform float uTime;',
    'out vec2 vDisc; out float vShade; out float vSalt; out float vFog; out float vDepthLit; out float vAxial;',
    'void main(){',
    '  float phase = aA.x;',
    '  float stretch = clamp(aA.y, 0.0, 0.6);',
    '  float shade = clamp(aA.z, 0.0, 1.0);',
    '  float size = aA.w;',
    '  float salt = aSalt;',
    '  vec2 q = aCorner;',
    // flowing cells elongate along the vessel axis (world +X ~ camera right)
    '  float sx = 1.0 + stretch * 1.25;',
    '  float sy = inversesqrt(sx);',
    '  vec2 d = vec2(q.x * sx, q.y * sy);',
    // in-plane tumble
    '  float rot = phase * 0.85 + salt * 6.2831;',
    '  float cr = cos(rot), sr = sin(rot);',
    '  d = mat2(cr, -sr, sr, cr) * d;',
    // edge-on squash along a tumbling axis so the disc visibly flips
    '  float sq = 0.30 + 0.70 * abs(cos(phase * 0.80 + salt * 5.0));',
    '  vec2 axis = vec2(cos(phase * 0.47 + salt * 4.0), sin(phase * 0.47 + salt * 4.0));',
    '  float along = dot(d, axis);',
    '  d -= axis * along * (1.0 - sq);',
    // tiny living bob
    '  d += vec2(sin(uTime * 2.3 + salt * 31.0), cos(uTime * 1.9 + salt * 17.0)) * 0.018;',
    '  vec3 world = aPos + uCamRight * (d.x * size) + uCamUp * (d.y * size);',
    '  vec4 vp = uView * vec4(world, 1.0);',
    '  float dist = -vp.z;',
    '  gl_Position = uProj * vp;',
    '  vDisc = q; vShade = shade; vSalt = salt;',
    '  vDepthLit = mix(0.40, 1.0, smoothstep(38.5, 27.5, dist));',
    '  vAxial = 1.0 - smoothstep(16.0, 30.0, abs(aB.x));',
    '  vFog = smoothstep(30.0, 58.0, dist);',
    '}'
  ].join('\n');

  var FS_RBC = [
    '#version 300 es',
    'precision highp float;',
    'in vec2 vDisc; in float vShade; in float vSalt; in float vFog; in float vDepthLit; in float vAxial;',
    'out vec4 outColor;',
    'float ss(float a, float b, float x){ float t = clamp((x - a) / (b - a), 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }',
    'void main(){',
    '  vec2 p = vDisc;',
    '  float r0 = length(p);',
    '  float ang0 = atan(p.y, p.x);',
    // organic, slightly irregular outline per cell
    '  float wob = 1.0 + 0.032 * sin(ang0 * 3.0 + vSalt * 23.0) + 0.018 * sin(ang0 * 5.0 - vSalt * 11.0);',
    '  float rn = r0 / wob;',
    '  float aa = fwidth(r0) * 1.15 + 1e-4;',
    '  float cov = 1.0 - smoothstep(1.0 - aa, 1.0, rn);',
    '  if (cov < 0.01) discard;',
    '  float r = rn;',
    '  vec2 dir = r > 1e-4 ? p / r : vec2(0.0);',
    // biconcave profile: toroidal rim ridge at r0 = 0.70, half-width 0.30
    '  float u = (r - 0.70) / 0.30;',
    '  float slope = clamp(u, -1.0, 1.0);',
    '  float nz = sqrt(max(1.0 - slope * slope * 0.82, 0.06));',
    '  vec3 N = normalize(vec3(dir * slope * 0.92, nz));',
    '  vec3 L = normalize(vec3(-0.46, 0.62, 0.64));',
    '  vec3 H = normalize(L + vec3(0.0, 0.0, 1.0));',
    '  float ndl = max(dot(N, L), 0.0);',
    '  float ndh = max(dot(N, H), 0.0);',
    '  float spec = pow(ndh, 72.0);',
    '  float specWide = pow(ndh, 16.0);',
    '  vec3 deep = vec3(0.100, 0.002, 0.008);',
    '  vec3 mid  = vec3(0.370, 0.012, 0.018);',
    '  vec3 pallor = vec3(0.520, 0.060, 0.044);',
    '  float thick = exp(-pow((r - 0.70) / 0.25, 2.0));',
    '  float pall = exp(-pow(r / 0.36, 2.0));',
    '  vec3 base = mix(mid, deep, thick * 0.82);',
    '  base *= 0.42 + 0.80 * ndl;',
    '  base = mix(base, pallor, pall * (0.62 - 0.30 * thick));',
    '  float dimple = exp(-pow((r - 0.33) / 0.070, 2.0)) * 0.16;',
    '  base *= 1.0 - dimple;',
    // per-cell variety: some more coral/orange, some deeper magenta
    '  base *= mix(vec3(0.90, 0.86, 0.98), vec3(1.14, 1.00, 0.82), vShade);',
    '  base *= 0.80 + 0.40 * vShade;',
    '  float sh = ss(-0.25, 0.8, dot(p, vec2(0.55, -0.62)));',
    '  base *= 1.0 - 0.42 * sh;',
    // dark contour near the rim so overlapping cells separate cleanly
    '  base *= 1.0 - 0.30 * ss(0.87, 0.985, r);',
    '  base *= vDepthLit * (0.55 + 0.45 * vAxial);',
    '  float dl = (0.55 + 0.45 * vDepthLit) * (0.6 + 0.4 * vAxial);',
    '  vec3 sheen = vec3(1.0, 0.80, 0.72) * spec * 1.45 * dl + vec3(0.34, 0.050, 0.040) * specWide * 0.30 * dl;',
    '  float edge = ss(0.88, 0.99, r) * (1.0 - ss(0.975, 1.0, r));',
    '  float lit = max(dot(dir, normalize(vec2(-0.42, 0.72))), 0.0);',
    '  vec3 rim = vec3(0.95, 0.23, 0.30) * edge * (0.02 + 0.34 * lit * lit * lit) * (0.5 + 0.5 * vDepthLit);',
    '  vec3 col = base + sheen + rim;',
    '  col = mix(col, vec3(0.030, 0.007, 0.034), vFog * 0.60 + (1.0 - vAxial) * 0.30);',
    '  outColor = vec4(col * cov, cov);',
    '}'
  ].join('\n');

  // ------------------------------------------------------------------ ambient gold platelets
  var VS_PLT = [
    '#version 300 es',
    'precision highp float;',
    'layout(location = 0) in vec3 aPos;',
    'layout(location = 1) in vec4 aA;', // phase, stretch, shade, size
    'layout(location = 2) in vec4 aB;',
    'layout(location = 3) in float aSalt;',
    'layout(location = 4) in vec2 aCorner;',
    'uniform mat4 uView, uProj;',
    'uniform vec3 uCamRight, uCamUp;',
    'uniform float uTime;',
    'out vec2 vDisc; out float vSalt; out float vShade; out float vFog;',
    'void main(){',
    '  float phase = aA.x;',
    '  float stretch = clamp(aA.y, 0.0, 0.6);',
    '  float size = aA.w;',
    '  float salt = aSalt;',
    '  vec2 q = aCorner;',
    '  float sx = 1.0 + stretch * 1.6;',
    '  vec2 d = vec2(q.x * sx, q.y * inversesqrt(sx));',
    '  float rot = phase + salt * 6.2831;',
    '  float cr = cos(rot), sr = sin(rot);',
    '  d = mat2(cr, -sr, sr, cr) * d;',
    '  float sq = 0.28 + 0.72 * abs(cos(phase * 1.15 + salt * 7.0));',
    '  d.y *= sq;',
    '  float R = size * 2.45;',
    '  vec3 world = aPos + uCamRight * (d.x * R) + uCamUp * (d.y * R);',
    '  vec4 vp = uView * vec4(world, 1.0);',
    '  gl_Position = uProj * vp;',
    '  vDisc = q; vSalt = salt; vShade = clamp(aA.z, 0.0, 1.0);',
    '  vFog = smoothstep(30.0, 58.0, -vp.z);',
    '}'
  ].join('\n');

  var FS_PLT = [
    '#version 300 es',
    'precision highp float;',
    'in vec2 vDisc; in float vSalt; in float vShade; in float vFog;',
    'out vec4 outColor;',
    'uniform float uTime;',
    'void main(){',
    '  vec2 p = vDisc;',
    '  float r = length(p);',
    '  if (r > 1.0) discard;',
    '  float ang = atan(p.y, p.x);',
    '  float irr = 1.0 + 0.16 * sin(ang * 3.0 + vSalt * 23.0 + uTime * 0.9) + 0.08 * sin(ang * 5.0 - vSalt * 17.0);',
    '  float rr = r / irr;',
    '  float core = 1.0 - ss(0.50, 0.95, rr);',
    '  float halo = exp(-rr * rr * 3.2) * 0.55;',
    '  float a = clamp(core + halo * 0.7, 0.0, 1.0);',
    '  if (a < 0.01) discard;',
    '  float hl = pow(max(0.0, 1.0 - abs(p.y * 1.5 + p.x * 0.35 + 0.18)), 3.0) * core;',
    '  float twk = 0.72 + 0.28 * sin(uTime * 3.4 + vSalt * 41.0 + rr * 6.0);',
    '  vec3 goldEdge = vec3(0.72, 0.34, 0.055);',
    '  vec3 goldHot = vec3(1.95, 1.38, 0.56);',
    '  vec3 col = mix(goldEdge, goldHot, clamp(hl + (1.0 - rr) * 0.85, 0.0, 1.0)) * (0.72 + 0.6 * hl) * twk;',
    '  col *= 0.70 + 0.55 * vShade;',
    '  col = mix(col, vec3(0.10, 0.03, 0.05), vFog * 0.6);',
    '  outColor = vec4(col * a, 1.0);',
    '}'
  ].join('\n');

  // ------------------------------------------------------------------ player swarm orbs (HDR additive)
  var VS_SWARM = [
    '#version 300 es',
    'precision highp float;',
    'layout(location = 0) in vec3 aPos;',
    'layout(location = 1) in vec4 aA;', // phase, size, glow, mode
    'layout(location = 2) in float aSeed;',
    'layout(location = 4) in vec2 aCorner;',
    'uniform mat4 uView, uProj;',
    'uniform vec3 uCamRight, uCamUp;',
    'uniform float uTime;',
    'out vec2 vQ; out float vGlow; out float vMode; out float vPhase; out float vSeed;',
    'void main(){',
    '  float phase = aA.x, size = aA.y, glow = clamp(aA.z, 0.0, 1.5), mode = aA.w, seed = aSeed;',
    '  float act = clamp(glow * 0.90 + mode * 0.75 + 0.32, 0.0, 1.35);',
    '  float R = size * (3.3 + 1.1 * glow + 1.4 * mode);',
    '  R *= 1.0 + 0.07 * sin(uTime * 5.2 + phase * 6.283 + seed * 9.0);',
    '  vec3 world = aPos + (uCamRight * aCorner.x + uCamUp * aCorner.y) * R;',
    '  gl_Position = uProj * uView * vec4(world, 1.0);',
    '  vQ = aCorner; vGlow = act; vMode = mode; vPhase = phase; vSeed = seed;',
    '}'
  ].join('\n');

  var FS_SWARM = [
    '#version 300 es',
    'precision highp float;',
    'in vec2 vQ; in float vGlow; in float vMode; in float vPhase; in float vSeed;',
    'out vec4 outColor;',
    'uniform float uTime;',
    'void main(){',
    '  vec2 p = vQ;',
    '  float r = length(p);',
    '  if (r > 1.0) discard;',
    '  float act = vGlow;',
    '  float ang = atan(p.y, p.x);',
    '  float edgeFade = 1.0 - smoothstep(0.80, 1.0, r);',
    // solid golden orb body with a hot white-gold core
    '  float ball = smoothstep(0.205, 0.115, r);',
    '  float body = smoothstep(0.19, 0.13, r) * (0.30 + 0.16 * sin(vSeed * 40.0 + uTime * 3.0));',
    '  float core = exp(-r * r * 95.0) * (1.95 + 2.10 * act);',
    '  float inner = exp(-r * r * 26.0) * (0.48 + 0.64 * act);',
    '  float halo = exp(-r * 5.6) * (0.15 + 0.24 * act);',
    // rotating 4-point glint
    '  float star = pow(max(0.0, cos(ang * 2.0 + vPhase * 2.0 + uTime * 1.3)), 26.0) * exp(-r * 4.6) * (0.40 + 0.95 * act);',
    '  float ring = exp(-pow((r - 0.38 - 0.04 * sin(uTime * 4.0 + vPhase * 6.0)) / 0.028, 2.0)) * (0.10 + 0.46 * vMode);',
    // orbiting sparkles (visible when streaming)
    '  float ang2 = ang + uTime * (1.6 + vPhase * 0.8);',
    '  float spk = pow(max(0.0, cos(ang2 * 3.0 + vPhase * 9.0 + vSeed * 12.0)), 48.0) * exp(-pow((r - 0.48) / 0.045, 2.0)) * (0.28 + 0.85 * act);',
    '  vec3 warm = vec3(1.0, 0.68, 0.24);',
    '  vec3 hot = vec3(1.0, 0.92, 0.72);',
    '  vec3 col = hot * (core + star * 0.65 + ball * (0.50 + 0.62 * act)) + warm * (inner + halo * 1.35 + ring * 0.9 + spk + body);',
    '  col *= edgeFade;',
    '  outColor = vec4(col, 1.0);',
    '}'
  ].join('\n');

  // ------------------------------------------------------------------ breach impostors
  var VS_BREACH = [
    '#version 300 es',
    'precision highp float;',
    'layout(location = 0) in vec3 aPos;',
    'layout(location = 1) in vec4 aA;', // state, clot, age, size
    'layout(location = 2) in vec4 aB;', // leak, angle, s, wave
    'layout(location = 3) in float aSeed;',
    'layout(location = 4) in vec2 aCorner;',
    'uniform mat4 uView, uProj;',
    'uniform vec3 uCamRight, uCamUp;',
    'uniform float uTime;',
    'uniform int uFocus;',
    'out vec2 vP; out vec4 vA; out float vLeak; out float vSize; out float vFocus;',
    'void main(){',
    '  float state = aA.x;',
    '  if (state < 0.5) { vP = vec2(0.0); vA = vec4(0.0); vLeak = 0.0; vSize = 1.0; vFocus = 0.0; gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }',
    '  float size = clamp(aA.w, 0.35, 3.0);',
    '  float halfR = 3.25 * size;',
    // impostor sits slightly toward the camera off the wall surface
    '  vec3 world = aPos + uCamRight * (aCorner.x * halfR) + uCamUp * (aCorner.y * halfR);',
    '  gl_Position = uProj * uView * vec4(world, 1.0);',
    '  vP = aCorner * 3.25;',
    '  vA = vec4(state, clamp(aA.y, 0.0, 1.0), max(aA.z, 0.0), aSeed);',
    '  vLeak = max(aB.x, 0.0);',
    '  vSize = size;',
    '  vFocus = (gl_InstanceID == uFocus) ? 1.0 : 0.0;',
    '}'
  ].join('\n');

  var FS_BREACH = [
    '#version 300 es',
    'precision highp float;',
    'in vec2 vP; in vec4 vA; in float vLeak; in float vSize; in float vFocus;',
    'out vec4 outColor;',
    'uniform float uTime;',
    'uniform int uHoldI;',
    NOISE,
    'float pnoise(float a, float f, float seed){ return vnoise(vec2(cos(a), sin(a)) * f + seed * 17.0); }',
    'void main(){',
    '  float state = vA.x;',
    '  if (state < 0.5) discard;',
    '  float clot = vA.y, age = vA.z, seed = vA.w;',
    '  float t = uTime;',
    '  float bleeding = step(state, 1.5);',
    '  float sealed = 1.0 - bleeding;',
    // tear is wider along the vessel axis (p.x)
    '  vec2 p = vec2(vP.x / 1.22, vP.y);',
    '  float r = length(p);',
    '  if (r > 3.25) discard;',
    '  float quadFade = 1.0 - smoothstep(2.35, 3.15, length(vec2(vP.x * 0.86, vP.y)));',
    '  float ang = atan(p.y, p.x);',
    // ragged boundary R(ang), breathing while bleeding
    '  float R = 1.0',
    '    + 0.20 * pnoise(ang, 1.05, seed)',
    '    + 0.13 * pnoise(ang, 2.30, seed + 3.7)',
    '    + 0.06 * pnoise(ang, 4.90, seed + 9.1)',
    '    + 0.035 * sin(ang * 13.0 + seed * 61.0)',
    '    + bleeding * 0.050 * sin(t * 5.5 + seed * 30.0 + ang * 4.0);',,
    '  for (int i = 0; i < 4; i++){',
    '    float a0 = seed * 6.28 + float(i) * 1.63 + 0.6;',
    '    float da = atan(sin(ang - a0), cos(ang - a0));',
    '    R += 0.21 * exp(-pow(da / 0.085, 2.0)) * (0.55 + 0.45 * sin(t * 3.2 + float(i) * 2.0 + seed * 20.0));',
    '  }',
    '  float dAbs = r - R;', // <0 inside hole
    '  float rn = r / R;',
    '  float aa = fwidth(r) * 1.15 + 1e-4;',
    '  float pulse = 0.80 + 0.20 * sin(age * 6.5 - t * 1.5 + seed * 9.0);',
    '  vec3 hotGold = vec3(1.95, 1.05, 0.32);',
    '  vec3 hotCrim = vec3(2.10, 0.16, 0.16);',
    '  vec3 deepCrim = vec3(0.88, 0.03, 0.055);',
    '  vec3 cream = vec3(1.75, 1.32, 0.72);',
    '  float rimMixN = pnoise(ang, 3.1, seed + 5.0);',
    '  vec3 rimCol = mix(hotCrim, hotGold, clamp(rimMixN * 1.25 - 0.10 + 0.30 * clot, 0.0, 1.0));',
    '  rimCol = mix(rimCol, cream, 0.30 * clot);',
    '  vec3 col = vec3(0.0);',
    '  float alpha = 0.0;',
    '  vec2 ldir = normalize(vec2(-0.45, 0.62));',
    '  float side = clamp(dot(normalize(p + vec2(1e-4)), ldir), 0.0, 1.0);',
    // soft blood stain / halo spreading on the wall
    '  float halo = exp(-max(dAbs, 0.0) * (1.65 - 0.35 * clot));',
    '  col += vec3(0.85, 0.055, 0.10) * halo * 0.19 * (bleeding * 0.85 + 0.42) * (0.72 + 0.28 * pulse);',
    '  col += vec3(1.0, 0.55, 0.20) * exp(-max(dAbs, 0.0) * 2.1) * sealed * 0.22 * (0.75 + 0.25 * sin(t * 2.2 + seed * 15.0));',
    // torn pale tissue lip (wet ragged flap around the tear, striated with fibres)
    '  float lipW = 0.30 + 0.11 * pnoise(ang, 4.0, seed + 11.0);',
    '  float lip = ss(0.01, 0.07, dAbs) * (1.0 - ss(lipW * 0.50, lipW, dAbs));',
    '  float lipFib = 0.50 + 0.50 * pnoise(ang, 26.0, seed + 13.0);',
    '  vec3 lipCol = vec3(0.62, 0.115, 0.135) * (0.34 + 0.86 * side) * (0.50 + 0.60 * lipFib);',
    '  col += lipCol * lip * (1.10 - 0.55 * clot) * (bleeding * (0.75 + 0.25 * pulse) + sealed * 0.42);',
    '  alpha = max(alpha, lip * 0.72);',
    // dark hole body
    '  float inside = 1.0 - smoothstep(-aa, aa, dAbs);',
    '  vec3 holeCol = vec3(0.009, 0.002, 0.004);',
    '  col = mix(col, holeCol, inside * 0.965);',
    '  alpha = max(alpha, inside);',
    // torn inner bevel: the thickness of the wall catching light on the upper-left inside edge
    '  float bev = ss(-0.20, -0.045, dAbs) * inside;',
    '  vec3 bevCol = mix(vec3(0.060, 0.008, 0.015), vec3(0.50, 0.055, 0.060), side * side) * (0.72 + 0.36 * pnoise(ang, 18.0, seed + 5.0));',
    '  col = mix(col, bevCol + deepCrim * 0.22 * (0.4 + 0.6 * side), bev * 0.92);',
    // inner glow spilling from rim into the hole
    '  float innerGlow = exp(-max(-dAbs, 0.0) * 4.5) * (1.0 - smoothstep(-0.10, 0.015, dAbs));',
    '  col += deepCrim * innerGlow * 0.34 * (0.55 + 0.45 * pulse) * bleeding;',
    // hot fibrous ragged rim, cream-hot lip line and broad outer glow
    '  float rimFib = 0.48 + 0.52 * pnoise(ang, 30.0, seed + 2.0);',
    '  float rim = exp(-pow(dAbs / 0.060, 2.0)) * (0.42 + 0.58 * rimFib);',
    '  float creamLine = exp(-pow((dAbs + 0.012) / 0.030, 2.0)) * rimFib;',
    '  float rimGlow = exp(-max(dAbs, 0.0) * 2.8) * (1.0 - inside);',
    '  col += rimCol * (rim * 1.55 + rimGlow * 0.36) * (bleeding * pulse + sealed * 0.92);',
    '  col += cream * creamLine * 0.80 * (bleeding * pulse + sealed * 0.55);',
    '  alpha = max(alpha, clamp(rim * 1.15 + inside, 0.0, 1.0));',
    // ---- clot: fibrin mesh filling inward from the rim as clot -> 1
    '  if (clot > 0.002) {',
    '    float cover = 1.0 - clot;',
    '    float insideMask = 1.0 - smoothstep(-aa, aa, dAbs);',
    '    float bulge = sealed * 0.05 * (1.0 - smoothstep(-0.02, 0.10, dAbs));',
    '    float inClot = smoothstep(cover - 0.06, cover + 0.025, rn) * insideMask;',
    '    inClot = max(inClot, bulge);',
    '    if (inClot > 0.003) {',
    '      vec2 gp = p / max(R, 0.4) * 3.4 + vec2(seed * 13.0, seed * 7.0);',
    '      gp += 0.07 * vec2(sin(t * 1.3 + seed * 10.0), cos(t * 1.1 + seed * 7.0));',
    '      vec2 gi = floor(gp), gf = fract(gp);',
    '      float f1 = 9.0, f2 = 9.0;',
    '      for (int j = -1; j <= 1; j++){',
    '        for (int i = -1; i <= 1; i++){',
    '          vec2 o = vec2(float(i), float(j));',
    '          vec2 h = hash22(gi + o);',
    '          vec2 c = o + 0.15 + 0.70 * h - gf;',
    '          float dd = dot(c, c);',
    '          if (dd < f1) { f2 = f1; f1 = dd; } else if (dd < f2) { f2 = dd; }',
    '        }',
    '      }',
    '      f1 = sqrt(f1); f2 = sqrt(f2);',
    '      float strand = ss(0.20, 0.035, f2 - f1);',
    '      float cellBody = ss(0.62, 0.05, f1);',
    '      vec3 body = mix(vec3(0.20, 0.022, 0.042), deepCrim * 0.72, cellBody);',
    '      vec3 meshCol = cream * strand * 1.45 + hotGold * pow(cellBody, 3.0) * 0.40;',
    // dome emboss: light from upper-left
    '      vec2 dq = p - vec2(-0.28 * sealed, 0.30 * sealed);',
    '      float radDome = 1.0 - clamp(length(dq) / (1.05 * R), 0.0, 1.0);',
    '      float emboss = 0.70 + 0.60 * clamp(dot(normalize(p + vec2(1e-4)), normalize(vec2(-0.52, 0.64))), 0.0, 1.0) * sqrt(max(radDome, 0.0));',
    '      vec3 clotCol = (body * (0.62 + 0.70 * clot) + meshCol) * (0.86 + 0.34 * emboss);',
    // bright leading edge while filling
    '      float lead = exp(-pow((rn - cover) / 0.085, 2.0)) * bleeding * step(0.02, clot);',
    '      clotCol += hotGold * lead * (1.5 + 0.5 * sin(t * 9.0 + seed * 5.0));',
    // sealed embossed glow
    '      vec3 sealGlow = (body * 0.9 + cream * strand * 1.9 + vec3(1.1, 0.55, 0.22) * 0.30) * (0.55 + 0.25 * sin(t * 2.2 + seed * 15.0));',
    '      clotCol = mix(clotCol, clotCol * 1.12 + sealGlow * 0.55, sealed);',
    // subtle dark edge crevice where clot meets the hole wall
    '      float crev = exp(-pow((rn - max(cover, 0.0)) / 0.05, 2.0)) * (1.0 - sealed);',
    '      clotCol *= 1.0 - 0.45 * crev;',
    '      col = mix(col, clotCol, inClot);',
    '      alpha = max(alpha, inClot);',
    '    }',
    '  }',
    // ---- leak tendrils / mist (bleeding only)
    '  if (bleeding > 0.5) {',
    '    float leakAmt = clamp(vLeak * 1.15, 0.35, 1.55);',
    '    float fadeByClot = 1.0 - 0.68 * clot;',
    '    vec3 tcol = vec3(0.0);',
    '    float tAlpha = 0.0;',
    '    for (int k = 0; k < 4; k++){',
    '      float fk = float(k);',
    '      float a0 = -1.92 + fk * 0.44 + 0.22 * sin(seed * 17.0 + fk * 1.7);',
    '      vec2 sp = vec2(cos(a0), sin(a0)) * 0.80;',
    '      float flowLen = 1.15 + 0.50 * hash11(seed * 31.0 + fk * 3.1);',
    '      float tt = (sp.y - p.y) / flowLen;',
    '      if (tt > -0.05 && tt < 1.22) {',
    '        float wob = sin(tt * 4.6 - t * (2.3 + fk * 0.45) + seed * 12.0 + fk * 2.1) * 0.18 * tt;',
    '        float drift = 0.14 * tt * tt * sin(seed * 20.0 + fk * 1.3);',
    '        float xc = sp.x * (1.0 + 0.22 * tt) + wob + drift + 0.09 * sin(tt * 9.0 - t * 3.1 + fk);',
    '        float w = (0.120 * (1.0 - tt * 0.72) + 0.018) * (0.8 + 0.3 * sin(seed * 7.0 + fk * 2.0));',
    '        float dens = exp(-pow((p.x - xc) / w, 2.0));',
    '        dens *= smoothstep(-0.04, 0.09, tt) * (1.0 - smoothstep(0.74, 1.08, tt));',
    '        // thin bright core streak inside each tendril',
    '        float coreS = exp(-pow((p.x - xc) / (w * 0.32), 2.0));',
    '        float ph = fract(t * (0.78 + 0.22 * hash11(seed + fk * 3.3)) + hash11(seed * 5.0 + fk * 1.7));',
    '        float bead = exp(-pow((tt - ph) / 0.070, 2.0)) * 1.9 + 1.0;',
    '        float flick = 0.74 + 0.26 * sin(t * 11.0 + fk * 2.0 + seed * 9.0);',
    '        vec3 dc = mix(hotCrim, deepCrim, 0.38);',
    '        tcol += (dc * dens * bead * flick + vec3(1.35, 0.16, 0.14) * coreS * 0.55 * flick) * 1.55;',
    '        tAlpha = max(tAlpha, clamp(dens * 0.95 + coreS * 0.5, 0.0, 1.0));',
    '      }',
    '    }',
    '    // soft leaking mist right under the hole',
    '    float mist = exp(-length((p - vec2(0.0, -1.05)) / vec2(0.55, 0.8)) * 2.6);',
    '    tcol += vec3(1.15, 0.07, 0.12) * mist * 0.40;',
    '    float k = leakAmt * fadeByClot * (0.55 + 0.45 * pulse);',
    '    col = col * (1.0 - 0.35 * tAlpha * fadeByClot) + tcol * k;',
    '    alpha = max(alpha, clamp(tAlpha * fadeByClot * 0.85, 0.0, 0.9));',
    '  }',
    // focus hint (very subtle; the host draws the reticle ring)
    '  if (vFocus > 0.5) {',
    '    col *= 1.0 + 0.07 * float(uHoldI) + 0.05 * sin(t * 6.0);',
    '  }',
    '  col *= quadFade;',
    '  alpha *= quadFade;',
    '  outColor = vec4(max(col, 0.0), clamp(alpha, 0.0, 1.0));',
    '}'
  ].join('\n');

  // ------------------------------------------------------------------ plasma dust / flow streaks
  var VS_DUST = [
    '#version 300 es',
    'precision highp float;',
    'layout(location = 0) in vec4 aSeed;',
    'layout(location = 4) in vec2 aCorner;',
    'uniform mat4 uView, uProj;',
    'uniform vec3 uCamRight, uCamUp;',
    'uniform float uTime, uFlow;',
    'out vec2 vQ; out float vB; out float vFog;',
    'float cy(float x){ return 1.10 * sin(0.21 * x) + 0.45 * sin(0.43 * x + 0.6); }',
    'float czf(float x){ return 0.70 * sin(0.17 * x + 0.9); }',
    'float rad(float x){ float d = (x - 2.5) / 4.2; return 4.15 - 0.85 * exp(-d * d) + 0.25 * sin(0.33 * x + 0.5); }',
    'void main(){',
    '  float speed = (15.0 + 10.0 * aSeed.y) * uFlow;',
    '  float s = mod(aSeed.x * 51.0 + uTime * speed, 51.0) - 25.5;',
    '  float ang = aSeed.z * 6.2831;',
    '  float rf = (aSeed.w * 2.0 - 1.0) * 0.86;',
    '  float r = rad(s) * rf;',
    '  vec3 c = vec3(s, cy(s) + r * cos(ang), czf(s) + r * sin(ang));',
    '  float len = (0.45 + 0.9 * fract(aSeed.y * 7.3)) * (1.0 + 0.5 * uFlow);',
    '  float wid = 0.022 + 0.030 * fract(aSeed.z * 3.7);',
    '  vec3 world = c + uCamRight * (aCorner.x * len) + uCamUp * (aCorner.y * wid);',
    '  vec4 vp = uView * vec4(world, 1.0);',
    '  gl_Position = uProj * vp;',
    '  vQ = aCorner;',
    '  vB = 0.45 + 0.55 * fract(aSeed.w * 5.1);',
    '  vFog = smoothstep(28.0, 56.0, -vp.z);',
    '}'
  ].join('\n');

  var FS_DUST = [
    '#version 300 es',
    'precision highp float;',
    'in vec2 vQ; in float vB; in float vFog;',
    'out vec4 outColor;',
    'float ss(float a, float b, float x){ float t = clamp((x - a) / (b - a), 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }',
    'void main(){',
    '  float x = vQ.x, y = vQ.y;',
    '  float a = exp(-x * x * 3.0) * exp(-y * y * 3.0);',
    '  a *= 1.0 - ss(0.72, 1.0, abs(x));',
    '  vec3 col = mix(vec3(1.0, 0.32, 0.40), vec3(1.0, 0.68, 0.52), x * 0.5 + 0.5) * a * vB * 0.19;',
    '  col *= 1.0 - vFog * 0.85;',
    '  outColor = vec4(col, 1.0);',
    '}'
  ].join('\n');

  // ------------------------------------------------------------------ post: bright / blur / composite
  var FS_BRIGHT = [
    '#version 300 es',
    'precision highp float;',
    'in vec2 vUv; out vec4 outColor;',
    'uniform sampler2D uTex;',
    'uniform vec2 uTexel;',
    'uniform float uThr, uKnee;',
    'void main(){',
    '  vec3 c = texture(uTex, vUv + uTexel * vec2(-1.0, -1.0)).rgb;',
    '  c += texture(uTex, vUv + uTexel * vec2(1.0, -1.0)).rgb;',
    '  c += texture(uTex, vUv + uTexel * vec2(-1.0, 1.0)).rgb;',
    '  c += texture(uTex, vUv + uTexel * vec2(1.0, 1.0)).rgb;',
    '  c *= 0.25;',
    '  c = min(max(c, 0.0), vec3(16.0));',
    '  float m = max(c.r, max(c.g, c.b));',
    '  float soft = clamp(m - uThr + uKnee, 0.0, 2.0 * uKnee);',
    '  soft = soft * soft / (4.0 * uKnee + 1e-4);',
    '  float w = max(soft, m - uThr) / max(m, 1e-4);',
    '  outColor = vec4(c * max(w, 0.0), 1.0);',
    '}'
  ].join('\n');

  var FS_BLUR = [
    '#version 300 es',
    'precision highp float;',
    'in vec2 vUv; out vec4 outColor;',
    'uniform sampler2D uTex;',
    'uniform vec2 uStep;',
    'void main(){',
    '  vec3 c = texture(uTex, vUv).rgb * 0.227027;',
    '  c += texture(uTex, vUv + uStep * 1.384615).rgb * 0.316216;',
    '  c += texture(uTex, vUv - uStep * 1.384615).rgb * 0.316216;',
    '  c += texture(uTex, vUv + uStep * 3.230769).rgb * 0.070270;',
    '  c += texture(uTex, vUv - uStep * 3.230769).rgb * 0.070270;',
    '  outColor = vec4(c, 1.0);',
    '}'
  ].join('\n');

  var FS_COMPOSITE = [
    '#version 300 es',
    'precision highp float;',
    'in vec2 vUv; out vec4 outColor;',
    'uniform sampler2D uScene, uBloomQ, uBloomE;',
    'uniform float uTime, uAspect, uBlood, uPhase, uShake, uFocusGlow, uBloomMul;',
    'float ss(float a, float b, float x){ float t = clamp((x - a) / (b - a), 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }',
    'float hash21(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }',
    'void main(){',
    '  vec2 uv = vUv;',
    '  vec2 cen = uv - 0.5;',
    '  float r2 = dot(cen, cen);',
    '  vec2 ca = cen * (0.0011 + 0.0030 * r2);',
    '  vec3 scene;',
    '  scene.r = texture(uScene, uv + ca).r;',
    '  scene.g = texture(uScene, uv).g;',
    '  scene.b = texture(uScene, uv - ca).b;',
    '  vec3 bq = texture(uBloomQ, uv).rgb;',
    '  vec3 be = texture(uBloomE, uv).rgb;',
    '  float win = (uPhase > 0.5 && uPhase < 1.5) ? 1.0 : 0.0;',
    '  float lose = (uPhase > 1.5) ? 1.0 : 0.0;',
    '  float dng = ss(0.45, 0.0, uBlood);',
    '  float beat = 0.5 + 0.5 * sin(uTime * 5.2);',
    '  float bloomStr = (0.55 + 0.28 * win + 0.10 * dng + 0.06 * min(uFocusGlow, 1.0));',
    '  vec3 col = max(scene, 0.0) * 0.96 + (bq * 0.26 + be * 0.20) * bloomStr * uBloomMul;',
    '  col *= 1.0 + 0.10 * win - 0.10 * lose;',
    // phase grades
    '  float luma = dot(col, vec3(0.299, 0.587, 0.114));',
    '  col = mix(col, col * vec3(1.10, 0.78, 0.76) + vec3(0.020, 0.0, 0.0), dng * 0.55);',
    '  col = mix(col, col * vec3(1.08, 1.02, 0.88) + vec3(0.030, 0.020, 0.0), win * 0.85);',
    '  col = mix(col, mix(vec3(luma), col, 0.32) * vec3(0.72, 0.55, 0.60), lose * 0.82);',
    // filmic tonemap (ACES fit)
    '  col = max(col, 0.0);',
    '  vec3 num = col * (col * 2.51 + 0.03);',
    '  vec3 den = col * (col * 2.43 + 0.59) + 0.14;',
    '  col = clamp(num / den, 0.0, 1.0);',
    '  float l2 = dot(col, vec3(0.2126, 0.7152, 0.0722));',
    '  col = mix(vec3(l2), col, 1.10);',
    // vignette (aspect-adaptive)
    '  vec2 vs = vec2(max(1.0, uAspect / 1.7778), max(1.0, 1.7778 / uAspect));',
    '  float vr = length(cen * vs) * 1.32;',
    '  float vig = 1.0 - ss(0.32, 1.05, vr);',
    '  col *= mix(0.34, 1.0, vig);',
    '  col += vec3(0.62, 0.012, 0.04) * (1.0 - vig) * dng * (0.42 + 0.40 * beat);',
    '  col += vec3(0.32, 0.21, 0.06) * (1.0 - vig) * win * 0.45;',
    '  col += vec3(0.30, 0.0, 0.03) * (1.0 - vig) * (0.25 + 0.15 * uFocusGlow);',
    // film grain + 8-bit dither
    '  float g = hash21(gl_FragCoord.xy + vec2(uTime * 61.3, uTime * 37.7)) - 0.5;',
    '  col += g * (0.042 + 0.020 * dng);',
    '  col += (hash21(gl_FragCoord.xy + 7.3) - 0.5) / 255.0;',
    '  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);',
    '}'
  ].join('\n');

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
      time: 0, lastMs: null,
      px: 0, py: 0,
      cam: {
        ex: 0, ey: 2.2, ez: 32.5,
        view: new Float32Array(16), proj: new Float32Array(16), viewProj: new Float32Array(16),
        right: [1, 0, 0], up: [0, 1, 0], pos: [0, 2.2, 32.5]
      },
      line: new Float32Array(LINE_N * 3),
      focus: 7, hold: 0, blood: 1, phase: 0, mode: 0, shake: 0,
      debug: !!opts.debug, glError: 0,
      bloom: opts.bloom != null ? num(+opts.bloom, 1) : 1.0,
      targets: null, disposed: false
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

    // make the signed smoothstep helper `ss` available in every fragment shader
    function withSS(src) {
      if (src.indexOf('float ss(') >= 0) return src;
      return src.replace('void main(', 'float ss(float a, float b, float x){ float t = clamp((x - a) / (b - a), 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }\nvoid main(');
    }

    var progs = {
      bg: new Prog('bg', VS_FULL, withSS(FS_BG)),
      halo: new Prog('halo', VS_TUBE, withSS(FS_HALO)),
      back: new Prog('back', VS_TUBE, withSS(FS_BACK)),
      glass: new Prog('glass', VS_TUBE, withSS(FS_GLASS)),
      rbc: new Prog('rbc', VS_RBC, withSS(FS_RBC)),
      plt: new Prog('plt', VS_PLT, withSS(FS_PLT)),
      swarm: new Prog('swarm', VS_SWARM, withSS(FS_SWARM)),
      breach: new Prog('breach', VS_BREACH, withSS(FS_BREACH)),
      dust: new Prog('dust', VS_DUST, withSS(FS_DUST)),
      bright: new Prog('bright', VS_FULL, withSS(FS_BRIGHT)),
      blur: new Prog('blur', VS_FULL, withSS(FS_BLUR)),
      composite: new Prog('composite', VS_FULL, withSS(FS_COMPOSITE))
    };

    // ---------------- geometry: tubes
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
    var tubeMesh = uploadTubeMesh(buildTube(-30.0, 30.0, 200, 64, 0.0));
    var haloMesh = uploadTubeMesh(buildTube(-30.0, 30.0, 110, 44, 0.85));

    // ---------------- fullscreen VAO + quad corner buffer
    var fsVAO = gl.createVertexArray();
    var cornerBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, cornerBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    // ---------------- instanced buffers / VAOs
    function makeInstancePass(strideFloats, attrs, maxCount) {
      var vbo = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, maxCount * strideFloats * 4, gl.DYNAMIC_DRAW);
      var vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, cornerBuf);
      gl.enableVertexAttribArray(4);
      gl.vertexAttribPointer(4, 2, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(4, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      for (var i = 0; i < attrs.length; i++) {
        var a = attrs[i];
        gl.enableVertexAttribArray(a.loc);
        gl.vertexAttribPointer(a.loc, a.size, gl.FLOAT, false, strideFloats * 4, a.off * 4);
        gl.vertexAttribDivisor(a.loc, 1);
      }
      gl.bindVertexArray(null);
      return { vbo: vbo, vao: vao, max: maxCount, stride: strideFloats, name: '' };
    }
    var passRbc = makeInstancePass(12, [{ loc: 0, size: 3, off: 0 }, { loc: 1, size: 4, off: 3 }, { loc: 2, size: 4, off: 7 }, { loc: 3, size: 1, off: 11 }], N_RBC);
    var passPlt = makeInstancePass(12, [{ loc: 0, size: 3, off: 0 }, { loc: 1, size: 4, off: 3 }, { loc: 2, size: 4, off: 7 }, { loc: 3, size: 1, off: 11 }], N_PLT);
    var passSwarm = makeInstancePass(8, [{ loc: 0, size: 3, off: 0 }, { loc: 1, size: 4, off: 3 }, { loc: 2, size: 1, off: 7 }], N_SWARM);
    var passBreach = makeInstancePass(12, [{ loc: 0, size: 3, off: 0 }, { loc: 1, size: 4, off: 3 }, { loc: 2, size: 4, off: 7 }, { loc: 3, size: 1, off: 11 }], N_BREACH);

    // procedural plasma dust seeds (static)
    var dustVbo = gl.createBuffer();
    var N_DUST = 110;
    (function () {
      var seeds = new Float32Array(N_DUST * 4);
      var s = 0x9e3779b9;
      function rnd() { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }
      for (var i = 0; i < N_DUST * 4; i++) seeds[i] = rnd();
      gl.bindBuffer(gl.ARRAY_BUFFER, dustVbo);
      gl.bufferData(gl.ARRAY_BUFFER, seeds, gl.STATIC_DRAW);
    })();
    var dustVao = gl.createVertexArray();
    gl.bindVertexArray(dustVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, cornerBuf);
    gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 2, gl.FLOAT, false, 0, 0); gl.vertexAttribDivisor(4, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, dustVbo);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 16, 0); gl.vertexAttribDivisor(0, 1);
    gl.bindVertexArray(null);

    // ---------------- framebuffer targets
    function deleteTargets(t) {
      if (!t) return;
      var fbs = [t.sceneFbo, t.msFbo, t.qFbo0, t.qFbo1, t.eFbo0, t.eFbo1];
      for (var i = 0; i < fbs.length; i++) if (fbs[i]) gl.deleteFramebuffer(fbs[i]);
      var texs = [t.sceneTex, t.qTex0, t.qTex1, t.eTex0, t.eTex1];
      for (var j = 0; j < texs.length; j++) if (texs[j]) gl.deleteTexture(texs[j]);
      if (t.depthRb) gl.deleteRenderbuffer(t.depthRb);
      if (t.msColorRb) gl.deleteRenderbuffer(t.msColorRb);
      if (t.msDepthRb) gl.deleteRenderbuffer(t.msDepthRb);
      t = null;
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
      var t = { w: w, h: h, hdr: hdr, samples: 0, qw: Math.max(1, w >> 2), qh: Math.max(1, h >> 2), ew: Math.max(1, w >> 3), eh: Math.max(1, h >> 3) };
      var ok = true;
      t.sceneTex = makeTex(w, h, fmt, type);
      t.sceneFbo = attachTexFbo(t.sceneTex);
      t.depthRb = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, t.depthRb);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, t.depthRb);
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
      // bloom targets
      t.qTex0 = makeTex(t.qw, t.qh, fmt, type); t.qFbo0 = attachTexFbo(t.qTex0);
      t.qTex1 = makeTex(t.qw, t.qh, fmt, type); t.qFbo1 = attachTexFbo(t.qTex1);
      t.eTex0 = makeTex(t.ew, t.eh, fmt, type); t.eFbo0 = attachTexFbo(t.eTex0);
      t.eTex1 = makeTex(t.ew, t.eh, fmt, type); t.eFbo1 = attachTexFbo(t.eTex1);
      var bloomFbos = [t.qFbo0, t.qFbo1, t.eFbo0, t.eFbo1];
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
        // fall back cleanly to RGBA8
        state.hdr = false;
        t = buildTargetsWith(w, h, false, state.wantSamples);
      }
      if (!t) t = buildTargetsWith(w, h, false, 0);
      if (!t) throw new Error('SwarmRenderer: unable to create render targets');
      state.targets = t;
      state.samples = t.samples;
      info.hdr = state.hdr;
      info.msaa = state.wantSamples;
      info.samples = t.samples;
      info.width = w; info.height = h;
    }

    // ---------------- capability detection
    var hasFloat = !!gl.getExtension('EXT_color_buffer_float');
    var hasHalf = !!gl.getExtension('EXT_color_buffer_half_float');
    state.hdr = opts.hdr !== false && (hasFloat || hasHalf);

    var info = {
      hdr: state.hdr, renderer: rendererStr, software: isSoftware,
      msaa: 0, samples: 0, width: 0, height: 0, dpr: 1, glError: 0, api: 'SwarmRenderer v1'
    };

    function resize() {
      if (state.disposed) return;
      var cw = canvas.clientWidth, ch = canvas.clientHeight;
      if (!cw || !ch) {
        // fall back to attributes or window size when not laid out yet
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
      info.dpr = dpr; info.width = w; info.height = h;
    }

    // ---------------- camera
    var UP = [0, 1, 0];
    function updateCamera(frame, time, dt) {
      var cam = state.cam;
      var par = (frame && frame.parallax) || {};
      var tx = clamp(num(par.x, 0), -1, 1), ty = clamp(num(par.y, 0), -1, 1);
      if (dt > 0) {
        var k = 1 - Math.exp(-dt * 5.0);
        state.px += (tx - state.px) * k;
        state.py += (ty - state.py) * k;
      } else if (state.lastMs === null) {
        // first frame: start from the pointer position to avoid a lag on frame one
        state.px = tx; state.py = ty;
      }
      var px = state.px, py = state.py;
      var shake = clamp(num(frame && frame.shake, 0), 0, 1);
      var aspect = state.aspect;
      var ds = clamp(1.5 / aspect, 0.74, 1.9);
      var t = time;
      // idle drift (sinusoidal, gentle)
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
      if (shake > 0.0001) {
        var s = shake;
        ex += (Math.sin(t * 47.0) * 0.55 + Math.sin(t * 71.3 + 1.3) * 0.35) * 0.42 * s * ds;
        ey += (Math.sin(t * 53.0 + 0.7) * 0.55 + Math.sin(t * 83.0 + 2.1) * 0.30) * 0.34 * s * ds;
        cx += (Math.sin(t * 61.0 + 2.0) * 0.50 + Math.sin(t * 39.0) * 0.30) * 0.34 * s * ds;
        cyy += (Math.sin(t * 67.0 + 1.0) * 0.60) * 0.30 * s * ds;
        roll = shake * 0.032 * Math.sin(t * 43.0);
        fov *= 1.0 + 0.012 * shake * Math.sin(t * 57.0);
      }
      var upx = Math.sin(roll), upy = Math.cos(roll), upz = 0;
      mat4LookAt(cam.view, ex, ey, ez, cx, cyy, cz, upx, upy, upz);
      mat4Perspective(cam.proj, fov, aspect, 0.45, 150.0);
      mat4Mul(cam.viewProj, cam.proj, cam.view);
      cam.right[0] = cam.view[0]; cam.right[1] = cam.view[4]; cam.right[2] = cam.view[8];
      cam.up[0] = cam.view[1]; cam.up[1] = cam.view[5]; cam.up[2] = cam.view[9];
      cam.pos[0] = ex; cam.pos[1] = ey; cam.pos[2] = ez;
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

    // scratch result for projectInternal (no per-call allocation)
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

    // ---------------- upload helper
    function upload(view, count, stride, pass) {
      var avail = Math.floor(view.length / stride);
      var n = Math.min(count, avail, pass.max);
      if (n <= 0) return 0;
      gl.bindBuffer(gl.ARRAY_BUFFER, pass.vbo);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, view, 0, n * stride);
      return n;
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
      // self-check size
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
      var flow = state.mode === 1 ? 1.12 : 1.0;

      updateCamera(frame, time, dt);
      var cam = state.cam;
      var aspect = state.aspect;
      var counts = frame.count || {};

      // ---------------- scene pass
      bindSceneTarget();
      gl.disable(gl.CULL_FACE);
      gl.disable(gl.BLEND);
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(true);
      gl.clear(gl.DEPTH_BUFFER_BIT); // depth must be cleared every frame (depthMask must be true)
      gl.depthMask(false);
      gl.colorMask(true, true, true, true);

      // 1) tissue backdrop
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
      var pr = progs.bg.use();
      gl.uniform1f(pr.loc('uTime'), time);
      gl.uniform1f(pr.loc('uAspect'), aspect);
      gl.uniform1f(pr.loc('uPx'), state.px);
      gl.uniform1f(pr.loc('uPy'), state.py);
      gl.uniform1i(pr.loc('uLineN'), LINE_N);
      gl.uniform3fv(pr.loc('uLine'), state.line);
      gl.bindVertexArray(fsVAO);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // common matrix uniforms helper
      function setMatrices(p) {
        gl.uniformMatrix4fv(p.loc('uView'), false, cam.view);
        gl.uniformMatrix4fv(p.loc('uProj'), false, cam.proj);
        gl.uniform3f(p.loc('uCamRight'), cam.right[0], cam.right[1], cam.right[2]);
        gl.uniform3f(p.loc('uCamUp'), cam.up[0], cam.up[1], cam.up[2]);
        gl.uniform3f(p.loc('uCam'), cam.pos[0], cam.pos[1], cam.pos[2]);
      }

      // 2) inflated halo shell (additive, no depth)
      if (!HIDE.halo) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      pr = progs.halo.use();
      setMatrices(pr);
      gl.bindVertexArray(haloMesh.vao);
      gl.drawElements(gl.TRIANGLES, haloMesh.count, gl.UNSIGNED_SHORT, 0);
      }

      // 3) back wall (inner far half, opaque, writes depth)
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LESS);
      gl.depthMask(true);
      if (!HIDE.back) {
      gl.disable(gl.BLEND);
      pr = progs.back.use();
      setMatrices(pr);
      gl.uniform1f(pr.loc('uTime'), time);
      gl.bindVertexArray(tubeMesh.vao);
      gl.drawElements(gl.TRIANGLES, tubeMesh.count, gl.UNSIGNED_SHORT, 0);
      }

      // 4) red cells (instanced billboards, premultiplied alpha, depth write on)
      if (frame.rbc && !HIDE.rbc) {
        var cRbc = Math.min(num(counts.rbc, N_RBC) | 0, N_RBC);
        var nRbc = upload(frame.rbc, cRbc, 12, passRbc);
        if (nRbc > 0) {
          gl.enable(gl.BLEND);
          gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
          gl.depthMask(true);
          pr = progs.rbc.use();
          setMatrices(pr);
          gl.uniform1f(pr.loc('uTime'), time);
          gl.bindVertexArray(passRbc.vao);
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, nRbc);
        }
      }

      // 5) ambient gold platelets (additive)
      if (frame.plt && !HIDE.plt) {
        var cP = Math.min(num(counts.plt, N_PLT) | 0, N_PLT);
        var nP = upload(frame.plt, cP, 12, passPlt);
        if (nP > 0) {
          gl.enable(gl.BLEND);
          gl.blendFunc(gl.ONE, gl.ONE);
          gl.depthMask(false);
          pr = progs.plt.use();
          setMatrices(pr);
          gl.uniform1f(pr.loc('uTime'), time);
          gl.bindVertexArray(passPlt.vao);
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, nP);
        }
      }

      // 6) plasma dust streaks (additive)
      if (!HIDE.dust) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.depthMask(false);
      pr = progs.dust.use();
      setMatrices(pr);
      gl.uniform1f(pr.loc('uTime'), time);
      gl.uniform1f(pr.loc('uFlow'), flow);
      gl.bindVertexArray(dustVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, N_DUST);
      }

      // 7) player swarm orbs (additive HDR)
      if (frame.swarm && !HIDE.swarm) {
        var cS = Math.min(num(counts.swarm, N_SWARM) | 0, N_SWARM);
        var nS = upload(frame.swarm, cS, 8, passSwarm);
        if (nS > 0) {
          gl.enable(gl.BLEND);
          gl.blendFunc(gl.ONE, gl.ONE);
          gl.depthMask(false);
          pr = progs.swarm.use();
          setMatrices(pr);
          gl.uniform1f(pr.loc('uTime'), time);
          gl.bindVertexArray(passSwarm.vao);
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, nS);
        }
      }

      // 8) breach impostors
      if (frame.breach && !HIDE.breach) {
        var cB = Math.min(num(counts.breach, N_BREACH) | 0, N_BREACH);
        var nB = upload(frame.breach, cB, 12, passBreach);
        if (nB > 0) {
          gl.enable(gl.BLEND);
          gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
          gl.depthMask(false);
          pr = progs.breach.use();
          setMatrices(pr);
          gl.uniform1f(pr.loc('uTime'), time);
          gl.uniform1i(pr.loc('uFocus'), state.focus);
          gl.uniform1i(pr.loc('uHoldI'), state.hold);
          gl.bindVertexArray(passBreach.vao);
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, nB);
        }
      }

      // 9) front glass (camera-facing half, translucent premultiplied)
      if (!HIDE.glass) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      pr = progs.glass.use();
      setMatrices(pr);
      gl.uniform1f(pr.loc('uTime'), time);
      gl.uniform1f(pr.loc('uFlow'), flow);
      gl.bindVertexArray(tubeMesh.vao);
      gl.drawElements(gl.TRIANGLES, tubeMesh.count, gl.UNSIGNED_SHORT, 0);
      }

      // ---------------- resolve MSAA
      if (t.msFbo) {
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, t.msFbo);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, t.sceneFbo);
        gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      }

      // ---------------- bloom
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      gl.depthMask(false);
      gl.bindVertexArray(fsVAO);
      // bright / quarter downsample
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.qFbo0);
      gl.viewport(0, 0, t.qw, t.qh);
      pr = progs.bright.use();
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, t.sceneTex);
      gl.uniform1i(pr.loc('uTex'), 0);
      gl.uniform2f(pr.loc('uTexel'), 1 / w, 1 / h);
      gl.uniform1f(pr.loc('uThr'), state.hdr ? 1.22 : 0.60);
      gl.uniform1f(pr.loc('uKnee'), 0.42);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // blur quarter (ping-pong two iterations H+V)
      pr = progs.blur.use();
      gl.uniform1i(pr.loc('uTex'), 0);
      function blurPass(srcTex, dstFbo, dw, dh, stepX, stepY) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, dstFbo);
        gl.viewport(0, 0, dw, dh);
        gl.bindTexture(gl.TEXTURE_2D, srcTex);
        gl.uniform2f(pr.loc('uStep'), stepX, stepY);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      blurPass(t.qTex0, t.qFbo1, t.qw, t.qh, 1.0 / t.qw, 0);
      blurPass(t.qTex1, t.qFbo0, t.qw, t.qh, 0, 1.0 / t.qh);
      blurPass(t.qTex0, t.qFbo1, t.qw, t.qh, 1.25 / t.qw, 0);
      blurPass(t.qTex1, t.qFbo0, t.qw, t.qh, 0, 1.25 / t.qh);

      // eighth downsample (passes everything) + blur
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
      blurPass(t.eTex0, t.eFbo1, t.ew, t.eh, 1.0 / t.ew, 0);
      blurPass(t.eTex1, t.eFbo0, t.ew, t.eh, 0, 1.0 / t.eh);
      blurPass(t.eTex0, t.eFbo1, t.ew, t.eh, 1.2 / t.ew, 0);
      blurPass(t.eTex1, t.eFbo0, t.ew, t.eh, 0, 1.2 / t.eh);

      // ---------------- composite to canvas
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, w, h);
      pr = progs.composite.use();
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t.sceneTex);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, t.qTex0);
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, t.eTex0);
      gl.uniform1i(pr.loc('uScene'), 0);
      gl.uniform1i(pr.loc('uBloomQ'), 1);
      gl.uniform1i(pr.loc('uBloomE'), 2);
      gl.uniform1f(pr.loc('uTime'), time);
      gl.uniform1f(pr.loc('uAspect'), aspect);
      gl.uniform1f(pr.loc('uBlood'), state.blood);
      gl.uniform1f(pr.loc('uPhase'), state.phase);
      gl.uniform1f(pr.loc('uShake'), state.shake);
      gl.uniform1f(pr.loc('uFocusGlow'), state.focus < 7 ? 1.0 : 0.0);
      gl.uniform1f(pr.loc('uBloomMul'), state.bloom);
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
        var bufs = [cornerBuf, passRbc.vbo, passPlt.vbo, passSwarm.vbo, passBreach.vbo, dustVbo];
        for (var i = 0; i < bufs.length; i++) gl.deleteBuffer(bufs[i]);
        var vaos = [fsVAO, tubeMesh.vao, haloMesh.vao, passRbc.vao, passPlt.vao, passSwarm.vao, passBreach.vao, dustVao];
        for (var j = 0; j < vaos.length; j++) gl.deleteVertexArray(vaos[j]);
        for (var k in progs) if (progs[k]) gl.deleteProgram(progs[k].p);
        gl.bindVertexArray(null);
        var ext = gl.getExtension('WEBGL_lose_context');
        if (ext) ext.loseContext();
      } catch (e) { /* ignore */ }
    }

    // initial resize + camera (so project() is valid even before the first render)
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

  window.SwarmRenderer = { create: create, version: '1.0' };
})();
