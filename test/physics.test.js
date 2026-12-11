// The ray tracer's physics, checked against closed-form general relativity.
// Physics.trace runs the same integrator as the GPU shader, so these tests cover what you see on screen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { V } from '../js/math.js';
import { Physics, PRECISION, escapeRadius } from '../js/physics.js';

const B_CRIT = 3 * Math.sqrt(3) / 2;            // critical impact parameter of light, in rs
const deg = (a) => a * 180 / Math.PI;
const angle = (a, b) => Math.acos(Math.max(-1, Math.min(1, V.dot(a, b))));
const FINE = { bend: 1, stepK: 0.01, maxSteps: 200000, rin: 3, rout: 14 };
const preset = (p) => ({ bend: 1, stepK: p.k, maxSteps: p.max, rin: 3, rout: 14 });

// Viewing angle from the hole's center to the edge of its shadow, found by bisection on traced rays.
function shadowEdge(r, opts) {
  let lo = 0, hi = Math.PI / 2;
  for (let i = 0; i < 50; i++) {
    const a = (lo + hi) / 2;
    const res = Physics.trace([0, 0, r], [Math.sin(a), 0, -Math.cos(a)], { ...opts, rEsc: escapeRadius(r, 14, null) });
    if (res.fate === 'horizon') lo = a; else hi = a;
  }
  return deg((lo + hi) / 2);
}
const synge = (r) => deg(Math.asin(B_CRIT / r * Math.sqrt(1 - 1 / r)));

test("the traced shadow edge matches Synge's formula for a hovering observer", () => {
  for (const r of [3, 8, 24]) {
    const got = shadowEdge(r, FINE), want = synge(r);
    assert.ok(Math.abs(got - want) < 1e-3, `r = ${r}: traced ${got}°, exact ${want}°`);
  }
});

test('every GPU precision preset puts the shadow edge within 0.001° of exact', () => {
  for (const [name, p] of Object.entries(PRECISION)) {
    const got = shadowEdge(24, preset(p)), want = synge(24);
    assert.ok(Math.abs(got - want) < 1e-3, `${name}: traced ${got}°, exact ${want}°`);
  }
});

// Deflection of a ray coming in from far away with impact parameter b (in rs).
function deflection(b, r0) {
  const a = Math.asin(b / r0), pos = [0, 0, r0];
  const res = Physics.trace(pos, [Math.sin(a), 0, -Math.cos(a)], { ...FINE, rEsc: 2 * r0 });
  assert.equal(res.fate, 'escaped');
  return { bent: angle(res.v0, res.dir), b: V.len(V.cross(pos, res.v0)) };
}

test('far from the hole, bending matches the general-relativity series', () => {
  // α = 4m + (15π/4)m² + (128/3)m³ + (3465π/64)m⁴ with m = M/b; M = 1/2 in these units.
  // At b = 20 the tolerance is set by the series' own truncation error, not by the integrator.
  for (const [b0, tol] of [[20, 2e-4], [50, 1e-5], [200, 1e-6]]) {
    const { bent, b } = deflection(b0, 1e4);
    const m = 0.5 / b, gr = 4 * m + (15 * Math.PI / 4) * m ** 2 + (128 / 3) * m ** 3 + (3465 * Math.PI / 64) * m ** 4;
    assert.ok(Math.abs(bent - gr) / gr < tol, `b = ${b0}: traced ${deg(bent)}°, series ${deg(gr)}°`);
  }
});

test("starlight grazing the Sun bends by Einstein's 1.75 arcseconds", () => {
  const b = 695700 / 2.9532;                     // solar radius in units of the Sun's rs
  const { bent } = deflection(b, 1e9);
  const arcsec = deg(bent) * 3600, einstein = deg(2 / b) * 3600;   // 4GM/(c²R) = 2 rs/R
  assert.ok(Math.abs(arcsec - einstein) < 1e-4, `got ${arcsec}″, expected ${einstein}″`);
  assert.equal(arcsec.toFixed(2), '1.75');
});

// The default view: camera 24 rs out, 42° field of view, 16:10 frame.
function camera(az, el, dist) {
  const pos = [dist * Math.cos(el) * Math.sin(az), dist * Math.sin(el), dist * Math.cos(el) * Math.cos(az)];
  const F = V.norm(V.mul(pos, -1)), R = [Math.cos(az), 0, -Math.sin(az)], U = V.cross(R, F);
  return { pos, R, U, F };
}

