/* ============================================================================
   LAST BEAT — GLSL ES 3.00 shaders
   ============================================================================ */
const VS_FULL = `#version 300 es
precision highp float;
out vec2 vUv;
void main(){
  vec2 p = vec2((gl_VertexID == 1) ? 3.0 : -1.0, (gl_VertexID == 2) ? 3.0 : -1.0);
  vUv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}`;

const FS_SCENE = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;

uniform vec2  uRes;
uniform float uTime;
uniform vec2  uCam;
uniform float uViewH;
uniform float uAspect;
uniform float uBeat;
uniform float uBeatPhase;
uniform float uAct;
uniform float uMode;
uniform vec4  uPlayer;
uniform vec4  uTrail[8];
uniform vec4  uOrbs[32];
uniform int   uOrbCount;
uniform vec4  uHazards[32];
uniform int   uHazCount;
uniform vec4  uGates[8];
uniform int   uGateCount;
uniform vec4  uRings[6];
uniform int   uRingCount;
uniform vec4  uHeart;
uniform vec4  uFinale;
uniform vec4  uVessel;
uniform vec2  uShake;
uniform float uHurt;
uniform float uFlash;
uniform float uDead;
uniform float uWin;

#define PI 3.14159265359

float hash21(vec2 p){
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float vnoise(vec2 p){
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float fbm(vec2 p){
  float v = 0.0, a = 0.5;
  mat2 m = mat2(1.6, 1.2, -1.2, 1.6);
  for (int i = 0; i < 3; i++){
    v += a * vnoise(p);
    p = m * p + 17.13;
    a *= 0.5;
  }
  return v;
}
float dot2(vec2 v){ return dot(v, v); }
float sdHeart(vec2 p){
  p.x = abs(p.x);
  if (p.y + p.x > 1.0) return sqrt(dot2(p - vec2(0.25, 0.75))) - sqrt(2.0) / 4.0;
  return sqrt(min(dot2(p - vec2(0.0, 1.0)), dot2(p - 0.5 * max(p.x + p.y, 0.0)))) * sign(p.x - p.y);
}
float aa(float d, float px){ return smoothstep(px * 1.5, -px * 1.5, d); }

float vesselY(float x){
  return 50.0 + 10.0 * sin(x * 0.0038 + 0.4) + 4.0 * sin(x * 0.0091 + 1.7);
}
float vesselH(float x){
  float h = uVessel.x * (1.0 + 0.08 * sin(x * 0.0045 + 0.6) + 0.04 * sin(x * 0.011 + 2.0));
  float n = max(0.0, sin(x * uVessel.z + uVessel.w));
  h -= uVessel.y * pow(n, 6.0);
  h *= 1.0 - 0.05 * uBeat;
  return max(h, 8.0);
}

vec3 bokeh(vec2 p, float scale, float seed, vec3 tint){
  vec3 acc = vec3(0.0);
  vec2 g = p / scale;
  vec2 id = floor(g);
  for (int y = -1; y <= 1; y++){
    for (int x = -1; x <= 1; x++){
      vec2 o = vec2(float(x), float(y));
      vec2 c = id + o;
      float h = hash21(c + seed);
      vec2 center = c + vec2(hash21(c + 1.7 + seed), hash21(c + 9.2 + seed));
      float r = 0.16 + 0.34 * hash21(c + 3.1 + seed);
      float d = length(g - center);
      float a = smoothstep(r, r * 0.2, d);
      float ring = smoothstep(r, r * 0.78, d) * smoothstep(r * 0.52, r * 0.78, d);
      acc += tint * (a * 0.32 + ring * 0.55) * (0.3 + 0.7 * h);
    }
  }
  return acc;
}

void main(){
  vec2 uv = gl_FragCoord.xy / uRes;
  vec2 p = vec2((uv.x - 0.5) * uAspect * uViewH, (uv.y - 0.5) * uViewH) + uCam + uShake;
  float px = uViewH / uRes.y;

  float vy = vesselY(p.x);
  float vh = vesselH(p.x);
  float dy = p.y - vy;
  float dIn = vh - abs(dy);

  /* ---------------- palette by act ---------------- */
  vec3 plasmaA = vec3(0.36, 0.035, 0.055);
  vec3 plasmaB = vec3(0.065, 0.006, 0.012);
  vec3 wallCol = vec3(1.00, 0.20, 0.22);
  vec3 glowCol = vec3(1.00, 0.30, 0.22);
  if (uAct > 0.5 && uAct < 1.5){
    plasmaA = vec3(0.28, 0.035, 0.14);
    plasmaB = vec3(0.05, 0.006, 0.03);
    wallCol = vec3(1.00, 0.22, 0.50);
    glowCol = vec3(0.85, 0.35, 1.00);
  } else if (uAct > 1.5){
    plasmaA = vec3(0.44, 0.055, 0.035);
    plasmaB = vec3(0.08, 0.008, 0.006);
    wallCol = vec3(1.00, 0.38, 0.16);
    glowCol = vec3(1.00, 0.60, 0.22);
  }

  /* ---------------- outside tissue ---------------- */
  vec3 outside = vec3(0.008, 0.001, 0.002);
  float tissue = fbm(p * 0.025 + vec2(uTime * 0.015, uTime * 0.01));
  outside += vec3(0.055, 0.007, 0.013) * tissue;
  outside += bokeh(p + vec2(uTime * 4.0, 0.0), 18.0, 2.0, vec3(0.42, 0.06, 0.09)) * 0.42;
  outside += glowCol * exp(-max(-dIn, 0.0) * 0.11) * 0.16;

  /* ---------------- inside plasma ---------------- */
  float edge = clamp(abs(dy) / max(vh, 0.001), 0.0, 1.0);
  vec3 inside = mix(plasmaA, plasmaB, smoothstep(0.10, 1.0, edge));
  vec2 flow = vec2(p.x * 0.030 - uTime * 0.55, p.y * 0.085 + sin(p.x * 0.018 + uTime * 0.4) * 0.6);
  float f1 = fbm(flow);
  float f2 = vnoise(flow * 2.1 + vec2(3.1, -1.7));
  inside += plasmaA * (f1 * 0.42 + f2 * 0.16) * (0.55 + 0.45 * uBeat);
  inside += vec3(1.0, 0.48, 0.30) * pow(f1, 3.0) * 0.10 * (0.6 + 0.6 * uBeat);
  inside *= 0.42 + 0.58 * smoothstep(1.0, 0.10, edge);
  inside += vec3(0.28, 0.06, 0.035) * exp(-edge * edge * 3.2) * (0.55 + 0.45 * uBeat);
  inside += bokeh(p + vec2(uTime * 14.0, sin(uTime * 0.3) * 2.0), 14.0, 4.0, vec3(0.75, 0.14, 0.18)) * 0.16 * smoothstep(0.0, 4.0, dIn);

  float insideMask = smoothstep(-px * 1.5, px * 1.5, dIn);
  vec3 col = mix(outside, inside, insideMask);

  /* ---------------- vessel wall ---------------- */
  float wallD = abs(dIn);
  float wallCore = exp(-wallD * 0.62);
  float wallLine = smoothstep(1.2, 0.0, wallD);
  float ridge = 0.5 + 0.5 * sin(p.x * 0.16 + sin(p.y * 0.12 + uTime * 0.6) * 2.2 + uTime * 1.2);
  float cells = vnoise(vec2(p.x * 0.11, dy * 0.16 + sin(p.x * 0.05) * 1.5));
  float wallTex = 0.45 + 0.40 * ridge + 0.30 * cells;
  float narrow = clamp(1.0 - vh / max(uVessel.x, 1.0), 0.0, 1.0);
  vec3 wc = mix(wallCol, vec3(1.0, 0.5, 0.18), narrow * 0.7);
  col += wc * wallCore * wallTex * (0.42 + 0.42 * uBeat);
  col += vec3(1.0, 0.48, 0.42) * wallLine * (0.30 + 0.28 * uBeat);
  col += wc * exp(-max(dIn, 0.0) * 0.18) * 0.12 * insideMask;
  col *= 1.0 - 0.45 * smoothstep(0.0, -3.0, dIn) * smoothstep(-8.0, -3.0, dIn);

  /* ---------------- player trail ---------------- */
  for (int i = 0; i < 8; i++){
    vec4 tr = uTrail[i];
    if (tr.z <= 0.001) continue;
    vec2 q = p - tr.xy;
    float d = length(q) - tr.w;
    col += vec3(1.0, 0.16, 0.22) * exp(-max(d, 0.0) * 0.7) * tr.z * 0.45;
    col = mix(col, vec3(1.0, 0.25, 0.30), aa(d, px) * tr.z * 0.55);
  }

  /* ---------------- pulse gates ---------------- */
  for (int i = 0; i < 8; i++){
    if (i >= uGateCount) break;
    vec4 g = uGates[i];
    vec2 q = p - g.xy;
    vec2 e = q / vec2(0.42, 1.0);
    float d = abs(length(e) - g.z) - 0.35;
    float a = g.w;
    vec3 gc = mix(vec3(0.35, 0.95, 1.0), vec3(1.0, 0.82, 0.35), 0.35 + 0.35 * sin(g.x * 0.01 + uTime * 2.0));
    col += gc * exp(-abs(d) * 0.9) * 0.40 * a;
    col = mix(col, gc * 1.15, smoothstep(0.55, 0.0, abs(d)) * a * 0.85);
    float inner = smoothstep(0.0, 0.9, 1.0 - abs(length(e) / max(g.z, 0.001) - 0.55));
    col += gc * inner * 0.06 * a;
  }

  /* ---------------- oxygen orbs ---------------- */
  for (int i = 0; i < 32; i++){
    if (i >= uOrbCount) break;
    vec4 o = uOrbs[i];
    vec2 q = p - o.xy;
    float r = length(q);
    float d = r - o.z;
    float pulse = 0.82 + 0.18 * sin(uTime * 5.0 + o.w);
    col += vec3(0.25, 0.9, 1.0) * exp(-max(d, 0.0) * 0.65) * 0.34 * pulse;
    float ringD = abs(r - o.z * 1.65) - 0.16;
    col += vec3(0.5, 1.0, 1.0) * smoothstep(0.35, 0.0, abs(ringD)) * 0.28 * pulse;
    float a = aa(d, px);
    vec3 oc = mix(vec3(0.05, 0.55, 0.8), vec3(0.85, 1.0, 1.0), smoothstep(o.z, 0.0, r));
    col = mix(col, oc, a);
    vec2 sp = q - vec2(-o.z * 0.32, o.z * 0.32);
    col += vec3(1.0) * exp(-dot(sp, sp) * 3.5) * 0.9 * a;
    float cross = exp(-abs(q.x) * 6.0) * exp(-abs(q.y) * 1.8) + exp(-abs(q.y) * 6.0) * exp(-abs(q.x) * 1.8);
    col += vec3(0.7, 1.0, 1.0) * cross * 0.18 * pulse;
  }

  /* ---------------- hazards ---------------- */
  for (int i = 0; i < 32; i++){
    if (i >= uHazCount) break;
    vec4 h = uHazards[i];
    vec2 q = p - h.xy;
    int type = int(h.w + 0.5);
    if (type == 0){
      float ang = atan(q.y, q.x);
      float wob = 1.0 + 0.10 * sin(ang * 3.0 + uTime * 2.2 + h.x * 0.1);
      float d = length(q) - h.z * wob;
      d = min(d, length(q - vec2(h.z * 0.58, h.z * 0.22)) - h.z * 0.55);
      d = min(d, length(q - vec2(-h.z * 0.52, -h.z * 0.30)) - h.z * 0.52);
      d = min(d, length(q - vec2(h.z * 0.05, -h.z * 0.55)) - h.z * 0.45);
      col += vec3(1.0, 0.10, 0.16) * exp(-max(d, 0.0) * 0.85) * 0.55;
      float a = aa(d, px);
      vec3 hc = mix(vec3(0.025, 0.002, 0.004), vec3(0.22, 0.015, 0.03), smoothstep(-h.z * 0.8, 0.0, d));
      hc += vec3(1.0, 0.28, 0.30) * smoothstep(-1.6, 0.0, d) * 0.75;
      col = mix(col, hc, a);
      vec2 sp = q - vec2(-h.z * 0.35, h.z * 0.35);
      col += vec3(1.0, 0.65, 0.6) * exp(-dot(sp, sp) * 2.2) * 0.55 * a;
      col *= 1.0 - 0.35 * smoothstep(h.z * 0.2, h.z * 0.8, length(q)) * a;
    } else if (type == 1){
      float a0 = uTime * 0.55 + h.x * 0.13;
      float c = cos(a0), s = sin(a0);
      vec2 rq = vec2(c * q.x - s * q.y, s * q.x + c * q.y);
      float d = (abs(rq.x) * 0.62 + abs(rq.y) * 0.95) - h.z * 0.82;
      col += vec3(1.0, 0.55, 0.2) * exp(-max(d, 0.0) * 0.9) * 0.38;
      float a = aa(d, px);
      vec3 cc = mix(vec3(0.55, 0.22, 0.08), vec3(1.0, 0.82, 0.45), smoothstep(-h.z * 0.5, 0.0, d));
      float facet = smoothstep(0.25, 0.0, abs(rq.x * 0.7 + rq.y * 0.3)) + smoothstep(0.25, 0.0, abs(rq.x * 0.7 - rq.y * 0.3));
      cc += vec3(1.0, 0.95, 0.75) * facet * 0.35;
      col = mix(col, cc, a);
      col += vec3(1.0, 0.9, 0.6) * smoothstep(0.8, 0.0, abs(d)) * 0.35;
    } else {
      float ang = atan(q.y, q.x);
      float wob = 1.0 + 0.055 * sin(ang * 4.0 + uTime * 1.7 + h.x * 0.2);
      float d = length(q) - h.z * wob;
      col += vec3(0.65, 0.75, 1.0) * exp(-max(d, 0.0) * 0.65) * 0.30;
      float a = aa(d, px);
      vec3 wc = vec3(0.72, 0.78, 0.95);
      col = mix(col, wc, a * 0.72);
      vec2 nq = q - vec2(sin(uTime * 0.7 + h.x * 0.1) * h.z * 0.18, cos(uTime * 0.55 + h.x * 0.1) * h.z * 0.18);
      float nd = length(nq) - h.z * 0.42;
      col = mix(col, vec3(0.32, 0.18, 0.58), aa(nd, px) * 0.85);
      col += vec3(0.55, 0.35, 0.9) * exp(-max(nd, 0.0) * 1.2) * 0.25;
      col += vec3(0.85, 0.92, 1.0) * smoothstep(1.4, 0.0, abs(d)) * 0.55;
      float gr = smoothstep(0.35, 0.0, abs(length(q - vec2(h.z * 0.35, -h.z * 0.25)) - 0.5)) + smoothstep(0.35, 0.0, abs(length(q - vec2(-h.z * 0.3, h.z * 0.35)) - 0.45));
      col += vec3(0.8, 0.85, 1.0) * gr * 0.18 * a;
    }
  }

  /* ---------------- shockwave rings ---------------- */
  for (int i = 0; i < 6; i++){
    if (i >= uRingCount) break;
    vec4 r = uRings[i];
    float d = abs(length(p - r.xy) - r.z) - 0.35;
    vec3 rc = mix(vec3(1.0, 0.85, 0.45), vec3(0.5, 0.95, 1.0), 0.35);
    col += rc * exp(-abs(d) * 1.1) * 0.6 * r.w;
    col = mix(col, rc * 1.25, smoothstep(0.5, 0.0, abs(d)) * r.w * 0.85);
  }

  /* ---------------- heart core / finale ---------------- */
  if (uHeart.w > 0.001){
    vec2 q = p - uHeart.xy;
    float size = uHeart.z;
    vec2 hq = q / size;
    hq.y += 0.5;
    float hd = sdHeart(hq) * size;
    float pulse = 0.85 + 0.15 * sin(uTime * 3.0) + 0.25 * uBeat;
    col += vec3(1.0, 0.12, 0.2) * exp(-max(hd, 0.0) * 0.35) * 0.55 * uHeart.w * pulse;
    float a = aa(hd, px);
    vec3 hc = mix(vec3(0.35, 0.02, 0.05), vec3(1.0, 0.22, 0.28), smoothstep(-size * 0.5, 0.0, hd));
    hc += vec3(1.0, 0.85, 0.65) * smoothstep(-size * 0.12, 0.0, hd) * 0.7;
    col = mix(col, hc, a);
    col += vec3(1.0, 0.55, 0.35) * exp(-dot(q, q) / (size * size * 0.18)) * 0.55 * uHeart.w * pulse;
    if (uFinale.x > 0.5){
      float targetR = size * 1.65;
      float ringR = mix(targetR * 2.35, targetR, uBeatPhase);
      float d1 = abs(length(q) - targetR) - 0.28;
      float d2 = abs(length(q) - ringR) - 0.22;
      col += vec3(1.0, 0.82, 0.4) * exp(-abs(d1) * 1.2) * 0.55;
      col += vec3(0.55, 0.95, 1.0) * exp(-abs(d2) * 1.0) * 0.85;
      col = mix(col, vec3(1.0, 0.95, 0.8), smoothstep(0.45, 0.0, abs(d2)) * 0.8);
      col += vec3(1.0, 0.9, 0.65) * uFinale.z * exp(-length(q) * 0.18) * 0.9;
    }
  }

  /* ---------------- player ---------------- */
  {
    vec2 q = p - uPlayer.xy;
    float r = length(q);
    float ang = atan(q.y, q.x);
    float wob = 1.0 + 0.055 * sin(ang * 3.0 + uTime * 5.0) + 0.03 * sin(ang * 5.0 - uTime * 3.0);
    float pr = uPlayer.z * wob * (1.0 + 0.25 * uPlayer.w);
    float d = r - pr;
    col *= 1.0 - 0.45 * exp(-max(d, 0.0) * 0.9) * smoothstep(pr * 2.6, pr * 1.1, r);
    col += vec3(1.0, 0.16, 0.22) * exp(-max(d, 0.0) * 0.5) * (0.65 + 0.35 * uPlayer.w);
    float ringD = abs(r - pr * 1.16) - 0.18;
    col += vec3(1.0, 0.55, 0.45) * smoothstep(0.45, 0.0, abs(ringD)) * 0.65;
    float a = aa(d, px);
    float rr = r / max(pr, 0.001);
    vec3 pc = mix(vec3(0.55, 0.035, 0.07), vec3(1.0, 0.22, 0.26), smoothstep(0.0, 0.68, rr));
    pc = mix(pc, vec3(1.0, 0.82, 0.68), smoothstep(0.68, 0.94, rr) * 0.9);
    pc += vec3(0.45, 0.98, 1.0) * exp(-rr * rr * 5.5) * 0.85;
    pc = mix(pc, vec3(1.0, 0.96, 0.82), uPlayer.w * 0.9);
    col = mix(col, pc, a);
    vec2 sp = q - vec2(-pr * 0.32, pr * 0.32);
    col += vec3(1.0, 0.95, 0.9) * exp(-dot(sp, sp) * 2.6) * 1.0 * a;
    col *= 1.0 - 0.18 * exp(-rr * rr * 4.0) * a;
    if (uPlayer.w > 0.01){
      float sd = abs(r - pr * 2.2) - 0.25;
      col += vec3(1.0, 0.9, 0.6) * exp(-abs(sd) * 1.4) * 0.8 * uPlayer.w;
    }
  }

  /* ---------------- global mode tint ---------------- */
  col = mix(col, col * vec3(0.55, 0.35, 0.38), uDead * 0.6);
  col += vec3(1.0, 0.85, 0.55) * uWin * 0.12;
  col += vec3(1.0, 0.95, 0.85) * uFlash * 0.25;

  outColor = vec4(col, 1.0);
}`;

const VS_PARTICLES = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aPos;
layout(location = 1) in float aSize;
layout(location = 2) in vec4 aColor;
uniform vec2  uCam;
uniform float uViewH;
uniform float uAspect;
uniform vec2  uRes;
uniform vec2  uShake;
out vec4 vColor;
void main(){
  vec2 p = aPos + uShake;
  vec2 ndc = vec2((p.x - uCam.x) / (uAspect * uViewH), (p.y - uCam.y) / uViewH) * 2.0;
  gl_Position = vec4(ndc, 0.0, 1.0);
  gl_PointSize = clamp(aSize * (uRes.y / uViewH), 1.0, 96.0);
  vColor = aColor;
}`;

const FS_PARTICLES = `#version 300 es
precision highp float;
in vec4 vColor;
out vec4 o;
void main(){
  vec2 c = gl_PointCoord - 0.5;
  float d = length(c);
  float a = smoothstep(0.5, 0.0, d);
  a = pow(a, 2.2);
  o = vec4(vColor.rgb * a * vColor.a, 1.0);
}`;

const FS_BRIGHT = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 o;
uniform sampler2D uTex;
void main(){
  vec3 c = texture(uTex, vUv).rgb;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float k = smoothstep(0.42, 0.95, l);
  o = vec4(c * k, 1.0);
}`;

const FS_BLUR = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 o;
uniform sampler2D uTex;
uniform vec2 uDir;
void main(){
  vec3 c = texture(uTex, vUv).rgb * 0.227027;
  c += texture(uTex, vUv + uDir * 1.384615).rgb * 0.316216;
  c += texture(uTex, vUv - uDir * 1.384615).rgb * 0.316216;
  c += texture(uTex, vUv + uDir * 3.230769).rgb * 0.070270;
  c += texture(uTex, vUv - uDir * 3.230769).rgb * 0.070270;
  o = vec4(c, 1.0);
}`;

const FS_COMPOSITE = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 o;
uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform vec2  uRes;
uniform float uTime;
uniform float uBeat;
uniform float uHurt;
uniform float uFlash;
uniform float uDead;
uniform float uWin;
uniform float uBloomStrength;
uniform float uVignette;

float hash21(vec2 p){
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
vec3 aces(vec3 x){
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}
void main(){
  vec2 dir = vUv - 0.5;
  float ca = 0.0012 + 0.0012 * uBeat + 0.004 * uHurt;
  vec3 col;
  col.r = texture(uScene, vUv + dir * ca).r;
  col.g = texture(uScene, vUv).g;
  col.b = texture(uScene, vUv - dir * ca).b;
  vec3 bloom = texture(uBloom, vUv).rgb;
  col += bloom * uBloomStrength;
  col *= 0.92 + 0.16 * uBeat;
  float vig = 1.0 - uVignette * pow(clamp(length(dir) * 1.25, 0.0, 1.0), 2.4);
  col *= vig;
  float edge = smoothstep(0.25, 0.75, length(dir));
  col = mix(col, vec3(0.9, 0.02, 0.08), edge * uHurt * 0.55);
  float lum = dot(col, vec3(0.299, 0.587, 0.114));
  col = mix(col, vec3(lum * 0.55, lum * 0.12, lum * 0.16), uDead * 0.8);
  col += vec3(1.0, 0.75, 0.35) * uWin * (0.25 + 0.35 * edge);
  col += vec3(1.0, 0.92, 0.8) * uFlash;
  float g = hash21(gl_FragCoord.xy + fract(uTime) * vec2(311.7, 183.3)) - 0.5;
  col += g * 0.035;
  col = aces(col * 1.15);
  col = pow(col, vec3(0.92));
  o = vec4(col, 1.0);
}`;
