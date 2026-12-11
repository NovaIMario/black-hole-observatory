// Blackbody color: Planck's law integrated against the CIE 1931 color matching functions
// (Wyman, Sloan & Shirley 2013 fits), converted to linear sRGB. The GPU reads it from a lookup table.
import { clamp } from './math.js';

export const BB_N = 512, BB_TMIN = 800, BB_TMAX = 60000, BB_LOGR = Math.log(BB_TMAX / BB_TMIN);
function cmf(l) { // Wyman, Sloan & Shirley 2013 multi-lobe fit
  const g = (x, mu, s1, s2) => { const t = (x - mu) / (x < mu ? s1 : s2); return Math.exp(-0.5 * t * t); };
  return [
    1.056 * g(l, 599.8, 37.9, 31.0) + 0.362 * g(l, 442.0, 16.0, 26.7) - 0.065 * g(l, 501.1, 20.4, 26.2),
    0.821 * g(l, 568.8, 46.9, 40.5) + 0.286 * g(l, 530.9, 16.3, 31.1),
    1.217 * g(l, 437.0, 11.8, 36.0) + 0.681 * g(l, 459.0, 26.0, 13.8),
  ];
}
const CMF = []; for (let l = 380; l <= 780; l += 5) CMF.push([l, ...cmf(l)]);
export function bbXYZ(T) {
  let X = 0, Y = 0, Z = 0;
  for (const [l, x, y, z] of CMF) {
    const B = 1 / (Math.pow(l, 5) * (Math.exp(1.4388e7 / (l * T)) - 1));
    X += B * x; Y += B * y; Z += B * z;
  }
  return [X, Y, Z];
}
const xyz2rgb = (X, Y, Z) => [3.2406 * X - 1.5372 * Y - 0.4986 * Z, -0.9689 * X + 1.8758 * Y + 0.0415 * Z, 0.0557 * X - 0.2040 * Y + 1.0570 * Z];
const BB_REF = Math.log2(bbXYZ(6500)[1]);
export function bbChroma(T) { const [X, Y, Z] = bbXYZ(T); return xyz2rgb(X / Y, 1, Z / Y).map((c) => Math.max(c, 0)); }
export function bbLog2Y(T) { return Math.log2(bbXYZ(T)[1]) - BB_REF; }
export function bbCSS(T) {
  const c = bbChroma(T), m = Math.max(...c);
  const s = c.map((v) => { v = v / m; v = v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055; return Math.round(clamp(v, 0, 1) * 255); });
  return `rgb(${s[0]},${s[1]},${s[2]})`;
}
export function buildBBData() {
  const d = new Float32Array(BB_N * 4);
  for (let i = 0; i < BB_N; i++) {
    const T = BB_TMIN * Math.exp(BB_LOGR * i / (BB_N - 1));
    const c = bbChroma(T);
    d.set([c[0], c[1], c[2], bbLog2Y(T)], i * 4);
  }
  return d;
}