test('the Balanced preset draws the default view within arcminutes of a fine reference', () => {
  const c = camera(0.5, 0.13, 24), t = Math.tan(21 * Math.PI / 180), p = PRECISION.balanced;
  const rEsc = escapeRadius(24, 14, null);
  const errs = []; let mismatches = 0, maxSteps = 0;
  for (let iy = 0; iy < 25; iy++) for (let ix = 0; ix < 41; ix++) {
    const nx = (ix / 40 - 0.5) * 2 * 1.6, ny = (0.5 - iy / 24) * 2;
    const d = V.norm(V.add(V.add(V.mul(c.R, nx * t), V.mul(c.U, ny * t)), c.F));
    const fast = Physics.trace(c.pos, d, { ...preset(p), rEsc });
    const ref = Physics.trace(c.pos, d, { ...FINE, rEsc: 3000 });
    maxSteps = Math.max(maxSteps, fast.steps);
    if (fast.fate !== ref.fate) { mismatches++; continue; }
    if (fast.fate === 'escaped') errs.push(deg(angle(fast.dir, ref.dir)) * 60);
  }
  const mean = errs.reduce((s, e) => s + e, 0) / errs.length;
  assert.ok(errs.length > 900, `only ${errs.length} rays escaped`);
  assert.ok(mismatches <= 3, `${mismatches} rays changed fate`);
  assert.ok(mean < 0.1, `mean error ${mean}′`);
  assert.ok(Math.max(...errs) < 3, `max error ${Math.max(...errs)}′`);
  assert.ok(maxSteps < p.max, `a ray hit the ${p.max}-step cap`);
});

test('escaping rays get the rest of their bend in closed form', () => {
  let sum = 0, worst = 0, n = 0;
  for (let i = 0; i < 200; i++) {
    const a = 0.12 + (i / 200) * 1.3, pos = [0, 0.3, 24], d = V.norm([Math.sin(a), 0.05, -Math.cos(a)]);
    const stopNear = Physics.trace(pos, d, { ...FINE, rEsc: 30 });
    const stopFar = Physics.trace(pos, d, { ...FINE, rEsc: 3000 });
    if (stopNear.fate !== 'escaped' || stopFar.fate !== 'escaped') continue;
    const e = deg(angle(stopNear.dir, stopFar.dir)) * 60;
    sum += e; worst = Math.max(worst, e); n++;
  }
  assert.ok(n > 150);
  assert.ok(sum / n < 0.25, `mean ${sum / n}′`);
  assert.ok(worst < 1, `max ${worst}′`);
});

test('a ray aimed at the center falls in; one aimed straight out leaves unbent', () => {
  const pos = [0, 0.001, 24], rEsc = escapeRadius(24, 14, null);
  const inward = Physics.trace(pos, [0, 0, -1], { ...FINE, rEsc });
  assert.equal(inward.fate, 'horizon');
  const outward = Physics.trace(pos, [0, 0, 1], { ...FINE, rEsc });
  assert.equal(outward.fate, 'escaped');
  assert.ok(angle(outward.dir, [0, 0, 1]) < 1e-6);
});

test('with bending off, a ray meets the disk exactly where a straight line would', () => {
  const pos = [0, 6, 20], d = V.norm([5, -6, -20]);
  const res = Physics.trace(pos, d, { ...FINE, bend: 0, rEsc: 40 });
  const hits = res.events.filter((e) => e.type === 'disk');
  assert.equal(hits.length, 1);
  const t = pos[1] / -res.v0[1], want = V.add(pos, V.mul(res.v0, t));
  assert.ok(V.len(V.sub(hits[0].p, want)) < 1e-9);
  assert.ok(hits[0].fromAbove);
});

test('light from the far side of the disk is bent over the top of the hole', () => {
  // From just above the disk plane, look 8–11.5° above the center: a straight line would never reach the disk,
  // but bent light comes from the far side of the disk, its inner parts lower and its outer parts higher.
  const pos = [0, 0.5, 24], rEsc = escapeRadius(24, 14, null);
  let prev = 0;
  for (const up of [8, 9, 10, 11, 11.5]) {
    const a = up * Math.PI / 180 - Math.atan2(0.5, 24), d = [0, Math.sin(a), -Math.cos(a)];
    assert.equal(Physics.trace(pos, d, { ...FINE, bend: 0, rEsc }).events.length, 0);
    const hits = Physics.trace(pos, d, { ...FINE, rEsc }).events.filter((e) => e.type === 'disk');
    assert.equal(hits.length, 1, `${up}°`);
    assert.ok(hits[0].p[2] < 0, `${up}°: the light should come from behind the hole`);
    assert.ok(hits[0].r > prev && hits[0].r > 3 && hits[0].r < 14, `${up}°: r = ${hits[0].r}`);
    prev = hits[0].r;
  }
});

test('disk light gets the exact relativistic Doppler and gravitational shifts', () => {
  const close = (a, b) => Math.abs(a - b) < 1e-12;
  // At the innermost stable orbit (3 rs) the gas moves at half the speed of light.
  const isco = [3, 0, 0];
  const toward = Physics.shift(isco, [0, 0, 1], 24, 1, 0);
  assert.ok(close(toward.beta, 0.5));
  assert.ok(close(toward.g, Math.sqrt(3)));                          // sqrt((1+β)/(1-β))
  assert.ok(close(Physics.shift(isco, [0, 0, -1], 24, 1, 0).g, 1 / Math.sqrt(3)));
  assert.ok(close(Physics.shift(isco, [0, 1, 0], 24, 1, 0).g, Math.sqrt(0.75)));   // transverse: time dilation only
  // Climbing from 6 rs to a camera at 24 rs.
  assert.ok(close(Physics.shift([6, 0, 0], [0, 1, 0], 24, 0, 1).g, Math.sqrt((1 - 1 / 6) / (1 - 1 / 24))));
  assert.equal(Physics.shift(isco, [0, 0, 1], 24, 0, 0).g, 1);
});
