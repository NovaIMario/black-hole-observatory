// GLSL ES 3.00 sources: the procedural sky, the geodesic ray tracer, and the bloom and tone-mapping passes.
import { BB_N, BB_TMIN, BB_LOGR } from './blackbody.js';

export const VS = `#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;
const HEAD = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp samplerCube;
precision highp sampler3D;
in vec2 vUv;
out vec4 outColor;
`;
const NOISE = `
uniform sampler3D uNoise;
float noise(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return textureLod(uNoise, (i + f + 0.5) / 64.0, 0.0).r;
}`;
const BBGLSL = `
uniform sampler2D uBB;
const float LUT_N = ${BB_N}.0, T_MIN = ${BB_TMIN}.0, LOG_RANGE = ${BB_LOGR.toFixed(8)};
vec4 bb(float T) {
  float u = clamp(log(max(T, T_MIN) / T_MIN) / LOG_RANGE, 0.0, 1.0);
  return textureLod(uBB, vec2((u * (LUT_N - 1.0) + 0.5) / LUT_N, 0.5), 0.0);
}`;

export const FS_SKY = HEAD + NOISE + BBGLSL + `
uniform int uFace;
uniform float uSize;
const vec3 GAL_N = normalize(vec3(0.38, 0.84, -0.39));
const vec3 GAL_T = vec3(-0.80, -0.06, -0.60);
const vec3 GAL_C = normalize(GAL_T - GAL_N * dot(GAL_T, GAL_N));

vec3 faceDir(int f, vec2 uv) {
  float sc = uv.x * 2.0 - 1.0, tc = uv.y * 2.0 - 1.0;
  vec3 d;
  if (f == 0) d = vec3(1.0, -tc, -sc);
  else if (f == 1) d = vec3(-1.0, -tc, sc);
  else if (f == 2) d = vec3(sc, 1.0, tc);
  else if (f == 3) d = vec3(sc, -1.0, -tc);
  else if (f == 4) d = vec3(sc, -tc, 1.0);
  else d = vec3(-sc, -tc, -1.0);
  return normalize(d);
}
uvec3 pcg3d(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}
vec3 hash3(vec3 c) { return vec3(pcg3d(uvec3(ivec3(c) + 2097152))) * (1.0 / 4294967296.0); }
float fbm(vec3 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 6; i++) { s += a * noise(p); p = p * 2.02 + vec3(7.3, 1.9, 4.6); a *= 0.5; }
  return s / 0.984375;
}
vec3 starLayer(vec3 d, float S, float prob, float bright, float sigTex, float galBoost, float galW) {
  vec3 p = d * S;
  vec3 c0 = floor(p);
  vec3 acc = vec3(0.0);
  float sig = sigTex * 2.0 / uSize;
  float k = 0.5 / (sig * sig);
  for (int z = -1; z <= 1; z++)
  for (int y = -1; y <= 1; y++)
  for (int x = -1; x <= 1; x++) {
    vec3 c = c0 + vec3(float(x), float(y), float(z));
    vec3 h = hash3(c);
    vec3 q = c + 0.5 + (h - 0.5) * 0.9;
    float ql = length(q);
    if (abs(ql - S) > 0.35) continue;
    vec3 sd = q / ql;
    vec3 h2 = hash3(c + vec3(7919.0, 104729.0, 130969.0));
    float lat = dot(sd, GAL_N);
    if (h2.x > prob * (1.0 + galBoost * exp(-lat * lat / (2.0 * galW * galW)))) continue;
    vec3 dd = d - sd;
    float m = exp2(-h2.y * 10.0);
    float T = 2600.0 + 12500.0 * pow(h2.z, 2.6);
    acc += bb(T).rgb * (bright * m * exp(-dot(dd, dd) * k));
  }
  return acc;
}
void main() {
  vec3 d = faceDir(uFace, gl_FragCoord.xy / uSize);
  float lat = dot(d, GAL_N);
  vec3 e2 = cross(GAL_N, GAL_C);
  float lon = atan(dot(d, e2), dot(d, GAL_C));
  float band = exp(-lat * lat / (2.0 * 0.12 * 0.12));
  float halo = exp(-lat * lat / (2.0 * 0.34 * 0.34));
  float bulge = exp(-(lat * lat / (2.0 * 0.15 * 0.15) + lon * lon / (2.0 * 0.36 * 0.36)));
  float lonFall = 0.5 + 0.5 * exp(-lon * lon / (2.0 * 1.3 * 1.3));
  float n1 = fbm(d * 2.6 + 1.3);
  float n2 = fbm(d * 7.5 + 4.1);
  float n3 = fbm(d * 22.0 + 9.2);
  float cloud = band * lonFall * (0.2 + 1.2 * n1 * n2) + 0.16 * halo * n1;
  float dustA = smoothstep(0.46, 0.68, fbm(d * 6.0 + 2.7)) * exp(-pow((lat + 0.01) / 0.055, 2.0));
  float dustB = smoothstep(0.52, 0.72, n3) * band * 0.6;
  float dim = clamp(1.0 - 0.88 * dustA - 0.45 * dustB, 0.0, 1.0);
  vec3 cool = vec3(0.70, 0.78, 1.00), warm = vec3(1.00, 0.80, 0.58);
  vec3 col = mix(cool, warm, clamp(bulge * 1.4 + 0.15 * n1, 0.0, 1.0)) * (cloud * 0.016 + bulge * 0.075) * dim;
  float neb = smoothstep(0.6, 0.85, fbm(d * 10.0 + 6.6)) * band * lonFall;
  col += vec3(1.0, 0.32, 0.42) * neb * 0.016 * dim;
  float neb2 = smoothstep(0.64, 0.9, fbm(d * 4.0 + 13.0)) * (1.0 - band);
  col += vec3(0.25, 0.55, 0.78) * neb2 * 0.004;
  col += vec3(0.0010, 0.0012, 0.0019) * (0.7 + 0.6 * n2);
  vec3 stars = starLayer(d, 46.0, 0.13, 2.2, 0.62, 0.5, 0.30)
             + starLayer(d, 128.0, 0.20, 0.42, 0.58, 1.4, 0.20) * mix(1.0, dim, 0.5)
             + starLayer(d, 330.0, 0.12, 0.13, 0.55, 3.0, 0.14) * dim;
  outColor = vec4(col + stars, 1.0);
}`;

