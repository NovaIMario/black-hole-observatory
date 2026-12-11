/*
  Physics notes
  -------------
  Units: Schwarzschild radius rs = 1, c = 1 (so M = 1/2).
  Light rays follow null geodesics. Their path shape r(φ) obeys u'' + u = (3/2) u², u = 1/r.
  We integrate the equivalent flat-space ODE  x'' = -(3/2) h² x / r⁵  (h = |x × x'|, conserved),
  which reproduces those orbits exactly, with RK4 at steps of ~0.18 rad of sweep.
  Escaping rays stop near the scene and receive the remaining weak-field bend analytically.
  The camera is a static observer: its local ray directions are mapped to coordinate directions
  by shrinking the radial component by sqrt(1 - 1/r).
  The disk is thin, with the standard thin-disk profile T ∝ r^(-3/4) (1 - sqrt(rin / r))^(1/4). Its gas orbits at v = sqrt(1 / (2 (r - 1)))
  (static frame). Observed spectrum = blackbody at T·g, g = Doppler × gravitational shift,
  whose color and brightness come from Planck's law integrated against CIE 1931 color matching functions.
  Physics.trace mirrors the GPU ray tracer (FS_RAY in shaders.js) step for step, so the photon-path
  inspector and the tests follow exactly the rays the shader draws.
*/
import { V, lerp } from './math.js';

// Integration presets shared by the shader and the inspector: radians of sweep per RK4 step, and the step cap per ray.
export const PRECISION = { fast: { k: 0.25, max: 180 }, balanced: { k: 0.18, max: 260 }, precise: { k: 0.11, max: 460 } };

// A ray stops once it is outside everything in the scene and moving away; Physics.tail adds the rest of its bend.
export function escapeRadius(rCam, rout, star) {
  return Math.max(rCam * 1.02 + 1, rout * 1.05 + 1, star && star[3] > 0 ? V.len(star) + star[3] + 1 : 0, 22);
}

export const Physics = {
  accel(x, k) {
    const r2 = x[0] * x[0] + x[1] * x[1] + x[2] * x[2];
    const f = -k / (r2 * r2 * Math.sqrt(r2));
    return [x[0] * f, x[1] * f, x[2] * f];
  },
  // Static observer at pos: local direction -> coordinate-picture direction.
  toCoord(pos, dLoc) {
    const r = V.len(pos), rh = V.mul(pos, 1 / r), dr = V.dot(dLoc, rh);
    const lapse = Math.sqrt(Math.max(1 - 1 / r, 1e-4));
    return V.norm(V.sub(dLoc, V.mul(rh, dr * (1 - lapse))));
  },
  // Remaining deflection beyond radius |x| for an outgoing ray (closed form for this force law).
  tail(x, d, bend) {
    const rn = V.len(x), xh = V.mul(x, 1 / rn), ct = V.dot(xh, d);
    const p = V.sub(xh, V.mul(d, ct)), st = Math.max(V.len(p), 1e-6);
    const del = bend * (1 - ct * (2 + st * st) / 2) / (rn * st);
    return V.norm(V.sub(V.mul(d, Math.cos(del)), V.mul(p, Math.sin(del) / st)));
  },
  // Trace one ray backward from the camera. Mirrors the GPU shader step for step.
  trace(pos, dLoc, o) {
    let x = pos.slice();
    const v0 = this.toCoord(pos, dLoc);
    let v = v0.slice();
    const c = V.cross(x, v), k = 1.5 * V.dot(c, c) * o.bend;
    const pts = o.record ? [x.slice()] : null, events = [];
    let rmin = V.len(x), fate = 'lost', steps = 0;
    for (let i = 0; i < o.maxSteps; i++) {
      steps++;
      const r = V.len(x), dt = o.stepK * r / V.len(v);
      const a1 = this.accel(x, k);
      const x2 = V.add(x, V.mul(v, dt / 2)), v2 = V.add(v, V.mul(a1, dt / 2)), a2 = this.accel(x2, k);
      const x3 = V.add(x, V.mul(v2, dt / 2)), v3 = V.add(v, V.mul(a2, dt / 2)), a3 = this.accel(x3, k);
      const x4 = V.add(x, V.mul(v3, dt)), v4 = V.add(v, V.mul(a3, dt)), a4 = this.accel(x4, k);
      const xn = V.add(x, V.mul(V.add(V.add(v, V.mul(v2, 2)), V.add(V.mul(v3, 2), v4)), dt / 6));
      const vn = V.add(v, V.mul(V.add(V.add(a1, V.mul(a2, 2)), V.add(V.mul(a3, 2), a4)), dt / 6));
      if (x[1] * xn[1] < 0) {
        const t = x[1] / (x[1] - xn[1]);
        const p = V.add(x, V.mul(V.sub(xn, x), t)), pr = Math.hypot(p[0], p[2]);
        if (pr > o.rin && pr < o.rout) events.push({ type: 'disk', p, r: pr, dir: V.norm(V.add(v, V.mul(V.sub(vn, v), t))), fromAbove: x[1] > 0, rmin: Math.min(rmin, pr) });
      }
      if (o.star) {
        const seg = V.sub(xn, x), oc = V.sub(x, o.star);
        const A = V.dot(seg, seg), B = V.dot(oc, seg), C = V.dot(oc, oc) - o.star[3] * o.star[3];
        const disc = B * B - A * C;
        if (disc > 0) {
          const t = (-B - Math.sqrt(disc)) / A;
          if (t >= 0 && t <= 1) {
            x = V.add(x, V.mul(seg, t)); if (pts) pts.push(x.slice());
            events.push({ type: 'star' }); fate = 'star'; break;
          }
        }
      }
      x = xn; v = vn;
      const rn = V.len(x);
      rmin = Math.min(rmin, rn);
      if (pts) pts.push(x.slice());
      if (rn < 1) { fate = 'horizon'; break; }
      if (!o.record && o.bend > 0.999 && rn < 1.5 && V.dot(x, v) < 0) { fate = 'horizon'; break; }
      if (rn > o.rEsc && V.dot(x, v) > 0) { fate = 'escaped'; break; }
    }
    let dir = V.norm(v);
    if (fate === 'escaped') dir = this.tail(x, dir, o.bend);
    return { fate, pts, events, rmin, dir, v0, steps };
  },
  // Frequency shift g of disk light at point p, seen by a static camera at radius rCam.
  shift(p, dirC, rCam, dopplerAmt, gravAmt) {
    const r = Math.hypot(p[0], p[2]);
    const beta = Math.min(Math.sqrt(0.5 / Math.max(r - 1, 1e-3)), 0.999);
    const vdir = [p[2] / r, 0, -p[0] / r], rh = [p[0] / r, 0, p[2] / r];
    const vr = V.dot(dirC, rh);
    const kLoc = V.norm(V.add(V.sub(dirC, V.mul(rh, vr)), V.mul(rh, vr / Math.sqrt(1 - 1 / r))));
    const cosT = -V.dot(vdir, kLoc);
    const dop = 1 / ((1 / Math.sqrt(1 - beta * beta)) * (1 - beta * cosT));
    const grav = Math.sqrt(Math.max(1 - 1 / r, 1e-4) / Math.max(1 - 1 / rCam, 1e-4));
    return { g: lerp(1, dop, dopplerAmt) * lerp(1, grav, gravAmt), beta, los: beta * cosT };
  },
};
