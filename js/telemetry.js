// Real-world numbers for a camera hovering at r (in Schwarzschild radii, rs) above a black hole.
export const RS_KM_PER_MSUN = 2.9532;            // Schwarzschild radius 2GM/c² of one solar mass, in km
export const B_CRIT = 3 * Math.sqrt(3) / 2;      // critical impact parameter of light, in rs
const C2 = 8.98755e16, G0 = 9.80665, C_KMS = 299792.458;

export function readings(r, msun) {
  const rsKm = RS_KM_PER_MSUN * msun, rsM = rsKm * 1000;
  const lapse = Math.sqrt(Math.max(1 - 1 / r, 0));          // clock rate here relative to far away
  // Edge of the shadow seen while hovering (Synge 1966): sin α = B_CRIT · lapse / r, past 90° inside 1.5 rs.
  let edge = Math.asin(Math.min(1, B_CRIT / r * lapse)) * 180 / Math.PI;
  if (r < 1.5) edge = 180 - edge;
  // Stretch across a 2 m body pointing at the hole: Δa = 2GM·L / R³.
  const tidalG = 2 * C2 / (r * r * r * rsM * rsM) / G0;
  return {
    distKm: r * rsKm,
    clock: 1 / lapse,                                                  // hours outside per hour here
    thrustG: C2 / (2 * rsM * r * r * Math.max(lapse, 1e-6)) / G0,      // proper acceleration needed to hover
    tidalG,
    tidal: tidalG < 0.01 ? 'unnoticeable' : tidalG < 3 ? 'you feel it' : tidalG < 30 ? 'dangerous' : 'spaghettified',
    shadowDeg: 2 * edge,
    lightCrossing: rsKm / C_KMS,                                       // seconds for light to cross one rs
  };
}

const SUP = { '-': '⁻', 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹' };
export function sci(x, sig = 2) {
  if (!isFinite(x)) return '∞';
  if (x === 0) return '0';
  const e = Math.floor(Math.log10(Math.abs(x)));
  if (e >= -2 && e < 5) return Number(x.toPrecision(Math.max(sig, e + 1))).toLocaleString('en-US', { maximumFractionDigits: Math.max(0, sig - 1 - e) });
  const m = x / Math.pow(10, e);
  return `${m.toFixed(sig - 1)} × 10${String(e).split('').map((c) => SUP[c]).join('')}`;
}
export function fmtLength(km) {
  if (km < 1e7) return `${sci(km, 3)} km`;
  const au = km / 1.495979e8;
  if (au < 2e4) return `${sci(au, 3)} AU`;
  return `${sci(km / 9.4607e12, 3)} light-years`;
}
export function fmtTime(s) {
  if (s < 1e-3) return `${sci(s * 1e6, 2)} µs`;
  if (s < 1) return `${sci(s * 1e3, 2)} ms`;
  if (s < 120) return `${sci(s, 2)} s`;
  if (s < 7200) return `${sci(s / 60, 2)} min`;
  if (s < 172800) return `${sci(s / 3600, 2)} h`;
  return `${sci(s / 86400, 2)} days`;
}
