// The telemetry panel's real-world numbers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readings, sci, fmtLength, fmtTime, RS_KM_PER_MSUN } from '../js/telemetry.js';

const near = (a, b, rel = 1e-4) => Math.abs(a - b) <= rel * Math.abs(b);
const SGR = 4.3e6, CYG = 21.2, M87 = 6.5e9;

test('a hovering clock runs slow by 1/sqrt(1 - rs/r)', () => {
  assert.ok(near(readings(1.3, SGR).clock, 1 / Math.sqrt(1 - 1 / 1.3)));
  assert.ok(near(readings(24, SGR).clock, 1.02151, 1e-5));
});

test('the shadow grows as you descend and covers half the sky at the photon sphere', () => {
  assert.ok(Math.abs(readings(1.5, SGR).shadowDeg - 180) < 1e-6);
  assert.ok(Math.abs(readings(24, SGR).shadowDeg - 12.1666) < 1e-3);
  assert.ok(readings(1.3, SGR).shadowDeg > 180);
  // Far away it shrinks to the flat-space size 2·b_crit/r.
  assert.ok(near(readings(1e6, SGR).shadowDeg, 2 * (3 * Math.sqrt(3) / 2) / 1e6 * 180 / Math.PI, 1e-5));
});

test('far away, the thrust needed to hover is Newtonian gravity GM/R²', () => {
  // GM of the Sun; agreement is limited by the 5 significant figures of RS_KM_PER_MSUN.
  const GM = 1.32712e20, R = 1e6 * RS_KM_PER_MSUN * 1000;
  assert.ok(near(readings(1e6, 1).thrustG, GM / (R * R) / 9.80665, 1e-4));
});

test('Sagittarius A* at 24 rs: 640 g to hover, tides you would never notice', () => {
  const t = readings(24, SGR);
  assert.equal(sci(t.thrustG, 2), '640');
  assert.equal(t.tidal, 'unnoticeable');
  assert.equal(fmtLength(t.distKm), '2.04 AU');
});

test('tides spaghettify you near Cygnus X-1 but not near M87*', () => {
  assert.equal(readings(1.3, CYG).tidal, 'spaghettified');
  assert.equal(readings(1.3, M87).tidal, 'unnoticeable');
});

test('numbers are formatted for people', () => {
  assert.equal(sci(1234567), '1.2 × 10⁶');
  assert.equal(sci(0.5), '0.5');
  assert.equal(sci(2.0817, 3), '2.08');
  assert.equal(sci(Infinity), '∞');
  assert.equal(fmtTime(317.7), '5.3 min');
  assert.equal(fmtTime(2e-5), '20 µs');
  assert.equal(fmtLength(81.4), '81.4 km');
});
