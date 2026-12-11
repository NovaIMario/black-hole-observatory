// Ambient drone built with Web Audio. Its pitch follows the gravitational blueshift as the camera descends.
export const Sound = {
  ctx: null, on: false, voices: [], master: null, rumble: null,
  build() {
    const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return false;
    const ctx = this.ctx = new AC();
    const master = this.master = ctx.createGain(); master.gain.value = 0;
    const comp = ctx.createDynamicsCompressor(); master.connect(comp); comp.connect(ctx.destination);
    const len = Math.floor(ctx.sampleRate * 5), ir = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) { const d = ir.getChannelData(ch); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.6); }
    const conv = ctx.createConvolver(); conv.buffer = ir;
    const wet = ctx.createGain(); wet.gain.value = 0.75; conv.connect(wet); wet.connect(master);
    const dry = ctx.createGain(); dry.gain.value = 0.4; dry.connect(master);
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 520; lp.Q.value = 0.8; lp.connect(dry); lp.connect(conv);
    const base = [55, 82.41, 110, 164.81, 246.94];
    const amps = [0.08, 0.055, 0.045, 0.03, 0.018];
    this.voices = base.map((f, i) => {
      const g = ctx.createGain(); g.gain.value = amps[i]; g.connect(lp);
      const oscs = [0, 1].map((j) => { const o = ctx.createOscillator(); o.type = i < 2 ? 'sawtooth' : 'sine'; o.frequency.value = f; o.detune.value = j ? 7 + i * 2 : -4; o.connect(g); o.start(); return o; });
      return { f, oscs };
    });
    const lfo = ctx.createOscillator(); lfo.frequency.value = 0.045; const lg = ctx.createGain(); lg.gain.value = 180; lfo.connect(lg); lg.connect(lp.frequency); lfo.start();
    const nb = ctx.createBuffer(1, ctx.sampleRate * 4, ctx.sampleRate), nd = nb.getChannelData(0);
    let b = 0; for (let i = 0; i < nd.length; i++) { b = (b + 0.02 * (Math.random() * 2 - 1)) / 1.02; nd[i] = b * 3.5; }
    const ns = ctx.createBufferSource(); ns.buffer = nb; ns.loop = true;
    const nf = ctx.createBiquadFilter(); nf.type = 'lowpass'; nf.frequency.value = 110;
    this.rumble = ctx.createGain(); this.rumble.gain.value = 0;
    ns.connect(nf); nf.connect(this.rumble); this.rumble.connect(master); ns.start();
    return true;
  },
  // Returns whether sound is now on.
  toggle() {
    if (!this.ctx && !this.build()) return false;
    this.on = !this.on;
    const t = this.ctx.currentTime;
    if (this.on) { this.ctx.resume(); this.master.gain.setTargetAtTime(0.55, t, 0.9); }
    else this.master.gain.setTargetAtTime(0, t, 0.3);
    return this.on;
  },
  update(r) {
    if (!this.on || !this.ctx) return;
    const t = this.ctx.currentTime;
    if (t - (this.lastT || 0) < 0.1) return;
    this.lastT = t;
    const blue = Math.min(Math.sqrt((1 - 1 / 24) / Math.max(1 - 1 / r, 0.02)), 2.6);
    for (const v of this.voices) for (const o of v.oscs) o.frequency.setTargetAtTime(v.f * blue, t, 0.35);
    this.rumble.gain.setTargetAtTime(Math.min(0.9, 2.4 / Math.pow(r, 1.25)), t, 0.4);
  },
};
