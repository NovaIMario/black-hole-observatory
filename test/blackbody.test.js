// Blackbody colors: Planck's law × CIE 1931 color matching functions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BB_N, BB_TMIN, BB_LOGR, bbXYZ, bbChroma, bbLog2Y, buildBBData } from '../js/blackbody.js';

test('blackbody colors land on the Planckian locus', () => {
  // CIE 1931 (x, y) chromaticities of the Planckian locus.
  const locus = [[2000, 0.5267, 0.4133], [3000, 0.4369, 0.4041], [4000, 0.3805, 0.3768], [6500, 0.3135, 0.3236], [10000, 0.2807, 0.2884]];
  for (const [T, x, y] of locus) {
    const [X, Y, Z] = bbXYZ(T), s = X + Y + Z;
    assert.ok(Math.abs(X / s - x) < 0.003 && Math.abs(Y / s - y) < 0.003, `${T} K: (${X / s}, ${Y / s})`);
  }
});

test('6500 K comes out close to white in sRGB', () => {
  const c = bbChroma(6500);
  assert.ok(Math.max(...c) / Math.min(...c) < 1.08, c.join(', '));
});

test('hotter is bluer and brighter', () => {
  const [r, g, b] = bbChroma(2000);
  assert.ok(r > g && g > b, 'a 2000 K body glows orange-red');
  const hot = bbChroma(15000);
  assert.ok(hot[2] > hot[0], 'a 15000 K body glows blue-white');
  let prevRatio = Infinity, prevY = -Infinity;
  for (let T = 1000; T <= 40000; T *= 1.25) {
    const c = bbChroma(T), ratio = c[0] / Math.max(c[2], 1e-9), y = bbLog2Y(T);
    assert.ok(ratio < prevRatio && y > prevY, `${T} K`);
    prevRatio = ratio; prevY = y;
  }
});

test('the GPU lookup table spans its temperature range with finite values', () => {
  const d = buildBBData();
  assert.equal(d.length, BB_N * 4);
  assert.ok(d.every(Number.isFinite));
  // Brightness is stored relative to 6500 K, so the entry nearest 6500 K is about 0.
  const i = Math.round(Math.log(6500 / BB_TMIN) / BB_LOGR * (BB_N - 1));
  assert.ok(Math.abs(d[i * 4 + 3]) < 0.05);
});
