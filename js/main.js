// Black Hole Observatory: the WebGL 2 renderer, camera, guided tour, photon-path inspector, telemetry and controls.
// The physics lives in physics.js (and in FS_RAY in shaders.js, which it mirrors).
import { V, clamp, lerp, smooth, ease, wrapPi } from './math.js';
import { Physics, PRECISION, escapeRadius } from './physics.js';
import { BB_N, bbChroma, bbLog2Y, bbCSS, buildBBData } from './blackbody.js';
import { VS, FS_SKY, FS_RAY, FS_DOWN, FS_UP, FS_COMP } from './shaders.js';
import { readings, sci, fmtLength, fmtTime } from './telemetry.js';
import { Sound } from './sound.js';

const $ = (id) => document.getElementById(id);
const canvas = $('view');
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ───────────────────────── settings ───────────────────────── */
const MASSES = {
  cyg: { name: 'Cygnus X-1', msun: 21.2, desc: 'A stellar-mass black hole 7,200 light-years away, pulling gas off a blue supergiant companion.' },
  sgr: { name: 'Sagittarius A*', msun: 4.3e6, desc: 'The supermassive black hole at the center of the Milky Way, 26,700 light-years from Earth.' },
  m87: { name: 'M87*', msun: 6.5e9, desc: 'The heart of galaxy M87, 55 million light-years away. In 2019 it became the first black hole ever imaged.' },
};
const DEFAULTS = { bend: 100, doppler: 100, grav: true, temp: 4600, rin: 3, rout: 14, density: 80, flow: 1, star: false, fov: 42, orbit: !reduceMotion, exposure: 0, bloom: 55, res: 'auto', precision: 'balanced', mass: 'sgr' };
const S = { ...DEFAULTS };
const TIME_RATE = reduceMotion ? 3 : 7.5;      // simulated rs/c per second of playback at 1×
const STAR = { R: 26, radius: 1.4, temp: 9500, incl: 0.45 };
try { const saved = JSON.parse(localStorage.getItem('bho:v1') || '{}'); for (const k in DEFAULTS) if (k in saved && typeof saved[k] === typeof DEFAULTS[k]) S[k] = saved[k]; } catch (e) { /* storage unavailable */ }
let saveTimer = 0;
function saveSettings() { clearTimeout(saveTimer); saveTimer = setTimeout(() => { try { localStorage.setItem('bho:v1', JSON.stringify(S)); } catch (e) { /* ignore */ } }, 400); }

/* ───────────────────────── camera ───────────────────────── */
const HOME = { az: 0.5, el: 0.13, dist: 24, fov: S.fov, yaw: 0 };
const cam = { az: 0.1, el: 0.24, dist: 40, fov: S.fov, yaw: 0 };
const goal = { ...cam };
const fling = { az: 0, el: 0 };
let idleSince = performance.now();
function camFrame(c = cam) {
  const ce = Math.cos(c.el), se = Math.sin(c.el);
  const pos = [c.dist * ce * Math.sin(c.az), c.dist * se, c.dist * ce * Math.cos(c.az)];
  if (Math.abs(pos[1]) < 1e-4) pos[1] = 1e-4;
  const f0 = V.norm(V.mul(pos, -1));
  const r0 = [Math.cos(c.az), 0, -Math.sin(c.az)];
  const cy = Math.cos(c.yaw), sy = Math.sin(c.yaw);
  const rotY = (v) => [v[0] * cy + v[2] * sy, v[1], -v[0] * sy + v[2] * cy];
  const F = rotY(f0), R = rotY(r0), U = V.cross(R, F);
  return { pos, R, U, F };
}
const Flight = {
  f: null,
  go(to, dur, done) {
    const from = { ...goal }, dest = { ...goal, ...to };
    dest.az = from.az + wrapPi(dest.az - from.az);
    this.f = { from, to: dest, t: 0, dur: Math.max(dur, 0.01), done };
  },
  update(dt) {
    const f = this.f; if (!f) return;
    f.t += dt; const u = ease(clamp(f.t / f.dur, 0, 1));
    for (const k of ['az', 'el', 'fov', 'yaw']) goal[k] = lerp(f.from[k], f.to[k], u);
    goal.dist = Math.exp(lerp(Math.log(f.from.dist), Math.log(f.to.dist), u));
    if (f.t >= f.dur) { this.f = null; f.done && f.done(); }
  },
  cancel() { this.f = null; },
};

/* ───────────────────────── WebGL plumbing ───────────────────────── */
let gl = null, ext = {}, progs = null, tex = {}, rts = null, sky = null, vao = null;
let phase = 'init', skyJob = null, glGen = 0;

function fail(title, msg, log) {
  $('fatalTitle').textContent = title; $('fatalMsg').textContent = msg;
  if (log) { $('fatalLog').hidden = false; $('fatalLog').textContent = log; }
  $('fatal').hidden = false; $('loading').hidden = true; phase = 'dead';
  console.error(title, msg, log || '');
}
function shader(type, src) { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; }
function startProgram(name, fs) {
  const p = gl.createProgram();
  const vs = shader(gl.VERTEX_SHADER, VS), f = shader(gl.FRAGMENT_SHADER, fs);
  gl.attachShader(p, vs); gl.attachShader(p, f); gl.linkProgram(p);
  return { name, p, vs, f, src: fs };
}
function finishProgram(P) {
  if (!gl.getProgramParameter(P.p, gl.LINK_STATUS)) {
    const log = (gl.getShaderInfoLog(P.f) || '') + (gl.getShaderInfoLog(P.vs) || '') + (gl.getProgramInfoLog(P.p) || '');
    const numbered = P.src.split('\n').map((l, i) => String(i + 1).padStart(4) + '  ' + l).join('\n');
    throw new Error(`[${P.name}] ${log}\n${numbered}`);
  }
  const u = {}, n = gl.getProgramParameter(P.p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) { const info = gl.getActiveUniform(P.p, i); u[info.name] = gl.getUniformLocation(P.p, info.name); }
  P.u = u; return P;
}