export const FS_RAY = HEAD + NOISE + BBGLSL + `
uniform vec2 uRes;
uniform vec3 uCamPos;
uniform mat3 uBasis;
uniform float uTanHalf;
uniform float uTime;
uniform float uBend;
uniform float uDoppler;
uniform float uGrav;
uniform float uRin;
uniform float uRout;
uniform float uTemp;
uniform float uYref;
uniform float uDensity;
uniform float uDiskGain;
uniform float uStepK;
uniform int uMaxSteps;
uniform float uREsc;
uniform float uSkyGain;
uniform vec3 uSkyTint;
uniform vec4 uStar;
uniform float uStarTemp;
uniform float uStarGain;
uniform samplerCube uSky;

vec3 emit(float T) { vec4 b = bb(T); return b.rgb * exp2(b.a - uYref); }
float fbm4(vec3 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { s += a * noise(p); p = p * 2.07 + vec3(19.1, 7.3, 3.7); a *= 0.5; }
  return s * 1.0666667;
}
vec3 seedOff(float k) { return fract(vec3(0.1031, 0.1030, 0.0973) * (k * 97.0 + 13.0) + vec3(0.33, 0.61, 0.17)) * 64.0; }
vec3 accel(vec3 p, float k) { float r2 = dot(p, p); return -k * p / (r2 * r2 * sqrt(r2)); }

vec4 diskShade(vec3 p, vec3 dirC, float rCam) {
  float r = length(p.xz);
  float x = r / uRin;
  // thin-disk temperature profile (zero torque at the inner edge), normalized to 1 at its peak (r = 49/36 rin)
  float prof = pow(x, -0.75) * pow(max(1.0 - inversesqrt(x), 0.0), 0.25) / 0.48788;
  // orbital velocity of the gas (static frame) and the photon's local emission direction
  float beta = min(sqrt(0.5 / max(r - 1.0, 1e-3)), 0.999);
  vec3 rh = vec3(p.x, 0.0, p.z) / r;
  vec3 vdir = vec3(rh.z, 0.0, -rh.x);
  float vr = dot(dirC, rh);
  vec3 kLoc = normalize(dirC - rh * vr + rh * (vr * inversesqrt(1.0 - 1.0 / r)));
  float cosT = -dot(vdir, kLoc);
  float dop = sqrt(1.0 - beta * beta) / (1.0 - beta * cosT);
  float grav = sqrt(max(1.0 - 1.0 / r, 1e-4) / max(1.0 - 1.0 / rCam, 1e-4));
  float g = mix(1.0, dop, uDoppler) * mix(1.0, grav, uGrav);
  // turbulence carried around by differential (Keplerian) rotation; two crossfaded phases bound the shear
  float phi = atan(-p.z, p.x);
  float om = sqrt(0.5 / (r * r * r));
  const float P = 70.0;
  float ph = uTime / P;
  float f1 = fract(ph), f2 = fract(ph + 0.5);
  float wA = 1.0 - abs(2.0 * f1 - 1.0);
  float lr = log(r);
  float aA = phi - om * f1 * P, aB = phi - om * f2 * P;
  float nA = fbm4(vec3(cos(aA) * 2.6, sin(aA) * 2.6, lr * 16.0) + seedOff(floor(ph)));
  float nB = fbm4(vec3(cos(aB) * 2.6, sin(aB) * 2.6, lr * 16.0) + seedOff(floor(ph + 0.5) + 31.0));
  float n = 0.5 + (mix(nB, nA, wA) - 0.5) * inversesqrt(wA * wA + (1.0 - wA) * (1.0 - wA));
  float dens = smoothstep(0.2, 0.9, n);
  float edge = smoothstep(uRin, uRin * 1.06 + 0.12, r) * (1.0 - smoothstep(uRout * 0.55, uRout, r));
  float tau = uDensity * (0.15 + 2.4 * dens) * edge / max(abs(kLoc.y), 0.12);
  float alpha = 1.0 - exp(-tau);
  float T = uTemp * prof * mix(0.9, 1.1, dens) * g;
  return vec4(emit(T) * uDiskGain, alpha);
}

vec3 starShade(vec3 hp, vec3 segDir, float rCam) {
  vec3 n = normalize(hp - uStar.xyz);
  float mu = clamp(dot(n, -segDir), 0.0, 1.0);
  float limb = 1.0 - 0.6 * (1.0 - mu) - 0.15 * (1.0 - mu) * (1.0 - mu);
  float ang = uTime * 0.03;
  vec3 q = vec3(n.x * cos(ang) - n.z * sin(ang), n.y, n.x * sin(ang) + n.z * cos(ang));
  float gran = fbm4(q * 6.0 + 11.0);
  float rs = length(uStar.xyz);
  float grav = sqrt(max(1.0 - 1.0 / rs, 1e-4) / max(1.0 - 1.0 / rCam, 1e-4));
  float T = uStarTemp * mix(1.0, grav, uGrav) * (0.9 + 0.2 * gran);
  return emit(T) * uStarGain * limb;
}

void main() {
  vec2 ndc = (gl_FragCoord.xy - 0.5 * uRes) / (0.5 * uRes.y);
  vec3 dLoc = normalize(uBasis * vec3(ndc * uTanHalf, 1.0));
  vec3 x = uCamPos;
  float r0 = length(x);
  vec3 rh0 = x / r0;
  float lapse0 = sqrt(max(1.0 - 1.0 / r0, 1e-4));
  vec3 v = normalize(dLoc - rh0 * (dot(dLoc, rh0) * (1.0 - lapse0)));
  vec3 cr = cross(x, v);
  float k = 1.5 * dot(cr, cr) * uBend;
  vec3 col = vec3(0.0);
  float trans = 1.0;
  float escaped = 0.0;
  for (int i = 0; i < uMaxSteps; i++) {
    float r = length(x);
    float dt = uStepK * r / length(v);
    vec3 a1 = accel(x, k);
    vec3 v2 = v + a1 * (0.5 * dt);
    vec3 a2 = accel(x + v * (0.5 * dt), k);
    vec3 v3 = v + a2 * (0.5 * dt);
    vec3 a3 = accel(x + v2 * (0.5 * dt), k);
    vec3 v4 = v + a3 * dt;
    vec3 a4 = accel(x + v3 * dt, k);
    vec3 xn = x + (v + 2.0 * v2 + 2.0 * v3 + v4) * (dt / 6.0);
    vec3 vn = v + (a1 + 2.0 * a2 + 2.0 * a3 + a4) * (dt / 6.0);
    if (x.y * xn.y < 0.0) {
      float t = x.y / (x.y - xn.y);
      vec3 p = mix(x, xn, t);
      float pr = length(p.xz);
      if (pr > uRin && pr < uRout && uDensity > 0.0) {
        vec4 dsk = diskShade(p, normalize(mix(v, vn, t)), r0);
        col += trans * dsk.rgb * dsk.a;
        trans *= 1.0 - dsk.a;
      }
    }
    if (uStar.w > 0.0) {
      vec3 seg = xn - x, oc = x - uStar.xyz;
      float A = dot(seg, seg), B = dot(oc, seg), C = dot(oc, oc) - uStar.w * uStar.w;
      float disc = B * B - A * C;
      if (disc > 0.0) {
        float t = (-B - sqrt(disc)) / A;
        if (t >= 0.0 && t <= 1.0) {
          col += trans * starShade(x + seg * t, normalize(seg), r0);
          trans = 0.0;
        }
      }
    }
    x = xn; v = vn;
    float rn = length(x);
    if (trans < 0.004 || rn < 1.0) break;
    if (uBend > 0.999 && rn < 1.5 && dot(x, v) < 0.0) break;
    if (rn > uREsc && dot(x, v) > 0.0) { escaped = 1.0; break; }
  }
  vec3 d = normalize(v);
  if (escaped > 0.5) {
    float rn = length(x);
    vec3 xh = x / rn;
    float ct = dot(xh, d);
    vec3 pp = xh - d * ct;
    float st = max(length(pp), 1e-5);
    float del = uBend * (1.0 - ct * (2.0 + st * st) * 0.5) / (rn * st);
    d = normalize(d * cos(del) - pp * (sin(del) / st));
  }
  vec3 gx = dFdx(d), gy = dFdy(d);
  gx *= min(1.0, 0.05 / max(length(gx), 1e-7));
  gy *= min(1.0, 0.05 / max(length(gy), 1e-7));
  vec3 sky = textureGrad(uSky, d, gx, gy).rgb;
  col += trans * escaped * sky * uSkyGain * uSkyTint;
  outColor = vec4(col, 1.0);
}`;

