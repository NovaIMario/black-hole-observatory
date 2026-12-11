// The GLSL sources are assembled from template strings; make sure they come out whole.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as shaders from '../js/shaders.js';

test('every shader is a complete GLSL ES 3.00 program', () => {
  for (const [name, src] of Object.entries(shaders)) {
    assert.ok(src.startsWith('#version 300 es'), `${name} must start with its version line`);
    assert.ok(!src.includes('${') && !src.includes('undefined') && !src.includes('NaN'), `${name} has an unfilled value`);
    assert.match(src, /void main\(\)/, name);
  }
});