function initGL() {
  gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, stencil: false, premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: 'high-performance' });
  if (!gl) { fail('This view needs WebGL 2', $('fatalMsg').textContent); return false; }
  glGen++;
  ext.cbf = gl.getExtension('EXT_color_buffer_float');
  ext.par = gl.getExtension('KHR_parallel_shader_compile');
  ext.aniso = gl.getExtension('EXT_texture_filter_anisotropic');
  vao = gl.createVertexArray(); gl.bindVertexArray(vao);
  // Blackbody lookup table
  tex.bb = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex.bb);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, BB_N, 1, 0, gl.RGBA, gl.FLOAT, buildBBData());
  setTexParams(gl.TEXTURE_2D, gl.LINEAR, gl.LINEAR, gl.CLAMP_TO_EDGE);
  // Tileable 64³ value-noise volume
  const N = 64, nd = new Uint8Array(N * N * N);
  let seed = 0x9e3779b9;
  for (let i = 0; i < nd.length; i++) { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; nd[i] = (seed >>> 0) & 255; }
  tex.noise = gl.createTexture(); gl.bindTexture(gl.TEXTURE_3D, tex.noise);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage3D(gl.TEXTURE_3D, 0, gl.R8, N, N, N, 0, gl.RED, gl.UNSIGNED_BYTE, nd);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  for (const w of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, w, gl.REPEAT);
  // Start compiling (in parallel where supported)
  progs = {
    sky: startProgram('sky', FS_SKY), ray: startProgram('ray', FS_RAY),
    down: startProgram('down', FS_DOWN), up: startProgram('up', FS_UP), comp: startProgram('comp', FS_COMP),
  };
  rts = null; sky = null; phase = 'compile';
  return true;
}
function setTexParams(target, min, mag, wrap) {
  gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, min); gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, mag);
  gl.texParameteri(target, gl.TEXTURE_WRAP_S, wrap); gl.texParameteri(target, gl.TEXTURE_WRAP_T, wrap);
}
function programsReady() {
  if (!ext.par) return true;
  return Object.values(progs).every((P) => gl.getProgramParameter(P.p, ext.par.COMPLETION_STATUS_KHR));
}
function makeSky() {
  const maxCube = gl.getParameter(gl.MAX_CUBE_MAP_TEXTURE_SIZE);
  const small = Math.min(screen.width, screen.height) < 700;
  const formats = ext.cbf ? [[gl.R11F_G11F_B10F, 1536], [gl.RGBA16F, 1024], [gl.RGBA8, 1024]] : [[gl.RGBA8, 1024]];
  for (const [fmt, want] of formats) {
    const size = Math.min(small ? 1024 : want, maxCube);
    const levels = Math.floor(Math.log2(size)) + 1;
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_CUBE_MAP, t);
    gl.texStorage2D(gl.TEXTURE_CUBE_MAP, levels, fmt, size, size);
    const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X, t, 0);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (ok) return { t, fb, size, fmt };
    gl.deleteFramebuffer(fb); gl.deleteTexture(t);
  }
  throw new Error('No renderable cube map format.');
}
// Render the sky one horizontal strip at a time so slow GPUs never stall for long.
function skyStep() {
  const STRIPS = 4;
  const { face, strip } = skyJob;
  const P = progs.sky;
  gl.useProgram(P.p);
  gl.bindFramebuffer(gl.FRAMEBUFFER, sky.fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X + face, sky.t, 0);
  gl.viewport(0, 0, sky.size, sky.size);
  gl.enable(gl.SCISSOR_TEST);
  const h = Math.ceil(sky.size / STRIPS);
  gl.scissor(0, strip * h, sky.size, h);
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex.bb);
  gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_3D, tex.noise);
  gl.uniform1i(P.u.uBB, 0); gl.uniform1i(P.u.uNoise, 1);
  gl.uniform1i(P.u.uFace, face); gl.uniform1f(P.u.uSize, sky.size);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.disable(gl.SCISSOR_TEST);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  skyJob.strip++;
  if (skyJob.strip >= STRIPS) { skyJob.strip = 0; skyJob.face++; }
  if (skyJob.face >= 6) {
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, sky.t);
    gl.generateMipmap(gl.TEXTURE_CUBE_MAP);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    // Lensing stretches the sky very unevenly; anisotropic filtering keeps arcs sharp across their width.
    if (ext.aniso) gl.texParameterf(gl.TEXTURE_CUBE_MAP, ext.aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(16, gl.getParameter(ext.aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
    return true;
  }
  return false;
}
function makeRT(w, h) {
  const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texStorage2D(gl.TEXTURE_2D, 1, rts && rts.fmt ? rts.fmt : (ext.cbf ? gl.RGBA16F : gl.RGBA8), w, h);
  setTexParams(gl.TEXTURE_2D, gl.LINEAR, gl.LINEAR, gl.CLAMP_TO_EDGE);
  const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
  const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return { t, fb, w, h, ok };
}
function freeRT(rt) { gl.deleteTexture(rt.t); gl.deleteFramebuffer(rt.fb); }
function buildTargets(w, h) {
  const fmt = rts ? rts.fmt : (ext.cbf ? gl.RGBA16F : gl.RGBA8);
  if (rts) { freeRT(rts.scene); rts.mips.forEach(freeRT); }
  rts = { fmt, scene: null, mips: [] };
  rts.scene = makeRT(w, h);
  if (!rts.scene.ok && fmt !== gl.RGBA8) { freeRT(rts.scene); rts.fmt = gl.RGBA8; rts.scene = makeRT(w, h); }
  let mw = w, mh = h;
  for (let i = 0; i < 7; i++) {
    mw = Math.max(1, mw >> 1); mh = Math.max(1, mh >> 1);
    rts.mips.push(makeRT(mw, mh));
    if (mw <= 8 || mh <= 8) break;
  }
}

/* ───────────────────────── resolution & performance ───────────────────────── */
const perf = { avg: 16.7, scale: 0.72, last: 0, fails: 0, upAt: 0, fps: 60 };
function canvasPixels() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  return [Math.max(1, Math.round(canvas.clientWidth * dpr)), Math.max(1, Math.round(canvas.clientHeight * dpr))];
}
function ensureSize() {
  const [w, h] = canvasPixels();
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const s = S.res === 'auto' ? perf.scale : parseFloat(S.res);
  const sw = Math.max(64, Math.round(w * s)), sh = Math.max(36, Math.round(h * s));
  if (!rts || rts.scene.w !== sw || rts.scene.h !== sh) buildTargets(sw, sh);
}
function adapt(dtMs, now) {
  if (dtMs > 120) return;
  perf.avg = perf.avg * 0.93 + dtMs * 0.07;
  perf.fps = 1000 / perf.avg;
  if (S.res !== 'auto' || now - perf.last < 700 || Tour.active && Tour.t < 0.5) return;
  if (perf.avg > 21.5 && perf.scale > 0.32) {
    if (now - perf.upAt < 3000) perf.fails = Math.min(perf.fails + 1, 5);
    perf.scale = Math.max(0.32, Math.round(perf.scale * 0.86 * 50) / 50); perf.last = now;
  } else if (perf.avg < 17.8 && perf.scale < 1 && now - perf.last > 2500 * Math.pow(2, perf.fails)) {
    perf.scale = Math.min(1, Math.round(perf.scale * 1.08 * 50) / 50); perf.last = now; perf.upAt = now;
  }
}