export const FS_DOWN = HEAD + `
uniform sampler2D uSrc;
uniform vec2 uTexel;
uniform int uFirst;
vec3 s(vec2 o) { return texture(uSrc, vUv + uTexel * o).rgb; }
float w(vec3 c) { return 1.0 / (1.0 + dot(c, vec3(0.2126, 0.7152, 0.0722))); }
void main() {
  vec3 a = s(vec2(-2, 2)), b = s(vec2(0, 2)), c = s(vec2(2, 2));
  vec3 d = s(vec2(-2, 0)), e = s(vec2(0, 0)), f = s(vec2(2, 0));
  vec3 g = s(vec2(-2, -2)), h = s(vec2(0, -2)), i = s(vec2(2, -2));
  vec3 j = s(vec2(-1, 1)), k = s(vec2(1, 1)), l = s(vec2(-1, -1)), m = s(vec2(1, -1));
  vec3 res;
  if (uFirst == 1) {
    vec3 g0 = (a + b + d + e) * 0.25, g1 = (b + c + e + f) * 0.25, g2 = (d + e + g + h) * 0.25, g3 = (e + f + h + i) * 0.25, g4 = (j + k + l + m) * 0.25;
    float w0 = w(g0) * 0.125, w1 = w(g1) * 0.125, w2 = w(g2) * 0.125, w3 = w(g3) * 0.125, w4 = w(g4) * 0.5;
    res = (g0 * w0 + g1 * w1 + g2 * w2 + g3 * w3 + g4 * w4) / (w0 + w1 + w2 + w3 + w4);
  } else {
    res = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;
  }
  outColor = vec4(max(res, 0.0), 1.0);
}`;