/* ───────────────────────── per-frame uniforms ───────────────────────── */
let simTime = 0, yref = bbLog2Y(S.temp), tourStar = null, fade = { v: 0, to: 1, rate: 0.9 };
let skyTint = [1, 1, 1], skyTintR = -1;
const CH_5800 = bbChroma(5800);
function updateYref() { yref = bbLog2Y(S.temp); }
function starPosition() {
  if (tourStar) return [...tourStar, STAR.radius];
  if (!S.star) return [0, 0, 0, 0];
  const th = simTime * Math.sqrt(0.5 / Math.pow(STAR.R, 3)) + 2.2;
  const px = STAR.R * Math.cos(th), pz = STAR.R * Math.sin(th);
  return [px, -pz * Math.sin(STAR.incl), pz * Math.cos(STAR.incl), STAR.radius];
}
function renderFrame(now) {
  ensureSize();
  const F = camFrame(), rCam = V.len(F.pos);
  const prec = PRECISION[S.precision] || PRECISION.balanced;
  const star = starPosition();
  const gSky = S.grav ? 1 / Math.sqrt(Math.max(1 - 1 / rCam, 0.003)) : 1;
  if (Math.abs(gSky - skyTintR) > 1e-3) {
    const c = bbChroma(5800 * gSky); skyTint = c.map((v, i) => v / CH_5800[i]); skyTintR = gSky;
  }
  // 1) ray trace
  let P = progs.ray, u = P.u;
  gl.useProgram(P.p);
  gl.bindFramebuffer(gl.FRAMEBUFFER, rts.scene.fb);
  gl.viewport(0, 0, rts.scene.w, rts.scene.h);
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_CUBE_MAP, sky.t);
  gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, tex.bb);
  gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_3D, tex.noise);
  gl.uniform1i(u.uSky, 0); gl.uniform1i(u.uBB, 1); gl.uniform1i(u.uNoise, 2);
  gl.uniform2f(u.uRes, rts.scene.w, rts.scene.h);
  gl.uniform3fv(u.uCamPos, F.pos);
  gl.uniformMatrix3fv(u.uBasis, false, [...F.R, ...F.U, ...F.F]);
  gl.uniform1f(u.uTanHalf, Math.tan(cam.fov * Math.PI / 360));
  gl.uniform1f(u.uTime, simTime);
  gl.uniform1f(u.uBend, S.bend / 100);
  gl.uniform1f(u.uDoppler, S.doppler / 100);
  gl.uniform1f(u.uGrav, S.grav ? 1 : 0);
  gl.uniform1f(u.uRin, S.rin);
  gl.uniform1f(u.uRout, Math.max(S.rout, S.rin + 0.5));
  gl.uniform1f(u.uTemp, S.temp);
  gl.uniform1f(u.uYref, yref);
  gl.uniform1f(u.uDensity, S.density / 100);
  gl.uniform1f(u.uDiskGain, 1.7);
  gl.uniform1f(u.uStepK, prec.k);
  gl.uniform1i(u.uMaxSteps, prec.max);
  gl.uniform1f(u.uREsc, escapeRadius(rCam, S.rout, star));
  gl.uniform1f(u.uSkyGain, Math.min(Math.pow(gSky, 3), 24));
  gl.uniform3fv(u.uSkyTint, skyTint);
  gl.uniform4fv(u.uStar, star);
  gl.uniform1f(u.uStarTemp, STAR.temp);
  gl.uniform1f(u.uStarGain, 0.16);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  // 2) bloom: 13-tap downsample chain, then tent upsample with additive blending
  P = progs.down; gl.useProgram(P.p); gl.activeTexture(gl.TEXTURE0); gl.uniform1i(P.u.uSrc, 0);
  let src = rts.scene;
  rts.mips.forEach((dst, i) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fb); gl.viewport(0, 0, dst.w, dst.h);
    gl.bindTexture(gl.TEXTURE_2D, src.t);
    gl.uniform2f(P.u.uTexel, 1 / src.w, 1 / src.h); gl.uniform1i(P.u.uFirst, i === 0 ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3); src = dst;
  });
  P = progs.up; gl.useProgram(P.p); gl.uniform1i(P.u.uSrc, 0);
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
  for (let i = rts.mips.length - 1; i > 0; i--) {
    const s = rts.mips[i], d = rts.mips[i - 1];
    gl.bindFramebuffer(gl.FRAMEBUFFER, d.fb); gl.viewport(0, 0, d.w, d.h);
    gl.bindTexture(gl.TEXTURE_2D, s.t); gl.uniform2f(P.u.uTexel, 1 / s.w, 1 / s.h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  gl.disable(gl.BLEND);
  // 3) composite: chromatic fringe, bloom, exposure, ACES, sRGB, dither
  P = progs.comp; gl.useProgram(P.p);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, canvas.width, canvas.height);
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, rts.scene.t);
  gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, rts.mips[0].t);
  gl.uniform1i(P.u.uScene, 0); gl.uniform1i(P.u.uBloom, 1);
  // Like a real camera, partly compensate for the gravitational blueshift you meet deep in the well.
  const comp = S.grav ? Math.pow(gSky * Math.sqrt(1 - 1 / 24), -3) : 1;
  gl.uniform1f(P.u.uExposure, 0.95 * Math.pow(2, S.exposure) * Math.min(comp, 1.05));
  gl.uniform1f(P.u.uBloomK, (S.bloom / 100) * 0.2 / rts.mips.length);
  gl.uniform1f(P.u.uFade, fade.v);
  gl.uniform1f(P.u.uTime, (now / 1000) % 1000);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}

/* ───────────────────────── main loop ───────────────────────── */
let last = performance.now();
function frame(now) {
  if (phase === 'dead' || phase === 'lost') return;
  requestAnimationFrame(frame);
  const dtMs = now - last; last = now;
  const dt = Math.min(dtMs / 1000, 0.1);
  try {
    if (phase === 'compile') {
      if (!programsReady()) return;
      for (const P of Object.values(progs)) finishProgram(P);
      sky = makeSky(); skyJob = { face: 0, strip: 0 }; phase = 'sky';
      $('loadingText').textContent = 'Generating the sky…';
      return;
    }
    if (phase === 'sky') {
      if (skyStep()) { phase = 'run'; $('loading').classList.add('done'); onReady(); }
      return;
    }
    updateWorld(dt, now);
    adapt(dtMs, now);
    renderFrame(now);
    if (Inspector.open) Inspector.update(now);
    if (now - hudAt > 150) { hudAt = now; updateTelemetry(); }
  } catch (err) {
    fail('Something went wrong in the renderer', 'The graphics driver rejected part of the ray tracer. Details below.', String(err && err.stack || err).slice(0, 12000));
  }
}
let hudAt = 0;
function updateWorld(dt, now) {
  Tour.update(dt);
  Flight.update(dt);
  if (!Tour.active && !Flight.f && !pointers.size) {
    goal.az += fling.az * dt; goal.el = clamp(goal.el + fling.el * dt, -1.52, 1.52);
    const decay = Math.exp(-dt * 2.6); fling.az *= decay; fling.el *= decay;
    if (S.orbit && now - idleSince > 3500) goal.az += dt * 0.035;
  }
  const a = 1 - Math.exp(-dt * 6.5);
  for (const k of ['az', 'el', 'fov', 'yaw']) cam[k] += (goal[k] - cam[k]) * a;
  cam.dist = Math.exp(lerp(Math.log(cam.dist), Math.log(goal.dist), a));
  simTime += dt * TIME_RATE * S.flow;
  fade.v += (fade.to - fade.v) * (1 - Math.exp(-dt * 2.2 * fade.rate));
  Sound.update(cam.dist);
}

/* ───────────────────────── telemetry ───────────────────────── */
const TIDAL_TAG = { unnoticeable: 'ok', 'you feel it': 'warn', dangerous: 'bad', spaghettified: 'bad' };
function updateTelemetry() {
  const r = cam.dist, t = readings(r, MASSES[S.mass].msun);
  $('tDist').innerHTML = `${r.toFixed(r < 10 ? 2 : 1)} r<sub>s</sub> <span class="dim">· ${fmtLength(t.distKm)}</span>`;
  $('tClock').innerHTML = `1 h here = ${sci(t.clock, 3)} h <span class="dim">outside</span>`;
  $('tThrust').textContent = `${sci(t.thrustG, 2)} g`;
  $('tTidal').innerHTML = `${sci(t.tidalG, 2)} g <span class="tag ${TIDAL_TAG[t.tidal]}">${t.tidal}</span>`;
  $('tShadow').textContent = `${t.shadowDeg.toFixed(1)}° of your sky`;
  $('tPlay').textContent = S.flow === 0 ? 'paused' : `1 s = ${fmtTime(t.lightCrossing * TIME_RATE * S.flow)} of real time`;
  $('diveLabel').textContent = goal.dist < 4 ? 'Climb out' : 'Dive in';
  if (!$('panel').hidden) {
    $('stats').textContent = rts ? `${Math.round(perf.fps)} fps · ${rts.scene.w}×${rts.scene.h} px` : 'Starting…';
    if (document.activeElement !== $('c-fov') && Math.round(goal.fov) !== S.fov && !Tour.active) { S.fov = Math.round(goal.fov); syncControl('fov'); }
  }
}