export const FS_UP = HEAD + `
uniform sampler2D uSrc;
uniform vec2 uTexel;
vec3 s(vec2 o) { return texture(uSrc, vUv + uTexel * o).rgb; }
void main() {
  vec3 r = s(vec2(0, 0)) * 4.0
         + (s(vec2(0, 1)) + s(vec2(-1, 0)) + s(vec2(1, 0)) + s(vec2(0, -1))) * 2.0
         + (s(vec2(-1, 1)) + s(vec2(1, 1)) + s(vec2(-1, -1)) + s(vec2(1, -1)));
  outColor = vec4(r / 16.0, 1.0);
}`;

export const FS_COMP = HEAD + `
uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform float uExposure;
uniform float uBloomK;
uniform float uFade;
uniform float uTime;
vec3 aces(vec3 c) {
  const mat3 I = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);
  const mat3 O = mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);
  c = I * c;
  vec3 a = c * (c + 0.0245786) - 0.000090537;
  vec3 b = c * (0.983729 * c + 0.4329510) + 0.238081;
  return clamp(O * (a / b), 0.0, 1.0);
}
vec3 toSRGB(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
void main() {
  vec2 c = vUv - 0.5;
  float r2 = dot(c, c);
  vec2 off = c * r2 * 0.012;
  vec3 col = vec3(texture(uScene, vUv - off).r, texture(uScene, vUv).g, texture(uScene, vUv + off).b);
  col += texture(uBloom, vUv).rgb * uBloomK;
  col *= uExposure * (1.0 - 0.3 * smoothstep(0.08, 0.5, r2));
  col = toSRGB(aces(col)) * uFade;
  float n = hash12(gl_FragCoord.xy + fract(uTime * 7.31) * 113.0) + hash12(gl_FragCoord.yx * 1.37 + fract(uTime * 3.17) * 71.0) - 1.0;
  outColor = vec4(col + n * (1.5 / 255.0), 1.0);
}`;