/* ───────────────────────── controls panel ───────────────────────── */
const pct = (v) => `${Math.round(v)}%`;
const CONTROLS = [
  { title: 'Spacetime', items: [
    { id: 'bend', type: 'range', label: 'Light bending', min: 0, max: 100, step: 1, fmt: pct, note: 'At 0%, light travels in straight lines and the disk looks like a flat ring.' },
    { id: 'doppler', type: 'range', label: 'Doppler beaming', min: 0, max: 100, step: 1, fmt: pct, track: 'doppler', note: 'Brightens gas moving toward you and dims gas moving away.' },
    { id: 'grav', type: 'switch', label: 'Gravitational redshift' },
  ] },
  { title: 'Accretion disk', items: [
    { id: 'temp', type: 'range', label: 'Peak temperature', min: 2000, max: 20000, log: true, round: 100, fmt: (v) => `${v.toLocaleString('en-US')} K`, track: 'blackbody', note: 'Colors come from Planck’s law for a glowing body at that temperature.' },
    { id: 'rin', type: 'range', label: 'Inner edge', min: 1.6, max: 8, step: 0.1, fmt: (v) => `${v.toFixed(1)} rs`, note: 'Stable orbits end at 3 rs. Inside that, gas plunges straight in.' },
    { id: 'rout', type: 'range', label: 'Outer edge', min: 5, max: 30, step: 0.5, fmt: (v) => `${v.toFixed(1)} rs` },
    { id: 'density', type: 'range', label: 'Density', min: 0, max: 100, step: 1, fmt: pct },
    { id: 'flow', type: 'range', label: 'Time flow', min: 0, max: 3, step: 0.05, fmt: (v) => (v === 0 ? 'paused' : `${v.toFixed(2)}×`) },
    { id: 'star', type: 'switch', label: 'Companion star', note: 'A blue-white star orbiting at 26 rs. Watch for its lensed second image.' },
  ] },
  { title: 'Camera', items: [
    { id: 'fov', type: 'range', label: 'Field of view', min: 20, max: 110, step: 1, fmt: (v) => `${Math.round(v)}°` },
    { id: 'orbit', type: 'switch', label: 'Drift when idle' },
    { id: 'exposure', type: 'range', label: 'Exposure', min: -3, max: 3, step: 0.1, fmt: (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} EV` },
    { id: 'bloom', type: 'range', label: 'Glow', min: 0, max: 100, step: 1, fmt: pct },
  ] },
  { title: 'Rendering', items: [
    { id: 'res', type: 'seg', label: 'Resolution', options: [['auto', 'Auto'], ['0.5', '50%'], ['0.75', '75%'], ['1', '100%']], note: 'Auto lowers the resolution to hold about 60 frames per second.' },
    { id: 'precision', type: 'seg', label: 'Ray precision', options: [['fast', 'Fast'], ['balanced', 'Balanced'], ['precise', 'Precise']], note: 'Sets the integration step for each light ray.' },
  ] },
];
const CTRL = {};
function buildControls() {
  const panel = $('panel');
  for (const sec of CONTROLS) {
    const s = document.createElement('section');
    const h = document.createElement('h2'); h.textContent = sec.title; s.appendChild(h);
    for (const c of sec.items) { CTRL[c.id] = c; s.appendChild(makeControl(c)); }
    panel.appendChild(s);
  }
  const foot = document.createElement('div'); foot.className = 'panel-foot';
  foot.innerHTML = '<span class="stats" id="stats"></span><button type="button" class="textbtn" id="resetAll">Reset all</button>';
  panel.appendChild(foot);
  $('resetAll').addEventListener('click', () => {
    for (const k in DEFAULTS) if (k !== 'mass') S[k] = DEFAULTS[k];
    updateYref(); goal.fov = S.fov; Flight.go(HOME, 2.2); syncAll(); saveSettings();
  });
  // Paint the special slider tracks
  const stops = [];
  for (let i = 0; i <= 14; i++) { const T = 2000 * Math.pow(10, i / 14); stops.push(`${bbCSS(T)} ${(i / 14 * 100).toFixed(1)}%`); }
  $('c-temp').style.setProperty('--bar', `linear-gradient(90deg, ${stops.join(', ')})`);
  $('c-doppler').style.setProperty('--bar', 'linear-gradient(90deg, var(--ink-3), var(--red) 55%, var(--blue))');
}
function makeControl(c) {
  const w = document.createElement('div'); w.className = 'ctl';
  const note = c.note ? `<p class="note">${c.note}</p>` : '';
  if (c.type === 'range') {
    const min = c.log ? Math.log10(c.min) : c.min, max = c.log ? Math.log10(c.max) : c.max, step = c.log ? 0.002 : c.step;
    w.innerHTML = `<div class="ctl-head"><label for="c-${c.id}">${c.label}</label><output id="o-${c.id}" for="c-${c.id}"></output></div><input type="range" id="c-${c.id}" min="${min}" max="${max}" step="${step}">${note}`;
    const input = w.querySelector('input');
    input.addEventListener('input', () => {
      let v = +input.value;
      if (c.log) v = Math.round(Math.pow(10, v) / c.round) * c.round;
      set(c.id, v, { fromInput: true });
    });
  } else if (c.type === 'switch') {
    w.innerHTML = `<button type="button" class="switch" role="switch" id="c-${c.id}" aria-checked="false"><span>${c.label}</span><span class="knob" aria-hidden="true"></span></button>${note}`;
    w.querySelector('button').addEventListener('click', () => set(c.id, !S[c.id]));
  } else {
    w.innerHTML = `<div class="ctl-head"><span class="lbl" id="l-${c.id}">${c.label}</span></div><div class="seg" role="radiogroup" aria-labelledby="l-${c.id}">${c.options.map(([v, t]) => `<button type="button" role="radio" data-v="${v}">${t}</button>`).join('')}</div>${note}`;
    w.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => set(c.id, b.dataset.v)));
  }
  return w;
}
function syncControl(id) {
  const c = CTRL[id]; if (!c) return;
  const v = S[id];
  if (c.type === 'range') {
    const input = $('c-' + id), iv = c.log ? Math.log10(v) : v;
    if (Math.abs(+input.value - iv) > 1e-6) input.value = iv;
    $('o-' + id).textContent = c.fmt(v);
    if (!c.track) input.style.setProperty('--fill', `${((iv - +input.min) / (+input.max - +input.min) * 100).toFixed(1)}%`);
  } else if (c.type === 'switch') {
    $('c-' + id).setAttribute('aria-checked', String(!!v));
  } else {
    document.querySelectorAll(`[aria-labelledby="l-${id}"] button`).forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === v)));
  }
}
function syncAll() { Object.keys(CTRL).forEach(syncControl); syncMass(); }
function set(id, v, opts = {}) {
  S[id] = v;
  if (id === 'temp') updateYref();
  if (id === 'fov') goal.fov = v;
  if (id === 'res') { perf.fails = 0; perf.last = performance.now(); }
  if (id === 'rout' && S.rout < S.rin + 1) S.rout = S.rin + 1;
  if (id === 'rin' && S.rout < S.rin + 1) { S.rout = Math.min(30, S.rin + 1); syncControl('rout'); }
  syncControl(id);
  if (id === 'rout') syncControl('rout');
  if (!opts.silent) saveSettings();
}
function syncMass() {
  document.querySelectorAll('#massSeg button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.mass === S.mass)));
  $('massDesc').textContent = MASSES[S.mass].desc;
}
$('massSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-mass]'); if (!b) return;
  S.mass = b.dataset.mass; syncMass(); updateTelemetry(); saveSettings();
});

/* ───────────────────────── photon path inspector ───────────────────────── */
const Inspector = {
  open: false, u: 0.5, v: 0.5, res: null, anim: 0, plane: null,
  place(clientX, clientY) {
    this.u = clientX / canvas.clientWidth; this.v = clientY / canvas.clientHeight;
    this.open = true; $('insp').hidden = false; $('probe').hidden = false; this.anim = 0;
    this.positionProbe(); this.update(performance.now());
  },
  close() { this.open = false; $('insp').hidden = true; $('probe').hidden = true; },
  positionProbe() { const p = $('probe'); p.style.transform = `translate(${this.u * canvas.clientWidth}px, ${this.v * canvas.clientHeight}px)`; },
  trace() {
    const W = canvas.clientWidth, H = canvas.clientHeight;
    const F = camFrame(), t = Math.tan(cam.fov * Math.PI / 360);
    const nx = (this.u - 0.5) * 2 * (W / H), ny = (0.5 - this.v) * 2;
    const d = V.norm(V.add(V.add(V.mul(F.R, nx * t), V.mul(F.U, ny * t)), F.F));
    const star = starPosition(), prec = PRECISION[S.precision] || PRECISION.balanced;
    const rCam = V.len(F.pos);
    const res = Physics.trace(F.pos, d, {
      bend: S.bend / 100, stepK: Math.min(prec.k, 0.12), maxSteps: 900, record: true,
      rEsc: escapeRadius(rCam, S.rout, star),
      rin: S.rin, rout: Math.max(S.rout, S.rin + 0.5), star: star[3] > 0 ? star : null,
    });
    res.rCam = rCam; res.dLoc = d; res.pos = F.pos;
    return res;
  },
  update(now) {
    this.positionProbe();
    const res = this.res = this.trace();
    this.describe(res);
    this.draw(res, now);
  },
  describe(res) {
    const disks = res.events.filter((e) => e.type === 'disk');
    const camAbove = res.pos[1] > 0;
    // For disk pixels, describe the path up to the glowing gas; otherwise the whole path.
    const endDir = disks.length ? disks[0].dir : res.dir;
    const closest = disks.length ? disks[0].rmin : res.rmin;
    const bent = Math.acos(clamp(V.dot(res.v0, endDir), -1, 1)) * 180 / Math.PI;
    let text, shift = '–';
    if (disks.length) {
      const d = disks[0];
      const far = d.p[0] * res.pos[0] + d.p[2] * res.pos[2] < 0;
      const face = d.fromAbove ? 'top' : 'underside';
      const sh = Physics.shift(d.p, d.dir, res.rCam, S.doppler / 100, S.grav ? 1 : 0);
      shift = `×${sh.g.toFixed(2)}`;
      const motion = Math.abs(sh.los) < 0.04 ? 'moving across your line of sight' : sh.los > 0 ? `moving toward you at ${(sh.los).toFixed(2)}c` : `moving away from you at ${(-sh.los).toFixed(2)}c`;
      let where;
      if (d.fromAbove !== camAbove) where = `the ${face} of the disk, ${d.r.toFixed(1)} rs from the center. The light looped around the hole to reach you`;
      else if (far) where = `the far side of the disk, ${d.r.toFixed(1)} rs from the center, seen ${camAbove ? 'over the top' : 'underneath'} of the hole because gravity bent that light toward you`;
      else where = `the near side of the disk, ${d.r.toFixed(1)} rs from the center`;
      text = `Glowing gas on ${where}. The gas there is ${motion}, so its light arrives ${sh.g > 1.02 ? 'blueshifted and brighter' : sh.g < 0.98 ? 'redshifted and dimmer' : 'barely shifted'}.`;
      if (disks.length > 1) text += ` The ray crosses the disk ${disks.length} times in all.`;
    } else if (res.fate === 'star') {
      text = `Light from the companion star, bent ${bent.toFixed(1)}° on its way to you.`;
    } else if (res.fate === 'horizon') {
      text = 'Dark. Traced backward, this ray ends inside the event horizon, so no light can reach you from that direction.';
    } else if (res.fate === 'escaped') {
      text = bent > 150 ? `Starlight that swung around the black hole, bent ${bent.toFixed(0)}° before reaching you.` : bent > 5 ? `Starlight, bent ${bent.toFixed(1)}° by the black hole on its way to you.` : `Starlight, bent only ${bent.toFixed(2)}° by the black hole's gravity.`;
      if (res.rmin < 2.2 && res.rmin < res.rCam - 0.05) text += ` It passed ${res.rmin.toFixed(2)} rs from the center, near the photon sphere where light can orbit.`;
    } else {
      text = 'This ray is circling the photon sphere and never settles within the step limit. Pixels like this make up the thin photon ring.';
    }
    $('inspText').textContent = text;
    $('sBent').textContent = `${bent < 10 ? bent.toFixed(1) : Math.round(bent)}°`;
    $('sClose').textContent = `${closest.toFixed(2)} rs`;
    $('sDisk').textContent = String(disks.length);
    $('sShift').textContent = shift;
  },
  draw(res, now) {
    const cv = $('inspCanvas'), dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = cv.clientWidth, H = cv.clientHeight;
    if (!W || !H) return;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
    if (!this.tokens) { const css = getComputedStyle(document.documentElement); this.tokens = {}; for (const n of ['--ink', '--ink-2', '--ink-3', '--ember', '--mono']) this.tokens[n] = css.getPropertyValue(n).trim(); }
    const col = (n) => this.tokens[n];
    // Orbital plane basis: e1 toward the camera (drawn downward), e2 across.
    const x0 = res.pos, r0 = V.len(x0), e1 = V.mul(x0, 1 / r0);
    let n = V.cross(x0, res.v0);
    if (V.len(n) < 1e-6) n = V.cross(e1, Math.abs(e1[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]);
    n = V.norm(n);
    const e2 = V.cross(n, e1);
    const R = r0 < 6.5 ? clamp(Math.max(r0 * 1.3, res.rmin * 1.8), 2.6, 7.5) : clamp(Math.max(res.rmin * 1.8, 7.5), 7.5, r0 * 1.08);
    const s = (Math.min(W, H) / 2 - 10) / R, cx = W / 2, cy = H / 2;
    const P = (p) => [cx + V.dot(p, e2) * s, cy + V.dot(p, e1) * s];
    ctx.save();
    // grid rings
    ctx.lineWidth = 1;
    for (const rr of [5, 10, 20, 40]) {
      if (rr > R * 1.5) break;
      ctx.strokeStyle = 'rgba(200,208,255,0.07)'; ctx.beginPath(); ctx.arc(cx, cy, rr * s, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = col('--ink-3'); ctx.font = `9.5px ${col('--mono')}`; ctx.fillText(`${rr}`, cx + rr * s * 0.707 + 3, cy - rr * s * 0.707 - 3);
    }
    // accretion disk where its plane cuts this ray's plane
    const L = V.cross(n, [0, 1, 0]);
    const rin = S.rin, rout = Math.max(S.rout, S.rin + 0.5);
    if (S.density > 0) {
      if (V.len(L) < 0.06) {
        ctx.fillStyle = 'rgba(255,170,90,0.10)';
        ctx.beginPath(); ctx.arc(cx, cy, rout * s, 0, Math.PI * 2); ctx.arc(cx, cy, rin * s, 0, Math.PI * 2, true); ctx.fill();
      } else {
        const Ln = V.norm(L);
        for (const sg of [1, -1]) {
          const a = P(V.mul(Ln, sg * rin)), b = P(V.mul(Ln, sg * rout));
          const g = ctx.createLinearGradient(a[0], a[1], b[0], b[1]);
          g.addColorStop(0, 'rgba(255,214,160,0.95)'); g.addColorStop(0.4, 'rgba(255,150,70,0.75)'); g.addColorStop(1, 'rgba(200,80,30,0)');
          ctx.strokeStyle = g; ctx.lineWidth = 3; ctx.lineCap = 'round';
          ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
        }
      }
    }
    // photon sphere and horizon
    ctx.setLineDash([3, 4]); ctx.strokeStyle = 'rgba(200,208,255,0.35)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(cx, cy, 1.5 * s, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = '#000'; ctx.beginPath(); ctx.arc(cx, cy, s, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(255,180,110,0.45)'; ctx.stroke();
    // the ray
    const pts = res.pts.map(P);
    if (res.fate === 'escaped') {
      const end = res.pts[res.pts.length - 1];
      pts.push(P(V.add(end, V.mul(res.dir, R * 3))));
    }
    ctx.lineWidth = 1.6; ctx.strokeStyle = 'rgba(158,196,255,0.9)'; ctx.shadowColor = 'rgba(158,196,255,0.6)'; ctx.shadowBlur = 6;
    ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); ctx.stroke();
    ctx.shadowBlur = 0;
    // disk crossings
    for (const e of res.events) {
      if (e.type !== 'disk') continue;
      const q = P(e.p); ctx.fillStyle = col('--ember'); ctx.beginPath(); ctx.arc(q[0], q[1], 3.2, 0, Math.PI * 2); ctx.fill();
    }
    // the light's real direction of travel: from the source toward you
    if (pts.length > 1) {
      const segs = []; let total = 0;
      for (let i = pts.length - 1; i > 0; i--) { const l = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); segs.push([pts[i], pts[i - 1], l]); total += l; }
      const period = 2600, f = reduceMotion ? 1 : (now % period) / period;
      let d = f * total, q = pts[0];
      for (const [a, b, l] of segs) { if (d <= l) { const t = l ? d / l : 0; q = [lerp(a[0], b[0], t), lerp(a[1], b[1], t)]; break; } d -= l; }
      const g = ctx.createRadialGradient(q[0], q[1], 0, q[0], q[1], 9);
      g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.35, 'rgba(180,210,255,0.8)'); g.addColorStop(1, 'rgba(158,196,255,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(q[0], q[1], 9, 0, Math.PI * 2); ctx.fill();
    }
    // camera marker (clamped to the frame when far away)
    let cp = P(x0); const inside = cp[1] < H - 6;
    if (!inside) cp = [cx, H - 8];
    ctx.fillStyle = col('--ink');
    ctx.beginPath(); ctx.moveTo(cp[0], cp[1] - 6); ctx.lineTo(cp[0] - 5, cp[1] + 3); ctx.lineTo(cp[0] + 5, cp[1] + 3); ctx.closePath(); ctx.fill();
    ctx.font = `10px ${col('--mono')}`; ctx.fillStyle = col('--ink-2');
    const tag = `you · ${r0.toFixed(0)} rs ↓`, label = inside ? 'you' : cp[0] + 9 + ctx.measureText(tag).width > W - 4 ? `${r0.toFixed(0)} rs ↓` : tag; ctx.fillText(label, cp[0] + 9, cp[1] + 3);
    if (1.5 * s > 18) {
      ctx.fillStyle = col('--ink-3'); ctx.textAlign = 'right';
      ctx.fillText('photon sphere', cx - 1.5 * s * 0.72 - 4, cy - 1.5 * s * 0.72 - 4);
      ctx.textAlign = 'left';
    }
    ctx.restore();
  },
};
$('inspClose').addEventListener('click', () => Inspector.close());

/* ───────────────────────── tour ───────────────────────── */
let lensSaved = 80;
const DIVE_YAW = 1.95;   // look sideways: the hole's shadow on one side, the shrinking window of sky on the other
function lensFx(u) {
  S.density = lensSaved * (1 - smooth(clamp(u / 0.12, 0, 1)) + smooth(clamp((u - 0.86) / 0.14, 0, 1)));
  if (u > 0.08 && u < 0.92) {
    const F = camFrame(), n = V.norm(F.pos), right = [Math.cos(cam.az), 0, -Math.sin(cam.az)];
    tourStar = V.add(V.mul(n, -30), V.mul(right, lerp(-9, 9, clamp((u - 0.1) / 0.8, 0, 1))));
  } else tourStar = null;
}
const SHOTS = [
  { dur: 9, from: { az: -0.3, el: 0.34, dist: 52, fov: 36, yaw: 0 }, to: { az: 0.45, el: 0.12, dist: 24, fov: 42, yaw: 0 }, cap: 'Every pixel here is a ray of light, traced backward through curved spacetime as you watch.' },
  { dur: 8, to: { az: 0.62, el: 0.028, dist: 20, fov: 44 }, cap: 'The disk is flat. Its far side looks folded up over the hole because gravity bends that light toward you.' },
  { dur: 10, to: { az: 0.74, el: 0.06, dist: 21, fov: 44 }, fx: (u) => { S.bend = 100 * (1 - smooth(clamp((u - 0.12) / 0.28, 0, 1)) + smooth(clamp((u - 0.62) / 0.28, 0, 1))); }, cap: 'Now light-bending is switched off, then back on. Without gravity you would see a plain flat ring.' },
  { dur: 9, to: { az: 0.9, el: 0.2, dist: 18, fov: 48 }, fx: (u) => { S.doppler = 100 * smooth(clamp((u - 0.15) / 0.4, 0, 1)); }, cap: 'The left side of the disk moves toward you at up to half the speed of light, so its light is beamed brighter and whiter. The right side dims and reddens.' },
  { dur: 9, to: { az: 1.15, el: 1.28, dist: 19, fov: 46 }, cap: 'From above, the thin ring hugging the shadow is light that circled the hole before escaping toward you.' },
  { dur: 12, to: { az: 1.2, el: 0.24, dist: 22, fov: 46 }, fx: lensFx, cap: 'With the disk dimmed, a star passes behind the hole. Its light splits into two images, then briefly forms a full ring.' },
  { dur: 13, move: 9, to: { az: 1.45, el: 0.09, dist: 1.3, fov: 80, yaw: DIVE_YAW }, cap: 'Hovering just outside the horizon, your clock runs at half speed and the rest of the universe crowds into a shrinking window of sky.' },
  { dur: 8, to: { az: 0.5, el: 0.13, dist: 24, fov: 42, yaw: 0 }, cap: 'Drag to orbit, scroll to move closer, and click any pixel to see the path its light took.' },
];
const Caption = {
  tm: 0,
  set(text) { const p = $('capText'); p.classList.add('out'); clearTimeout(this.tm); this.tm = setTimeout(() => { p.textContent = text; p.classList.remove('out'); }, 380); },
  out() { $('capText').classList.add('out'); },
};
const Tour = {
  active: false, i: -1, t: 0, saved: null,
  start() {
    if (this.active || phase !== 'run') return;
    Flight.cancel(); Inspector.close();
    this.saved = { bend: S.bend, doppler: S.doppler, density: S.density, star: S.star };
    lensSaved = S.density > 5 ? S.density : 80;
    S.star = false; this.active = true;
    document.body.classList.add('touring'); $('caption').hidden = false; $('hint').classList.add('gone');
    fade.v = 0; fade.to = 1; fade.rate = 0.8;
    this.i = -1; this.next();
  },
  next() {
    this.i++; this.t = 0;
    if (this.i >= SHOTS.length) { this.stop(); return; }
    const sh = SHOTS[this.i];
    // Every shot starts from full physics; a shot's own effect then animates one parameter.
    S.bend = 100; S.doppler = 100; S.density = lensSaved; tourStar = null;
    if (sh.from) { Object.assign(goal, sh.from); Object.assign(cam, sh.from); }
    Flight.go(sh.to, sh.move || sh.dur * 0.85);
    Caption.set(sh.cap);
  },
  update(dt) {
    if (!this.active) return;
    this.t += dt;
    const sh = SHOTS[this.i], u = clamp(this.t / sh.dur, 0, 1);
    if (sh.fx) sh.fx(u);
    $('capProg').style.width = `${((this.i + u) / SHOTS.length * 100).toFixed(1)}%`;
    if (sh.dur - this.t < 0.6 && this.i < SHOTS.length - 1) Caption.out();
    if (this.t >= sh.dur) this.next();
  },
  stop() {
    if (!this.active) return;
    this.active = false; Object.assign(S, this.saved); tourStar = null;
    Flight.cancel(); syncAll();
    document.body.classList.remove('touring'); $('caption').hidden = true;
    idleSince = performance.now();
  },
};
$('capExit').addEventListener('click', () => Tour.stop());

/* ───────────────────────── dive ───────────────────────── */
let diveReturn = null;
function toggleDive() {
  if (Tour.active) Tour.stop();
  if (goal.dist < 4) { Flight.go(diveReturn || HOME, 6); diveReturn = null; }
  else { diveReturn = { ...goal }; Flight.go({ dist: 1.3, el: 0.09, yaw: DIVE_YAW, fov: 80 }, reduceMotion ? 1.5 : 8); }
}

/* ───────────────────────── input ───────────────────────── */
const pointers = new Map();
let press = null, pinchD = 0;
function interacted() {
  idleSince = performance.now();
  $('hint').classList.add('gone');
}
canvas.addEventListener('pointerdown', (e) => {
  if (Tour.active) Tour.stop();
  Flight.cancel();
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, t: performance.now() });
  fling.az = fling.el = 0;
  if (pointers.size === 1) press = { x: e.clientX, y: e.clientY, t: performance.now(), moved: 0 };
  else { press = null; const [a, b] = [...pointers.values()]; pinchD = Math.hypot(a.x - b.x, a.y - b.y); }
  interacted();
});
canvas.addEventListener('pointermove', (e) => {
  const p = pointers.get(e.pointerId); if (!p) return;
  const now = performance.now(), dx = e.clientX - p.x, dy = e.clientY - p.y, dtp = Math.max(now - p.t, 8) / 1000;
  p.x = e.clientX; p.y = e.clientY; p.t = now;
  if (pointers.size === 1) {
    const k = 0.0052 * (cam.fov / 50);
    goal.az -= dx * k; goal.el = clamp(goal.el + dy * k, -1.52, 1.52);
    fling.az = lerp(fling.az, -dx * k / dtp, 0.5); fling.el = lerp(fling.el, dy * k / dtp, 0.5);
    if (press) press.moved += Math.abs(dx) + Math.abs(dy);
    if (!press || press.moved > 4) canvas.classList.add('dragging');
  } else if (pointers.size === 2) {
    const [a, b] = [...pointers.values()], d = Math.hypot(a.x - b.x, a.y - b.y);
    if (pinchD > 0) goal.dist = clamp(goal.dist * pinchD / Math.max(d, 1), 1.05, 160);
    pinchD = d;
  }
  interacted();
});
function endPointer(e) {
  const p = pointers.get(e.pointerId);
  if (!p) return;
  pointers.delete(e.pointerId);
  canvas.classList.remove('dragging');
  const now = performance.now();
  if (now - p.t > 90) fling.az = fling.el = 0;      // the pointer was resting before release: no throw
  if (press && pointers.size === 0 && press.moved < 6 && now - press.t < 600) {
    fling.az = fling.el = 0;
    Inspector.place(e.clientX, e.clientY);
  }
  if (pointers.size === 0) press = null;
  if (pointers.size < 2) pinchD = 0;
}
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (Tour.active) Tour.stop();
  Flight.cancel();
  const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
  goal.dist = clamp(goal.dist * Math.exp(dy * 0.0011), 1.05, 160);
  interacted();
}, { passive: false });

function setHidden(h) {
  $('hud').classList.toggle('off', h); $('showUI').hidden = !h;
  if (h) { $('hint').classList.add('gone'); }
}
function togglePanel(force) {
  const open = force !== undefined ? force : $('panel').hidden;
  $('panel').hidden = !open; $('btnPanel').setAttribute('aria-expanded', String(open));
  if (open) updateTelemetry();
}
$('btnTour').addEventListener('click', () => Tour.start());
$('btnDive').addEventListener('click', toggleDive);
$('btnSound').addEventListener('click', () => $('btnSound').setAttribute('aria-pressed', String(Sound.toggle())));
$('btnPanel').addEventListener('click', () => togglePanel());
$('btnHide').addEventListener('click', () => setHidden(true));
$('showUI').addEventListener('click', () => setHidden(false));
window.addEventListener('keydown', (e) => {
  if (e.target.closest && e.target.closest('input, textarea, select')) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === 'h') setHidden(!$('hud').classList.contains('off'));
  else if (k === 't') (Tour.active ? Tour.stop() : Tour.start());
  else if (k === 'd') toggleDive();
  else if (k === 'c') togglePanel();
  else if (k === 'r') { Tour.stop(); Flight.go(HOME, 2.2); }
  else if (k === 'escape') { if (Tour.active) Tour.stop(); else if (Inspector.open) Inspector.close(); else if (!$('panel').hidden) togglePanel(false); }
  else return;
  interacted();
});
window.addEventListener('resize', () => { if (Inspector.open) Inspector.positionProbe(); });

/* ───────────────────────── views by link (#edge-on, #top-down, #dive, #tour, #companion) ───────────────────────── */
function applyHash() {
  const h = location.hash.slice(1);
  if (phase !== 'run' || !h) return;
  if (h === 'tour') Tour.start();
  else if (h === 'edge-on') Flight.go({ az: 0.62, el: 0.028, dist: 20, fov: 44, yaw: 0 }, 2.5);
  else if (h === 'top-down') Flight.go({ az: 1.0, el: 1.3, dist: 19, fov: 46, yaw: 0 }, 2.5);
  else if (h === 'dive') { diveReturn = { ...HOME }; Flight.go({ dist: 1.3, el: 0.09, yaw: DIVE_YAW, fov: 80 }, 6); }
  else if (h === 'companion') { set('star', true); Flight.go({ az: 2.0, el: 0.2, dist: 30, fov: 50, yaw: 0 }, 2.5); }
}
window.addEventListener('hashchange', applyHash);

/* ───────────────────────── boot ───────────────────────── */
if (matchMedia('(pointer: coarse)').matches) $('hint').textContent = 'Drag to orbit · Pinch to zoom · Tap any pixel to trace its light';
function onReady() {
  fade.v = 0; fade.to = 1; fade.rate = 0.55;
  if (!location.hash || location.hash === '#') Flight.go(HOME, reduceMotion ? 0.01 : 5.5);
  applyHash();
  setTimeout(() => $('hint').classList.add('gone'), 14000);
  window.observatory.ready = true;
}
canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); phase = 'lost'; $('loading').classList.remove('done'); $('loadingText').textContent = 'Graphics context lost. Restoring…'; }, false);
canvas.addEventListener('webglcontextrestored', () => { if (initGL()) { $('loadingText').textContent = 'Compiling the ray tracer…'; requestAnimationFrame(frame); } }, false);

function start() {
  updateYref();
  cam.fov = goal.fov = S.fov;
  buildControls(); syncAll(); updateTelemetry();
  if (!initGL()) return;
  requestAnimationFrame((t) => { last = t; frame(t); });
}
// Console handle for tinkering and for scripted screenshots.
window.observatory = { S, cam, goal, set, Tour, Inspector, Physics, perf, get phase() { return phase; }, ready: false, view(h) { location.hash = h; } };
start();
