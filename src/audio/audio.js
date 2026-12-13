// =====================================================================================
// MODEL COLLAPSE - procedural WebAudio sound engine + adaptive procedural music.
//
// Everything is synthesized in code: there are no audio assets.
//   * one-shots / loops : pre-rendered into Float32Arrays by direct sample math (prewarm),
//                         played back as AudioBufferSourceNode -> gain -> [lowpass] -> panner -> buses
//   * music             : real-time lookahead scheduler driving a small persistent synth graph
//
// Plain ES module, no imports, nothing touches AudioContext before audio.init().
// =====================================================================================

// -------------------------------------------------------------------------------------
// 1. DSP toolkit (offline sample math)
// -------------------------------------------------------------------------------------
let SR = 44100;                       // generation sample rate (context rate when known)
const TAU = 6.283185307179586;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);
const N = (sec) => Math.max(1, Math.round(sec * SR));
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);

function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

// Seeded PRNG (mulberry32) with a few convenience helpers.
function RNG(seed) {
  let a = (seed >>> 0) || 1;
  const f = () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    f,                                              // [0,1)
    s: () => f() * 2 - 1,                           // [-1,1)
    r: (lo, hi) => lo + (hi - lo) * f(),            // uniform range
    x: (lo, hi) => lo * Math.pow(hi / lo, f()),     // log-uniform range
    i: (n) => (f() * n) | 0,                        // int [0,n)
    seed: () => (f() * 4294967296) >>> 0,           // seed for white()
  };
}

// White noise in [-1,1) (fast LCG, seed is hashed first so nearby seeds decorrelate).
function white(len, seed) {
  const x = new Float32Array(len);
  let s = Math.imul((seed >>> 0) ^ 0x9E3779B9, 0x85EBCA6B) | 0;
  s ^= s >>> 13; s = Math.imul(s, 0xC2B2AE35) | 0; s ^= s >>> 16; s |= 1;
  for (let i = 0; i < len; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) | 0;
    x[i] = s * 4.656612873077393e-10;
  }
  return x;
}

// One-pole filters (in place).
function lp1(x, fc) {
  const a = 1 - Math.exp(-TAU * Math.min(fc, SR * 0.49) / SR);
  let y = 0;
  for (let i = 0, n = x.length; i < n; i++) { y += a * (x[i] - y); x[i] = y; }
  return x;
}
function hp1(x, fc) {
  const a = 1 - Math.exp(-TAU * fc / SR);
  let y = 0;
  for (let i = 0, n = x.length; i < n; i++) { y += a * (x[i] - y); x[i] -= y; }
  return x;
}

// State-variable filter (TPT form, stable under modulation), in place.
// type: 0 lowpass, 1 bandpass (unity peak gain), 2 highpass.
// f0 may be a number (optionally sweeping exponentially to f1 over the buffer, bent by `shape`)
// or a function p -> Hz with p in [0,1).
function svf(x, type, f0, f1, q, shape) {
  const len = x.length, k = 1 / (q || 0.707), ny = SR * 0.45;
  const fn = typeof f0 === 'function' ? f0 : null;
  const sweep = !fn && f1 !== undefined && f1 !== f0;
  const ratio = sweep ? f1 / f0 : 1;
  let ic1 = 0, ic2 = 0, g = 0, a1 = 0, a2 = 0, a3 = 0;
  for (let i = 0; i < len; i++) {
    if ((i & 15) === 0 && (i === 0 || fn || sweep)) {
      let p = i / len, f;
      if (fn) f = fn(p);
      else if (sweep) { if (shape) p = Math.pow(p, shape); f = f0 * Math.pow(ratio, p); }
      else f = f0;
      f = f < 10 ? 10 : f > ny ? ny : f;
      g = Math.tan(Math.PI * f / SR);
      a1 = 1 / (1 + g * (g + k)); a2 = g * a1; a3 = g * a2;
    }
    const v0 = x[i], v3 = v0 - ic2;
    const v1 = a1 * ic1 + a2 * v3, v2 = ic2 + a2 * ic1 + a3 * v3;
    ic1 = 2 * v1 - ic1; ic2 = 2 * v2 - ic2;
    x[i] = type === 0 ? v2 : type === 1 ? k * v1 : v0 - k * v1 - v2;
  }
  return x;
}

// Piecewise-linear breakpoint envelope, pts = [t0,v0, t1,v1, ...] in seconds (in place).
function envPts(x, pts) {
  const n = x.length, m = pts.length >> 1;
  let seg = 0, tA = pts[0] * SR, vA = pts[1], tB = tA, vB = vA;
  if (m > 1) { tB = pts[2] * SR; vB = pts[3]; }
  for (let i = 0; i < n; i++) {
    while (i >= tB && seg < m - 2) { seg++; tA = tB; vA = vB; tB = pts[seg * 2 + 2] * SR; vB = pts[seg * 2 + 3]; }
    let v;
    if (i <= tA) v = vA; else if (i >= tB) v = vB; else v = vA + (vB - vA) * (i - tA) / (tB - tA);
    x[i] *= v;
  }
  return x;
}

function polyBlep(t, dt) {
  if (t < dt) { t /= dt; return t + t - t * t - 1; }
  if (t > 1 - dt) { t = (t - 1) / dt; return t * t + t + t + 1; }
  return 0;
}

// Oscillator burst with built-in attack / exponential decay / release envelope.
//   f0: Hz or function t(sec) -> Hz.   f1: glide target (exponential glide over the whole
//   duration, or exponential approach with time constant o.pt).
//   o: { a, tau, rel, wave (0 sine,1 tri,2 pulse,3 saw), pw, pt, fm, fmi, fmtau, vib, vibd, env }
function osc(dur, f0, f1, o) {
  o = o || {};
  const len = N(dur), x = new Float32Array(len);
  const fn = typeof f0 === 'function' ? f0 : null;
  const a = Math.max(1, (o.a === undefined ? 0.003 : o.a) * SR);
  const rel = Math.max(1, Math.min(len * 0.5, (o.rel === undefined ? 0.008 : o.rel) * SR));
  const dec = o.tau ? Math.exp(-1 / (o.tau * SR)) : 1;
  const wave = o.wave | 0, pw = o.pw || 0.5;
  const fEnd = f1 === undefined || fn ? (fn ? 0 : f0) : f1;
  const pdec = o.pt ? Math.exp(-1 / (o.pt * SR)) : 0;
  const ratio = !fn && !o.pt ? Math.pow(fEnd / f0, 1 / len) : 1;
  const fmR = o.fm || 0, fmI = (o.fmi || 0) / TAU, fmDec = o.fmtau ? Math.exp(-1 / (o.fmtau * SR)) : 1;
  const vib = o.vib ? TAU * o.vib / SR : 0, vibD = o.vibd || 0;
  const ny = SR * 0.45;
  let f = fn ? 0 : f0, df = fn ? 0 : f0 - fEnd, ph = 0, mph = 0, e = 1, fmE = 1;
  for (let i = 0; i < len; i++) {
    let fr;
    if (fn) fr = fn(i / SR);
    else if (pdec) { fr = fEnd + df; df *= pdec; }
    else { fr = f; f *= ratio; }
    if (vib) fr *= 1 + vibD * Math.sin(vib * i);
    if (fr > ny) fr = ny;
    const dt = fr / SR;
    ph += dt;
    let p = ph;
    if (fmR) { mph += dt * fmR; p += fmI * fmE * Math.sin(TAU * mph); fmE *= fmDec; }
    p -= Math.floor(p);
    let s;
    if (wave === 0) s = Math.sin(TAU * p);
    else if (wave === 1) s = 4 * Math.abs(p - 0.5) - 1;
    else if (wave === 2) {
      let p2 = p + 1 - pw; p2 -= Math.floor(p2);
      s = (p < pw ? 1 : -1) + polyBlep(p, dt) - polyBlep(p2, dt) - (2 * pw - 1);
    } else s = 2 * p - 1 - polyBlep(p, dt);
    let g = e; e *= dec;
    if (i < a) g *= i / a;
    if (i > len - rel) g *= (len - i) / rel;
    x[i] = s * g;
  }
  if (o.env) envPts(x, o.env);
  return x;
}

// Filtered noise burst with the same envelope options as osc().
//   o: { type, f0, f1, q, shape, lp, hp, a, tau, rel, env, fc (nominal Hz when f0 is a function) }
// Level is compensated for the filter bandwidth so `amp` behaves the same for any cutoff.
function noise(dur, seed, o) {
  o = o || {};
  const len = N(dur), x = white(len, seed);
  let comp = 1;
  if (o.f0) {
    const type = o.type | 0, ny = SR * 0.5;
    svf(x, type, o.f0, o.f1, o.q, o.shape);
    const fa = typeof o.f0 === 'function' ? (o.fc || 800) : (o.f1 ? Math.sqrt(o.f0 * o.f1) : o.f0);
    const bw = type === 0 ? fa : type === 1 ? 1.57 * fa / (o.q || 0.707) : Math.max(500, ny - fa);
    comp = clamp(Math.sqrt(ny / bw), 1, 14);
  }
  if (o.lp) lp1(x, o.lp);
  if (o.hp) hp1(x, o.hp);
  const a = Math.max(1, (o.a === undefined ? 0.001 : o.a) * SR);
  const rel = Math.max(1, Math.min(len * 0.5, (o.rel === undefined ? 0.008 : o.rel) * SR));
  const dec = o.tau ? Math.exp(-1 / (o.tau * SR)) : 1;
  let e = comp;
  for (let i = 0; i < len; i++) {
    let g = e; e *= dec;
    if (i < a) g *= i / a;
    if (i > len - rel) g *= (len - i) / rel;
    x[i] *= g;
  }
  if (o.env) envPts(x, o.env);
  return x;
}

// dst[at..] += src * gain
function add(dst, src, at, gain) {
  const i0 = Math.max(0, Math.round((at || 0) * SR)), n = Math.min(src.length, dst.length - i0);
  if (gain === undefined) gain = 1;
  for (let i = 0; i < n; i++) dst[i0 + i] += src[i] * gain;
  return dst;
}
const tone = (dst, at, dur, f0, f1, amp, o) => add(dst, osc(dur, f0, f1, o), at, amp);
const nz = (dst, at, dur, amp, seed, o) => add(dst, noise(dur, seed, o), at, amp);

// Modal synthesis: a bank of exponentially decaying sines [freq, gain, tau] (bells, metal, glass).
function modal(dst, at, amp, parts, maxDur) {
  const i0 = Math.max(0, Math.round(at * SR));
  for (let k = 0; k < parts.length; k++) {
    const f = parts[k][0], g = parts[k][1] * amp, tau = parts[k][2];
    if (f > SR * 0.45 || f < 10) continue;
    const len = Math.min(N(Math.min(maxDur || 99, tau * 7)), dst.length - i0);
    if (len <= 2) continue;
    const w = TAU * f / SR, r = Math.exp(-1 / (tau * SR)), c = 2 * r * Math.cos(w), r2 = r * r;
    const fade = Math.min(len >> 1, N(0.004));
    let y1 = r * Math.sin(w), y2 = 0;
    for (let i = 1; i < len; i++) {
      dst[i0 + i] += (i > len - fade ? y1 * (len - i) / fade : y1) * g;
      const y = c * y1 - r2 * y2; y2 = y1; y1 = y;
    }
  }
  return dst;
}

// Soft saturation: tanh-like (Pade approximant), normalised so that small signals keep ~unity gain/drive.
function tanhA(v) {
  if (v > 3) return 1; if (v < -3) return -1;
  const v2 = v * v; return v * (27 + v2) / (27 + 9 * v2);
}
function sat(x, drive) {
  for (let i = 0, n = x.length; i < n; i++) x[i] = tanhA(x[i] * drive);
  return x;
}

// Bit crusher: sample & hold decimation + quantisation.
function crush(x, hold, levels) {
  let h = 0;
  for (let i = 0, n = x.length; i < n; i++) {
    if (i % hold === 0) h = Math.round(x[i] * levels) / levels;
    x[i] = h;
  }
  return x;
}

// Finalise a one-shot: optional DC blocker, short raised-cosine fades (first & last sample = 0), peak normalise.
function fades(x, fi, fo) {
  const n = x.length;
  const a = Math.min(n >> 1, Math.max(8, Math.round((fi || 0.0008) * SR)));
  const b = Math.min(n >> 1, Math.max(32, Math.round((fo || 0.012) * SR)));
  for (let i = 0; i < a; i++) x[i] *= 0.5 - 0.5 * Math.cos(Math.PI * i / a);
  for (let i = 0; i < b; i++) x[n - 1 - i] *= 0.5 - 0.5 * Math.cos(Math.PI * i / b);
  return x;
}
function peakOf(x) {
  let m = 0;
  for (let i = 0, n = x.length; i < n; i++) { const v = x[i] < 0 ? -x[i] : x[i]; if (v > m) m = v; }
  return m;
}
function scale(x, g) { for (let i = 0, n = x.length; i < n; i++) x[i] *= g; return x; }
function fin(x, peak, fi, fo, hp) {
  if (hp) hp1(x, hp);
  fades(x, fi, fo);
  const m = peakOf(x);
  if (m > 1e-9) scale(x, (peak || 0.9) / m);
  return x;
}

// Mono-compatible pseudo stereo (complementary comb on everything above `hpf`): returns [L, R].
function widen(x, ms, amt, hpf) {
  const n = x.length, d = Math.max(1, Math.round(ms * 0.001 * SR));
  const side = new Float32Array(n), L = new Float32Array(n), Rr = new Float32Array(n);
  for (let i = d; i < n; i++) side[i] = x[i - d];
  hp1(side, hpf || 250);
  for (let i = 0; i < n; i++) { const s = side[i] * amt; L[i] = x[i] + s; Rr[i] = x[i] - s; }
  return [L, Rr];
}
function finS(lr, peak, fi, fo) {
  fades(lr[0], fi, fo); fades(lr[1], fi, fo);
  const m = Math.max(peakOf(lr[0]), peakOf(lr[1]));
  if (m > 1e-9) { scale(lr[0], (peak || 0.9) / m); scale(lr[1], (peak || 0.9) / m); }
  return lr;
}

// Seamless loop: `x` must be `xf` seconds longer than the wanted loop; the tail is crossfaded
// (equal power) into the head so the wrap point is continuous.
function mkLoop(x, loopSec, xf) {
  const n = N(loopSec), m = Math.min(N(xf), x.length - n), out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = x[i];
  for (let i = 0; i < m; i++) {
    const p = i / m, a = Math.sin(p * Math.PI * 0.5), b = Math.cos(p * Math.PI * 0.5);
    out[i] = x[i] * a + x[n + i] * b;
  }
  return out;
}

// Many tiny impact grains (rubble, gravel, shards) scattered between t0..t1.
//   o: { fLo, fHi, dLo, dHi, amp, bias (time exponent, >1 = early), fall (0..1 amplitude fall-off), q, thud }
function grains(dst, R, count, t0, t1, o) {
  for (let k = 0; k < count; k++) {
    const p = Math.pow(R.f(), o.bias || 1), t = t0 + (t1 - t0) * p;
    const d = R.r(o.dLo || 0.004, o.dHi || 0.02), f = R.x(o.fLo, o.fHi);
    const amp = (o.amp || 1) * R.r(0.25, 1) * (1 - p * (o.fall || 0));
    nz(dst, t, d * 5, amp, R.seed(), { type: 1, f0: f, q: o.q || R.r(1, 3), tau: d, a: 0.0006 });
    if (o.thud && R.f() < o.thud) tone(dst, t, 0.09, R.r(150, 260), 80, amp * 0.8, { tau: 0.025, pt: 0.02, a: 0.001 });
  }
}

// Small metallic click / clack (weapon mechanics, latches, locks).
function mech(dst, at, amp, R, pitch, ring) {
  const p = pitch || 1, rg = ring || 1;
  nz(dst, at, 0.03, amp * 0.9, R.seed(), { type: 2, f0: 1800 * p, q: 0.8, tau: 0.004, a: 0.0004 });
  nz(dst, at, 0.05, amp * 0.5, R.seed(), { type: 1, f0: 900 * p, q: 1.2, tau: 0.009, a: 0.0005 });
  modal(dst, at, amp * 0.5, [
    [1150 * p * R.r(0.95, 1.05), 1.0, 0.014 * rg], [1930 * p * R.r(0.95, 1.05), 0.7, 0.011 * rg],
    [3170 * p * R.r(0.95, 1.05), 0.45, 0.008 * rg], [4480 * p * R.r(0.95, 1.05), 0.25, 0.006 * rg],
  ]);
  tone(dst, at, 0.05, 210 * p, 120 * p, amp * 0.45, { tau: 0.012, pt: 0.01, a: 0.001 });
}

// Slow random modulator (RMS ~0.4, mostly inside +-1) for rolling / grinding amplitude movement.
function wobble(len, seed, hz) {
  const x = lp1(lp1(white(len, seed), hz), hz);
  let s = 0;
  for (let i = 0; i < len; i++) s += x[i] * x[i];
  return scale(x, 0.4 / Math.sqrt(s / len + 1e-12));
}

// -------------------------------------------------------------------------------------
// 2. One-shot sound definitions
//    meta: n variations, g base gain, ref reference distance (m), roll rolloff, rev reverb send,
//          max voices, iv min re-trigger interval (s), prop propagation delay, pv pitch variance,
//          prio voice-stealing priority, lock = playbackRate follows the game time scale exactly.
//    gen(v, R) -> Float32Array (mono) or [L, R]
// -------------------------------------------------------------------------------------
const SOUNDS = {};
function def(name, meta, gen) { meta.name = name; meta.gen = gen; SOUNDS[name] = meta; }

// ---- weapons / player ----------------------------------------------------------------
def('rifle', { n: 4, g: 0.85, ref: 18, rev: 0.36, max: 8, iv: 0.03, prio: 2 }, (v, R) => {
  const x = new Float32Array(N(0.35));
  const fc = [1700, 2100, 1500, 1900][v] * R.r(0.96, 1.04);
  nz(x, 0, 0.012, 1.2, R.seed(), { type: 2, f0: 2500, q: 0.7, tau: 0.002, a: 0.0002 });           // transient click
  nz(x, 0, 0.14, 1.3, R.seed(), { type: 1, f0: fc, q: 0.7, tau: 0.02, a: 0.0003 });                 // mid crack
  nz(x, 0, 0.1, 0.7, R.seed(), { type: 1, f0: 3300 + v * 150, q: 0.8, tau: 0.011, a: 0.0003 });     // upper crack
  nz(x, 0, 0.18, 0.9, R.seed(), { type: 1, f0: 520, f1: 260, q: 0.8, tau: 0.035, a: 0.0005 });      // low-mid bark
  tone(x, 0, 0.13, 165 + v * 6, 60, 0.9, { pt: 0.02, tau: 0.035, a: 0.0008 });                      // thump
  sat(x, 1.6);
  nz(x, 0.004, 0.34, 0.3, R.seed(), { type: 1, f0: 1200, f1: 600, q: 0.5, tau: 0.08, a: 0.004 });  // noisy tail
  modal(x, 0.03 + v * 0.002, 0.05, [[2900 * R.r(0.9, 1.1), 1, 0.012], [4300, 0.5, 0.008]]);         // action tick
  lp1(x, 9500);
  return fin(x, 0.9, 0.0003, 0.03);
});

def('rocket_fire', { n: 1, g: 0.9, ref: 22, rev: 0.3, max: 3, iv: 0.05, prio: 2 }, (v, R) => {
  const x = new Float32Array(N(0.7));
  tone(x, 0, 0.4, 135, 52, 1.3, { pt: 0.05, tau: 0.11, a: 0.002 });                                 // thoomp
  nz(x, 0, 0.2, 0.8, R.seed(), { type: 0, f0: 500, f1: 150, tau: 0.05, a: 0.001 });
  nz(x, 0, 0.03, 0.5, R.seed(), { type: 1, f0: 1800, q: 0.7, tau: 0.006 });
  sat(x, 1.6);
  nz(x, 0.01, 0.69, 0.55, R.seed(), {                                                               // rushing whoosh
    type: 1, f0: (p) => 500 + 2600 * Math.pow(p, 0.6), fc: 1500, q: 1.1, env: [0, 0, 0.07, 1, 0.3, 0.5, 0.69, 0],
  });
  nz(x, 0.01, 0.5, 0.14, R.seed(), { type: 2, f0: 3500, q: 0.7, env: [0, 0, 0.05, 1, 0.5, 0] });
  lp1(x, 9000);
  return fin(x, 0.9, 0.0006, 0.04);
});

def('reload', { n: 1, g: 0.5, ref: 8, rev: 0.12, max: 2, iv: 0.1 }, (v, R) => {
  const x = new Float32Array(N(0.6));
  mech(x, 0.02, 0.8, R, 1.25, 1.2);                                                                 // mag release
  nz(x, 0.04, 0.12, 0.12, R.seed(), { type: 1, f0: 2600, f1: 1700, q: 2, env: [0, 0, 0.02, 1, 0.12, 0] });
  mech(x, 0.3, 1.0, R, 0.8, 1.6);                                                                   // mag in
  tone(x, 0.3, 0.07, 170, 90, 0.5, { tau: 0.02, pt: 0.012 });
  mech(x, 0.455, 0.75, R, 1.5, 1.0);                                                                // bolt back
  mech(x, 0.5, 1.0, R, 1.1, 1.8);                                                                   // bolt forward
  lp1(x, 8000);
  return fin(x, 0.9, 0.0005, 0.03);
});

def('weapon_switch', { n: 1, g: 0.42, ref: 8, rev: 0.1, max: 2, iv: 0.06 }, (v, R) => {
  const x = new Float32Array(N(0.2));
  mech(x, 0.008, 0.7, R, 1.35, 1.0);
  mech(x, 0.085, 1.0, R, 0.95, 1.7);
  lp1(x, 8000);
  return fin(x, 0.9, 0.0005, 0.03);
});

def('bullet_hit', { n: 3, g: 0.5, ref: 10, rev: 0.2, max: 6, iv: 0.025 }, (v, R) => {
  const x = new Float32Array(N(0.2));
  nz(x, 0, 0.05, 1.0, R.seed(), { type: 1, f0: 2300 + v * 500, q: 0.7, tau: 0.007, a: 0.0003 });
  nz(x, 0, 0.06, 0.6, R.seed(), { type: 0, f0: 900, q: 0.7, tau: 0.012 });
  tone(x, 0, 0.07, 230, 95, 0.6, { pt: 0.012, tau: 0.02, a: 0.0006 });
  grains(x, R, 9 + v * 2, 0.012, 0.17, { fLo: 1400, fHi: 5200, dLo: 0.002, dHi: 0.007, amp: 0.4, bias: 1.4, fall: 0.8 });
  lp1(x, 9000);
  return fin(x, 0.9, 0.0003, 0.02);
});

def('bullet_metal', { n: 3, g: 0.45, ref: 10, rev: 0.22, max: 6, iv: 0.025 }, (v, R) => {
  const x = new Float32Array(N(0.25));
  const f = [1650, 2150, 1380][v] * R.r(0.97, 1.03);
  nz(x, 0, 0.02, 0.8, R.seed(), { type: 2, f0: 3000, q: 0.7, tau: 0.003, a: 0.0003 });
  modal(x, 0, 0.5, [[f, 1, 0.05], [f * 1.47, 0.6, 0.04], [f * 2.09, 0.5, 0.03], [f * 2.56, 0.3, 0.022], [f * 3.4, 0.18, 0.015]]);
  tone(x, 0, 0.05, 320, 160, 0.4, { pt: 0.01, tau: 0.012, a: 0.0006 });
  return fin(x, 0.9, 0.0003, 0.03);
});

def('ricochet', { n: 2, g: 0.36, ref: 12, rev: 0.3, max: 3, iv: 0.06 }, (v, R) => {
  const x = new Float32Array(N(0.4));
  const fA = v ? 2600 : 3000, fB = v ? 950 : 700;
  nz(x, 0, 0.02, 0.6, R.seed(), { type: 1, f0: 3000, q: 0.8, tau: 0.004, a: 0.0003 });
  tone(x, 0.004, 0.39, fA, fB, 0.8, { tau: 0.13, a: 0.004, vib: v ? 31 : 43, vibd: 0.035, fm: 2.01, fmi: 0.6, fmtau: 0.1 });
  nz(x, 0.004, 0.39, 0.3, R.seed(), { type: 1, f0: fA, f1: fB, q: 9, tau: 0.14, a: 0.004 });
  lp1(x, 6500);
  return fin(x, 0.9, 0.0004, 0.05);
});

def('hitmarker', { n: 1, g: 0.45, rev: 0, max: 4, iv: 0.03, pv: 0.015 }, (v, R) => {
  const x = new Float32Array(N(0.06));
  tone(x, 0, 0.03, 1900, 1750, 1, { wave: 1, tau: 0.007, a: 0.0006 });
  tone(x, 0.021, 0.038, 1330, 1240, 0.9, { wave: 1, tau: 0.009, a: 0.0006 });
  nz(x, 0, 0.006, 0.25, R.seed(), { type: 1, f0: 3200, q: 1, tau: 0.0015 });
  lp1(x, 7000);
  return fin(x, 0.9, 0.0004, 0.01);
});

def('footstep', { n: 4, g: 0.16, ref: 6, rev: 0.1, max: 4, iv: 0.06 }, (v, R) => {
  const x = new Float32Array(N(0.09));
  nz(x, 0, 0.08, 1, R.seed(), { type: 0, f0: 950 - v * 90, f1: 300, q: 0.7, tau: 0.013, a: 0.002 });
  tone(x, 0, 0.07, 115 + v * 8, 68, 0.6, { pt: 0.015, tau: 0.018, a: 0.002 });
  nz(x, 0.007, 0.075, 0.13, R.seed(), { type: 1, f0: 2300 + v * 300, q: 0.8, tau: 0.02, a: 0.004 });
  return fin(x, 0.9, 0.002, 0.02);
});

def('jump', { n: 1, g: 0.2, ref: 6, rev: 0.08, max: 2, iv: 0.08 }, (v, R) => {
  const x = new Float32Array(N(0.15));
  nz(x, 0, 0.15, 1, R.seed(), { type: 1, f0: 450, f1: 1500, q: 1.0, env: [0, 0, 0.045, 1, 0.15, 0] });
  nz(x, 0, 0.1, 0.25, R.seed(), { type: 0, f0: 300, tau: 0.03, a: 0.01 });
  return fin(x, 0.9, 0.004, 0.03);
});

def('land', { n: 1, g: 0.34, ref: 7, rev: 0.12, max: 2, iv: 0.08 }, (v, R) => {
  const x = new Float32Array(N(0.2));
  tone(x, 0, 0.18, 125, 48, 1.1, { pt: 0.03, tau: 0.045, a: 0.0015 });
  nz(x, 0, 0.12, 0.7, R.seed(), { type: 0, f0: 600, f1: 200, tau: 0.025, a: 0.001 });
  nz(x, 0.01, 0.18, 0.1, R.seed(), { type: 1, f0: 2000, q: 0.8, tau: 0.04, a: 0.005 });
  return fin(x, 0.9, 0.001, 0.03);
});

// ---- explosions / destruction ---------------------------------------------------------
def('explosion_small', { n: 3, g: 0.95, ref: 45, rev: 0.4, max: 4, iv: 0.05, prop: 1, prio: 3 }, (v, R) => {
  const x = new Float32Array(N(1.4));
  const k = [1, 0.9, 1.12][v];
  nz(x, 0, 0.015, 1.2, R.seed(), { type: 2, f0: 2200, q: 0.7, tau: 0.002, a: 0.0002 });            // crack
  nz(x, 0, 0.16, 1.2, R.seed(), { type: 1, f0: 1900 * k, f1: 800, q: 0.7, tau: 0.02, a: 0.0004 });
  tone(x, 0, 0.9, 150 * k, 50, 1.2, { pt: 0.05, tau: 0.17, a: 0.001 });                             // boom
  tone(x, 0, 0.5, 270 * k, 95, 0.6, { pt: 0.035, tau: 0.08, a: 0.001 });                            // punch
  nz(x, 0, 0.9, 1.2, R.seed(), { type: 0, f0: 1500, f1: 200, q: 0.7, shape: 0.5, tau: 0.15, a: 0.001 });   // body
  sat(x, 2.2);
  nz(x, 0.02, 1.38, 0.3, R.seed(), { type: 1, f0: 650, f1: 280, q: 0.5, tau: 0.33, a: 0.02 });     // debris tail
  grains(x, R, 14, 0.12, 1.2, { fLo: 700, fHi: 3800, dLo: 0.003, dHi: 0.012, amp: 0.16, bias: 1.3, fall: 0.8, thud: 0.2 });
  sat(x, 1.2);
  lp1(x, 9500);
  return fin(x, 0.9, 0.0003, 0.12, 18);
});

def('explosion_big', { n: 3, g: 1.25, ref: 90, rev: 0.45, max: 4, iv: 0.06, prop: 1, prio: 4 }, (v, R) => {
  const x = new Float32Array(N(3));
  const k = [1, 0.92, 1.08][v];
  nz(x, 0, 0.02, 1.3, R.seed(), { type: 2, f0: 1800, q: 0.7, tau: 0.003, a: 0.0002 });             // crack
  nz(x, 0, 0.25, 1.2, R.seed(), { type: 1, f0: 1500 * k, f1: 500, q: 0.6, tau: 0.035, a: 0.0004 });
  tone(x, 0, 2.6, 92 * k, 32, 1.4, { pt: 0.13, tau: 0.5, a: 0.0015 });                              // sub drop
  tone(x, 0, 1.4, 175 * k, 58, 0.9, { pt: 0.08, tau: 0.26, a: 0.001 });                             // chest punch
  tone(x, 0, 0.6, 330 * k, 110, 0.4, { pt: 0.04, tau: 0.09, a: 0.001 });
  const body = noise(1.6, R.seed(), { type: 0, f0: 1600, f1: 220, q: 0.8, shape: 0.45, tau: 0.3, a: 0.001 });
  add(x, sat(body, 3), 0, 1.1);                                                                     // distorted mid body
  sat(x, 2.0);
  const rum = noise(3, R.seed(), { type: 0, f0: 220, f1: 90, q: 0.7, env: [0, 0, 0.05, 1, 0.6, 0.7, 3, 0] });
  const w = wobble(rum.length, R.seed(), 6);                                                        // rolling rumble
  for (let i = 0; i < rum.length; i++) rum[i] *= 0.55 + Math.abs(w[i]) * 1.5;
  add(x, rum, 0, 0.55);
  nz(x, 0.03, 2.9, 0.22, R.seed(), { type: 1, f0: 500, f1: 220, q: 0.5, tau: 0.7, a: 0.03 });
  grains(x, R, 26, 0.2, 2.5, { fLo: 500, fHi: 3600, dLo: 0.003, dHi: 0.014, amp: 0.16, bias: 1.3, fall: 0.8, thud: 0.25 });
  sat(x, 1.25);
  lp1(x, 9000);
  return fin(x, 0.9, 0.0003, 0.3, 16);
});

def('explosion_mega', { n: 1, g: 1.6, ref: 200, rev: 0.5, max: 2, iv: 0.2, prop: 1, prio: 6 }, (v, R) => {
  const x = new Float32Array(N(7));
  nz(x, 0, 0.03, 1.2, R.seed(), { type: 2, f0: 1500, q: 0.7, tau: 0.004, a: 0.0002 });             // initial crack
  nz(x, 0, 0.3, 1.1, R.seed(), { type: 1, f0: 1700, f1: 500, q: 0.6, tau: 0.045, a: 0.0004 });
  tone(x, 0, 6.5, 72, 22, 1.5, { pt: 0.7, tau: 1.7, a: 0.002 });                                    // enormous sub drop
  tone(x, 0, 3.5, 125, 40, 1.1, { pt: 0.4, tau: 0.9, a: 0.002 });
  tone(x, 0, 1.4, 240, 75, 0.7, { pt: 0.12, tau: 0.3, a: 0.001 });
  const body = noise(2.6, R.seed(), { type: 0, f0: 1700, f1: 200, q: 0.8, shape: 0.4, tau: 0.55, a: 0.001 });
  add(x, sat(body, 3), 0, 1.2);
  sat(x, 2.0);
  for (let L = 0; L < 2; L++) {                                                                     // layered rolling rumble
    const rum = noise(7, R.seed(), {
      type: 0, f0: L ? 300 : 130, f1: L ? 120 : 65, q: 0.7, env: [0, 0, 0.08, 1, 1.5, 0.8, 4, 0.4, 7, 0],
    });
    const w = wobble(rum.length, R.seed(), L ? 5 : 2.2);
    for (let i = 0; i < rum.length; i++) rum[i] *= 0.6 + Math.abs(w[i]) * 1.4;
    add(x, rum, 0, L ? 0.6 : 0.7);
  }
  const echoT = [0.42, 0.95, 1.7, 2.6], echoG = [0.5, 0.36, 0.24, 0.15];                            // slap-backs / secondaries
  for (let e = 0; e < 4; e++) {
    tone(x, echoT[e], 1.4, 115 - e * 8, 44, echoG[e] * 1.2, { pt: 0.1, tau: 0.3, a: 0.004 });
    nz(x, echoT[e], 0.9, echoG[e], R.seed(), { type: 0, f0: 900 - e * 150, f1: 150, q: 0.7, tau: 0.16, a: 0.003 });
  }
  grains(x, R, 70, 0.6, 6.2, { fLo: 300, fHi: 3200, dLo: 0.004, dHi: 0.02, amp: 0.2, bias: 1.2, fall: 0.85, thud: 0.3 });
  nz(x, 0.05, 6.9, 0.14, R.seed(), { type: 1, f0: 700, f1: 250, q: 0.5, tau: 1.6, a: 0.05 });      // airy tail
  sat(x, 1.3);
  lp1(x, 9000); hp1(x, 16);
  return finS(widen(x, 19, 0.4, 250), 0.92, 0.0003, 0.6);
});

def('collapse', { n: 3, g: 1.4, ref: 110, rev: 0.4, max: 3, iv: 0.3, prop: 1, prio: 5 }, (v, R) => {
  const D = 6.5, x = new Float32Array(N(D));
  const pk = [2.2, 1.7, 2.7][v];                                // moment the main mass hits the ground
  const sw = [0, 0, 0.5, 0.45, pk, 1, pk + 1.6, 0.75, D, 0];    // swell envelope
  const rum = noise(D, R.seed(), { type: 0, f0: 150, f1: 85, q: 0.8, env: sw });                    // grinding low rumble
  const w1 = wobble(rum.length, R.seed(), 14);
  for (let i = 0; i < rum.length; i++) rum[i] *= 0.45 + Math.abs(w1[i]) * 1.8;
  add(x, rum, 0, 1.0);
  const grind = noise(D, R.seed(), { type: 1, f0: 420, f1: 260, q: 0.7, env: sw });
  const w2 = wobble(grind.length, R.seed(), 38);
  for (let i = 0; i < grind.length; i++) grind[i] *= Math.abs(w2[i]) * 2.2;
  add(x, grind, 0, 0.8);
  tone(x, 0, D, (t) => 52 + 10 * Math.sin(t * 2.1), 0, 0.4, { env: sw, a: 0.3 });
  const nEv = 80 + v * 12;                                      // concrete cracks, crunches, thuds
  for (let k = 0; k < nEv; k++) {
    const t = clamp(pk + (R.f() + R.f() + R.f() - 1.5) * 2.6, 0.15, D - 0.7);
    const big = R.f() < 0.22;
    const amp = (big ? R.r(0.8, 1.6) : R.r(0.2, 0.85)) * (0.45 + 0.55 * Math.exp(-Math.abs(t - pk) / 2));
    const f = R.x(280, big ? 1400 : 3200), d = R.r(0.006, big ? 0.05 : 0.025);
    nz(x, t, d * 5, amp, R.seed(), { type: 1, f0: f, q: R.r(0.8, 2.2), tau: d, a: 0.0006 });
    if (big) tone(x, t, 0.5, R.r(90, 150), R.r(42, 60), amp * 0.7, { pt: 0.05, tau: R.r(0.07, 0.16), a: 0.002 });
  }
  tone(x, pk, 2.2, 78, 30, 1.2, { pt: 0.12, tau: 0.5, a: 0.004 });                                  // the main slam
  nz(x, pk, 1.4, 0.8, R.seed(), { type: 0, f0: 900, f1: 150, q: 0.7, tau: 0.25, a: 0.004 });
  const nG = 14 + v * 5;                                        // glass tinkles
  for (let k = 0; k < nG; k++) {
    const t = R.r(0.3, pk + 2.2), f = R.x(2400, 6200);
    modal(x, t, R.r(0.05, 0.16), [[f, 1, R.r(0.02, 0.06)], [f * R.r(1.4, 2.3), 0.5, 0.02]]);
  }
  nz(x, 0.3, D - 0.3, 0.24, R.seed(), {                         // dust / settling hiss
    type: 1, f0: 1300, f1: 700, q: 0.5, env: [0, 0, pk, 0.6, pk + 0.5, 1, D - 0.3, 0],
  });
  sat(x, 1.5);
  lp1(x, 9000); hp1(x, 16);
  return finS(widen(x, 23, 0.45, 220), 0.92, 0.02, 0.6);
});

def('impact_heavy', { n: 4, g: 0.75, ref: 35, rev: 0.35, max: 8, iv: 0.05, prop: 1, prio: 2 }, (v, R) => {
  const x = new Float32Array(N(0.7));
  const k = [1, 0.88, 1.1, 0.95][v];
  tone(x, 0, 0.6, 108 * k, 46, 1.3, { pt: 0.05, tau: 0.13, a: 0.0015 });                            // deep thud
  tone(x, 0, 0.3, 200 * k, 85, 0.75, { pt: 0.03, tau: 0.06, a: 0.001 });
  const cr = noise(0.3, R.seed(), { type: 1, f0: 750 * k, f1: 380, q: 0.7, tau: 0.045, a: 0.0005 });
  add(x, sat(cr, 3), 0, 0.9);                                                                       // crunch
  nz(x, 0, 0.04, 0.7, R.seed(), { type: 1, f0: 2400, q: 0.7, tau: 0.006, a: 0.0003 });
  sat(x, 1.8);
  grains(x, R, 12 + v * 2, 0.02, 0.4, { fLo: 700, fHi: 3200, dLo: 0.004, dHi: 0.016, amp: 0.3, bias: 1.5, fall: 0.8 });
  nz(x, 0.01, 0.68, 0.3, R.seed(), { type: 0, f0: 220, f1: 110, q: 0.7, tau: 0.17, a: 0.01 });
  sat(x, 1.2);
  lp1(x, 8500);
  return fin(x, 0.9, 0.0004, 0.1, 18);
});

def('impact_small', { n: 4, g: 0.45, ref: 10, rev: 0.25, max: 8, iv: 0.035 }, (v, R) => {
  const x = new Float32Array(N(0.3));
  const k = [1, 1.25, 0.85, 1.1][v];
  tone(x, 0, 0.2, 185 * k, 88, 0.9, { pt: 0.025, tau: 0.04, a: 0.001 });
  nz(x, 0, 0.08, 0.9, R.seed(), { type: 1, f0: 1500 * k, q: 1.4, tau: 0.011, a: 0.0004 });
  nz(x, 0, 0.08, 0.5, R.seed(), { type: 0, f0: 700, tau: 0.02 });
  grains(x, R, 4 + v, 0.02, 0.24, { fLo: 900, fHi: 3600, dLo: 0.003, dHi: 0.01, amp: 0.3, bias: 1.3, fall: 0.8 });
  return fin(x, 0.9, 0.0004, 0.04);
});

def('glass', { n: 3, g: 0.55, ref: 22, rev: 0.3, max: 5, iv: 0.06 }, (v, R) => {
  const x = new Float32Array(N(1.2));
  nz(x, 0, 0.2, 0.8, R.seed(), { type: 2, f0: 2600, q: 0.7, tau: 0.03, a: 0.0004 });               // bright burst
  nz(x, 0, 0.1, 0.7, R.seed(), { type: 1, f0: 4200 - v * 500, q: 1.2, tau: 0.012, a: 0.0003 });
  tone(x, 0, 0.1, 300, 140, 0.4, { pt: 0.015, tau: 0.02 });
  nz(x, 0, 0.12, 0.5, R.seed(), { type: 1, f0: 1300, q: 0.8, tau: 0.02, a: 0.0005 });
  const n = 55 + v * 12;                                                                            // tinkles
  for (let k = 0; k < n; k++) {
    const p = Math.pow(R.f(), 1.9), t = 0.005 + p * 1.05, f = R.x(1500, 6200);
    modal(x, t, R.r(0.05, 0.22) * (1 - p * 0.75), [[f, 1, R.r(0.012, 0.07)], [f * R.r(1.35, 2.6), 0.5, R.r(0.01, 0.03)]]);
  }
  grains(x, R, 22, 0.1, 1.1, { fLo: 2200, fHi: 5500, dLo: 0.002, dHi: 0.006, amp: 0.12, bias: 1.2, fall: 0.7 });
  lp1(x, 8500);
  return fin(x, 0.9, 0.0004, 0.08);
});

def('car_crash', { n: 2, g: 0.75, ref: 28, rev: 0.35, max: 4, iv: 0.08, prio: 2 }, (v, R) => {
  const x = new Float32Array(N(0.6));
  const k = v ? 0.86 : 1;
  tone(x, 0, 0.4, 135 * k, 55, 1.1, { pt: 0.04, tau: 0.08, a: 0.001 });
  const cr = noise(0.35, R.seed(), { type: 1, f0: 800 * k, f1: 450, q: 0.6, tau: 0.06, a: 0.0005 });
  add(x, sat(cr, 3.5), 0, 0.7);                                                                     // crunch
  nz(x, 0, 0.05, 0.6, R.seed(), { type: 2, f0: 2400, q: 0.7, tau: 0.008, a: 0.0003 });
  modal(x, 0, 0.3, [[310 * k, 1, 0.12], [487 * k, 0.9, 0.1], [790 * k, 0.8, 0.14], [1130 * k, 0.6, 0.09],
    [1670 * k, 0.5, 0.07], [2340 * k, 0.35, 0.05], [3150 * k, 0.2, 0.035]]);                        // sheet-metal body
  sat(x, 1.5);
  grains(x, R, 10, 0.03, 0.45, { fLo: 1200, fHi: 5000, dLo: 0.003, dHi: 0.012, amp: 0.25, bias: 1.3, fall: 0.7 });
  for (let i = 0; i < 4; i++) mech(x, R.r(0.05, 0.38), R.r(0.15, 0.3), R, R.r(0.6, 1.1), 2.5);
  lp1(x, 9000);
  return fin(x, 0.9, 0.0004, 0.08, 18);
});

def('sonic_boom', { n: 1, g: 1.0, ref: 400, rev: 0.5, max: 2, iv: 0.3, prop: 1, prio: 4 }, (v, R) => {
  const x = new Float32Array(N(1.6));
  for (let b = 0; b < 2; b++) {                                                                     // ba-boom
    const t = b * 0.14, g = b ? 0.85 : 1;
    tone(x, t, 1.0, 90 - b * 8, 42, 1.3 * g, { pt: 0.06, tau: 0.18, a: 0.004 });
    nz(x, t, 0.5, 1.1 * g, R.seed(), { type: 0, f0: 420, f1: 130, q: 0.7, tau: 0.09, a: 0.003 });
  }
  sat(x, 1.5);
  nz(x, 0.05, 1.5, 0.3, R.seed(), { type: 1, f0: 320, f1: 160, q: 0.5, tau: 0.45, a: 0.05 });      // airy tail
  lp1(x, 1800);
  return fin(x, 0.9, 0.003, 0.3, 16);
});

def('shockwave', { n: 1, g: 0.8, ref: 120, rev: 0.3, max: 3, iv: 0.15, prio: 3 }, (v, R) => {
  const x = new Float32Array(N(1.2));
  const env = [0, 0, 0.22, 1, 0.5, 0.55, 1.2, 0];
  nz(x, 0, 1.2, 1.0, R.seed(), { type: 0, f0: (p) => 80 + 400 * Math.sin(Math.PI * Math.pow(p, 0.55)), fc: 250, q: 0.9, env });
  tone(x, 0, 1.2, 84, 44, 1.0, { env, a: 0.05 });
  nz(x, 0, 1.2, 0.2, R.seed(), { type: 1, f0: 1500, f1: 380, q: 0.8, env });
  sat(x, 1.3);
  return finS(widen(x, 15, 0.5, 250), 0.9, 0.02, 0.25);
});

def('debris_rain', { n: 1, g: 0.5, ref: 25, rev: 0.25, max: 3, iv: 0.2 }, (v, R) => {
  const x = new Float32Array(N(2.5));
  grains(x, R, 110, 0.01, 2.35, { fLo: 500, fHi: 4200, dLo: 0.003, dHi: 0.018, amp: 0.6, bias: 1.35, fall: 0.7, thud: 0.18 });
  grains(x, R, 40, 0.01, 2.3, { fLo: 250, fHi: 900, dLo: 0.01, dHi: 0.03, amp: 0.5, bias: 1.5, fall: 0.6, q: 1.2 });
  lp1(x, 9000);
  return fin(x, 0.9, 0.002, 0.1);
});

// ---- robots --------------------------------------------------------------------------
def('claude_hit', { n: 1, g: 0.5, ref: 16, rev: 0.2, max: 4, iv: 0.04 }, (v, R) => {
  const x = new Float32Array(N(0.35));
  tone(x, 0, 0.09, 520, 190, 1.0, { pt: 0.02, tau: 0.025, a: 0.001 });                              // warm pop
  nz(x, 0, 0.03, 0.4, R.seed(), { type: 0, f0: 3000, tau: 0.005 });
  const notes = [523.25, 659.25, 783.99];                                                           // C5 E5 G5 chiptune arpeggio
  for (let i = 0; i < 3; i++) {
    const t = 0.03 + i * 0.062, last = i === 2, d = last ? 0.2 : 0.07;
    tone(x, t, d, notes[i], notes[i], 0.5, { wave: 2, pw: 0.25, tau: last ? 0.07 : 0.05, a: 0.002 });
    tone(x, t, d, notes[i] * 2, notes[i] * 2, 0.16, { wave: 1, tau: last ? 0.05 : 0.03, a: 0.002 });
  }
  lp1(x, 5200);
  return fin(x, 0.9, 0.0006, 0.04);
});

def('claude_spawn', { n: 4, g: 0.34, ref: 14, rev: 0.18, max: 6, iv: 0.03 }, (v, R) => {
  const x = new Float32Array(N(0.15));
  const f = [523.25, 587.33, 659.25, 783.99][v];                                                    // C D E G
  tone(x, 0, 0.14, f, f * 2, 0.9, { wave: 1, tau: 0.05, a: 0.004 });                                // rising bloop
  tone(x, 0, 0.14, f * 2, f * 4, 0.2, { wave: 2, pw: 0.5, tau: 0.03, a: 0.004 });
  lp1(x, 6000);
  return fin(x, 0.9, 0.002, 0.03);
});

def('gpt_hit', { n: 1, g: 0.5, ref: 16, rev: 0.18, max: 4, iv: 0.04 }, (v, R) => {
  const x = new Float32Array(N(0.3));
  const spring = (t) => 1 + 0.75 * Math.exp(-t / 0.06) * Math.cos(TAU * 15 * t);                    // boing
  tone(x, 0, 0.3, (t) => 150 * spring(t) + 80 * Math.exp(-t / 0.015), 0, 1.0, { tau: 0.09, a: 0.003, fm: 1, fmi: 1.2, fmtau: 0.08 });
  tone(x, 0, 0.3, (t) => 300 * spring(t), 0, 0.5, { wave: 1, tau: 0.07, a: 0.003 });
  nz(x, 0, 0.04, 0.3, R.seed(), { type: 1, f0: 700, q: 1, tau: 0.008 });
  sat(x, 1.4);
  lp1(x, 2600);
  return fin(x, 0.9, 0.001, 0.04);
});

// EXACTLY 2.3 s riser, ends abruptly at its loudest (4 ms fade so it cannot click).
def('gpt_inflate', { n: 1, g: 0.6, ref: 30, rev: 0.2, max: 3, iv: 0.1, pv: 0, lock: 1, prio: 3 }, (v, R) => {
  const D = 2.3, x = new Float32Array(N(D));
  const rise = [0, 0, 0.15, 0.2, 1.4, 0.5, D, 1];
  nz(x, 0, D, 0.5, R.seed(), { type: 1, f0: 320, f1: 3300, q: 5, shape: 1.6, env: rise, rel: 0.003 });   // rising whine
  nz(x, 0, D, 0.25, R.seed(), { type: 1, f0: 160, f1: 1300, q: 2.5, shape: 1.4, env: rise, rel: 0.003 });
  const ft = (t) => 110 * Math.pow(8, Math.pow(t / D, 1.5));
  const tn = osc(D, ft, 0, { fm: 2, fmi: 1.4, a: 0.1, rel: 0.003, env: rise });                     // rising FM tone
  for (let i = 0; i < tn.length; i++) { const t = i / SR; tn[i] *= 0.75 + 0.25 * Math.sin(TAU * (3 * t + 4.2 * t * t)); }
  add(x, tn, 0, 0.5);
  tone(x, 0, D, (t) => 2.01 * ft(t), 0, 0.16, { wave: 1, a: 0.3, rel: 0.003, env: rise });
  tone(x, 0, D, 52, 96, 0.5, { a: 0.3, rel: 0.003, env: rise });                                    // pressure body
  let t = 0.25, gap = 0.36;                                                                         // rubber creaks, accelerating
  while (t < D - 0.06) {
    const p = t / D, d = Math.min(0.11 - 0.06 * p, D - t - 0.004), f = 520 + 1500 * p + R.r(-60, 60);
    const cr = osc(d, (tt) => (70 + 150 * p) * (1 + 0.5 * tt / d), 0, { wave: 3, a: 0.004, rel: 0.01 });
    svf(cr, 1, f, f * 1.5, 7);
    add(x, cr, t, (0.5 + 0.9 * p) * 1.6);
    t += gap * R.r(0.85, 1.15); gap = Math.max(0.055, gap * 0.82);
  }
  sat(x, 1.3);
  lp1(x, 7000);
  return fin(x, 0.9, 0.02, 0.004);
});

def('gemini_hit', { n: 1, g: 0.42, ref: 16, rev: 0.3, max: 4, iv: 0.04 }, (v, R) => {
  const x = new Float32Array(N(0.5));
  modal(x, 0, 0.35, [[2093, 1, 0.14], [3136, 0.7, 0.12], [4186, 0.45, 0.09], [5274, 0.25, 0.06]]);  // glassy strike
  const gl = [1318.5, 1568, 1760, 1975.5, 2349.3, 2637];                                            // rising glissando chime
  for (let i = 0; i < gl.length; i++) {
    modal(x, 0.02 + i * 0.03, 0.3 + i * 0.02, [[gl[i], 1, 0.11], [gl[i] * 2.76, 0.3, 0.05], [gl[i] * 2, 0.25, 0.07]]);
  }
  nz(x, 0, 0.45, 0.2, R.seed(), { type: 1, f0: 4500, f1: 6500, q: 4, env: [0, 0, 0.06, 1, 0.45, 0] });  // "shiing"
  lp1(x, 9000);
  return fin(x, 0.9, 0.0005, 0.06);
});

def('gemini_whoosh', { n: 3, g: 0.5, ref: 24, rev: 0.3, max: 4, iv: 0.05 }, (v, R) => {
  const D = 0.5, x = new Float32Array(N(D));
  const mid = [0.45, 0.4, 0.5][v], k = [1, 1.18, 0.86][v];
  const bell = (w) => {
    const e = [];
    for (let i = 0; i <= 20; i++) { const p = i / 20; e.push(p * D, Math.exp(-Math.pow((p - mid) / w, 2))); }
    return e;
  };
  const dop = (p) => 1 - 0.16 * tanhA((p - mid) * 9);                                               // approach high -> recede low
  nz(x, 0, D, 1.0, R.seed(), {
    type: 1, f0: (p) => 1500 * k * dop(p) * (0.6 + 0.8 * Math.exp(-Math.pow((p - mid) / 0.25, 2))), fc: 1500, q: 1.6, env: bell(0.17),
  });
  const parts = [2400, 3180, 4050, 5300];                                                           // shimmering partials
  for (let i = 0; i < parts.length; i++) {
    const f = parts[i] * k, tr = 30 + i * 9;
    const s = osc(D, (t) => f * dop(t / D), 0, { a: 0.01, env: bell(0.15) });
    for (let j = 0; j < s.length; j++) s[j] *= 0.6 + 0.4 * Math.sin(TAU * tr * j / SR);
    add(x, s, 0, 0.16 / (1 + i * 0.5));
  }
  nz(x, 0, D, 0.15, R.seed(), { type: 2, f0: 3000, q: 0.7, env: bell(0.12) });
  lp1(x, 9000);
  return fin(x, 0.9, 0.004, 0.03);
});

def('gemini_final', { n: 1, g: 0.8, ref: 60, rev: 0.45, max: 2, iv: 0.2, prio: 3 }, (v, R) => {
  const x = new Float32Array(N(1.8));
  const ch = [880, 1108.7, 1318.5, 1975.5, 2637];                                                   // A5 C#6 E6 B6 E7 bells
  for (let i = 0; i < ch.length; i++) {
    const f = ch[i];
    modal(x, i * 0.012, 0.3 / (1 + i * 0.25), [[f, 1, 0.75], [f * 2.76, 0.35, 0.4], [f * 5.4, 0.12, 0.2], [f * 1.002, 0.6, 0.7]]);
  }
  nz(x, 0, 0.5, 0.45, R.seed(), { type: 2, f0: 2600, q: 0.7, env: [0, 0, 0.012, 1, 0.12, 0.3, 0.5, 0] });  // airy burst
  tone(x, 0, 0.5, 260, 110, 0.5, { pt: 0.08, tau: 0.14, a: 0.002 });
  for (let k = 0; k < 34; k++) {                                                                    // sparkle tail
    const p = Math.pow(R.f(), 1.3), t = 0.08 + p * 1.5, f = R.x(2600, 7000);
    modal(x, t, R.r(0.04, 0.12) * (1 - p * 0.7), [[f, 1, R.r(0.03, 0.09)], [f * 1.5, 0.4, 0.03]]);
  }
  lp1(x, 10000);
  return finS(widen(x, 11, 0.6, 400), 0.9, 0.0005, 0.25);
});

def('grok_hit', { n: 1, g: 0.4, ref: 16, rev: 0.15, max: 4, iv: 0.04 }, (v, R) => {
  const D = 0.3, x = new Float32Array(N(D));
  let t = 0;
  while (t < D - 0.02) {                                                                            // glitchy square bursts
    const d = Math.min(R.r(0.018, 0.045), D - t), f = R.x(70, 190) * (R.f() < 0.3 ? 4 : 1);
    if (R.f() < 0.82) tone(x, t, d, f, f, 0.8, { wave: 2, pw: R.r(0.2, 0.5), a: 0.0008, rel: 0.0015 });
    t += d;
  }
  tone(x, 0, 0.08, 2400, 180, 0.6, { wave: 3, tau: 0.03, a: 0.0006 });                              // zap
  nz(x, 0, D, 0.25, R.seed(), { type: 1, f0: 1800, q: 1.5 });
  crush(x, Math.max(1, Math.round(SR / 7000)), 6);
  envPts(x, [0, 1, 0.12, 0.7, D, 0]);
  lp1(x, 6500);
  return fin(x, 0.9, 0.0005, 0.03);
});

def('grok_transform', { n: 1, g: 0.6, ref: 26, rev: 0.25, max: 2, iv: 0.15, prio: 2 }, (v, R) => {
  const x = new Float32Array(N(1.0));
  const servo = (at, d, fa, fb, amp) => {                                                           // servo whir, rising
    const s = osc(d, fa, fb, { wave: 3, a: 0.015, rel: 0.02, fm: 3.01, fmi: 0.8 });
    svf(s, 1, fa * 3, fb * 3, 3);
    add(x, s, at, amp);
    nz(x, at, d, amp * 0.25, R.seed(), { type: 1, f0: fa * 6, f1: fb * 6, q: 5, a: 0.015, rel: 0.02 });
  };
  servo(0.0, 0.36, 190, 430, 0.7);
  servo(0.42, 0.24, 300, 620, 0.6);
  servo(0.7, 0.2, 420, 880, 0.5);
  const clank = (at, amp, p) => {                                                                   // steel locks
    mech(x, at, amp, R, p, 4);
    modal(x, at, amp * 0.35, [[430 * p, 1, 0.09], [705 * p, 0.8, 0.07], [1220 * p, 0.6, 0.05], [1890 * p, 0.4, 0.04], [2750 * p, 0.25, 0.03]]);
    tone(x, at, 0.12, 120, 60, amp * 0.8, { pt: 0.02, tau: 0.03, a: 0.001 });
  };
  clank(0.1, 0.6, 1.1); clank(0.38, 0.8, 0.85); clank(0.66, 0.7, 1.0); clank(0.9, 1.0, 0.7);
  sat(x, 1.3);
  lp1(x, 8000);
  return fin(x, 0.9, 0.003, 0.05);
});

def('rocket_ignite', { n: 1, g: 1.0, ref: 70, rev: 0.4, max: 2, iv: 0.2, prop: 1, prio: 4 }, (v, R) => {
  const x = new Float32Array(N(1.2)), b = 0.345;
  nz(x, 0, 0.36, 0.4, R.seed(), { type: 2, f0: 2200, f1: 4200, q: 0.8, env: [0, 0, 0.3, 0.8, 0.345, 1, 0.36, 0.2] });   // pshhh
  nz(x, 0, 0.36, 0.25, R.seed(), { type: 1, f0: 700, f1: 1600, q: 1, env: [0, 0, 0.34, 1, 0.36, 0.3] });
  nz(x, b, 0.03, 1.0, R.seed(), { type: 2, f0: 1800, q: 0.7, tau: 0.004, a: 0.0003 });
  tone(x, b, 0.85, 105, 40, 1.4, { pt: 0.08, tau: 0.24, a: 0.0015 });                               // BOOM
  const body = noise(0.85, R.seed(), { type: 0, f0: 1100, f1: 170, q: 0.8, shape: 0.5, tau: 0.2, a: 0.001 });
  add(x, sat(body, 3), b, 0.75);
  sat(x, 1.6);
  const cr = white(N(0.85), R.seed());                                                              // crackle
  for (let i = 0; i < cr.length; i++) cr[i] = Math.abs(cr[i]) > 0.99 ? cr[i] * 6 : 0;
  lp1(cr, 3800); envPts(cr, [0, 1, 0.3, 0.6, 0.85, 0]);
  add(x, cr, b, 0.9);
  nz(x, b, 0.85, 0.7, R.seed(), { type: 0, f0: 300, f1: 140, q: 0.7, env: [0, 0.4, 0.15, 1, 0.85, 0] });   // roar onset
  sat(x, 1.3);
  lp1(x, 9000);
  return fin(x, 0.9, 0.004, 0.2, 18);
});

// R2-D2-ish FM babble shared by bot_chatter / bot_panic.
function babble(R, D, nLo, nHi, fLo, fHi, panic) {
  const x = new Float32Array(N(D));
  const n = nLo + R.i(nHi - nLo + 1), slot = (D - 0.02) / n;
  for (let i = 0; i < n; i++) {
    const t = 0.005 + i * slot, d = slot * R.r(0.6, 0.92), f = R.x(fLo, fHi), kind = R.i(panic ? 3 : 4);
    const f1 = kind === 0 ? f * R.r(1.3, 2.0) : kind === 1 ? f / R.r(1.3, 1.9) : kind === 2 && panic ? f * R.r(1.5, 2.2) : f;
    tone(x, t, d, f, f1, 0.8, {
      a: 0.004, rel: 0.006, fm: [0.5, 1, 2, 3][R.i(4)], fmi: R.r(0, panic ? 2.2 : 1.6), fmtau: d * 0.7,
      vib: panic ? 27 : 0, vibd: panic ? 0.05 : 0,
    });
    if (R.f() < 0.4) tone(x, t, d, f * 2, f1 * 2, 0.15, { wave: 1, a: 0.004, rel: 0.006 });
  }
  lp1(x, 6000);
  return fin(x, 0.9, 0.002, 0.02);
}
def('bot_chatter', { n: 5, g: 0.2, ref: 14, rev: 0.2, max: 4, iv: 0.08 }, (v, R) => babble(R, 0.5, 4, 6, 500, 2100, false));
def('bot_panic', { n: 5, g: 0.24, ref: 16, rev: 0.2, max: 4, iv: 0.08 }, (v, R) => babble(R, 0.45, 6, 9, 950, 3100, true));

// ---- vehicles ------------------------------------------------------------------------
def('car_horn', { n: 3, g: 0.3, ref: 25, rev: 0.3, max: 3, iv: 0.15 }, (v, R) => {
  const x = new Float32Array(N(0.5));
  const pr = [[420, 500], [350, 440], [470, 590]][v];
  for (let i = 0; i < 2; i++) {
    const f = pr[i];
    tone(x, 0, 0.5, f, f, 0.5, { wave: 2, pw: 0.3, a: 0.012, rel: 0.05, vib: 5.5, vibd: 0.003 });
    tone(x, 0, 0.5, f * 1.004, f * 1.004, 0.35, { wave: 3, a: 0.012, rel: 0.05 });
  }
  svf(x, 1, 1500, 1500, 0.6);                                                                       // horn bell
  sat(x, 1.4);
  lp1(x, 4200);
  return fin(x, 0.9, 0.004, 0.05);
});

def('car_alarm', { n: 2, g: 0.16, ref: 30, rev: 0.35, max: 2, iv: 0.5 }, (v, R) => {
  const D = 3, x = new Float32Array(N(D));
  if (v === 0) {                                                                                    // rapid up-sweeps
    for (let i = 0; i < 12; i++) tone(x, i * 0.25, 0.23, 900, 1900, 0.8, { wave: 2, pw: 0.5, a: 0.006, rel: 0.012 });
  } else {                                                                                          // alternating two-tone
    for (let i = 0; i < 16; i++) { const f = i & 1 ? 1320 : 990; tone(x, i * 0.1875, 0.176, f, f, 0.8, { wave: 2, pw: 0.5, a: 0.005, rel: 0.01 }); }
  }
  lp1(x, 3200); lp1(x, 3200);
  return fin(x, 0.9, 0.004, 0.02);
});

def('tire_screech', { n: 1, g: 0.3, ref: 28, rev: 0.3, max: 3, iv: 0.15 }, (v, R) => {
  const D = 0.9, x = new Float32Array(N(D));
  const env = [0, 0, 0.04, 1, 0.55, 0.85, D, 0];
  const wob = wobble(x.length, R.seed(), 9);
  const fw = (base) => (p) => base * (1 - 0.22 * p * p) * (1 + 0.05 * wob[Math.min(wob.length - 1, (p * wob.length) | 0)]);
  nz(x, 0, D, 1.0, R.seed(), { type: 1, f0: fw(1750), fc: 1750, q: 16, env });
  nz(x, 0, D, 0.6, R.seed(), { type: 1, f0: fw(2480), fc: 2480, q: 14, env });
  nz(x, 0, D, 0.35, R.seed(), { type: 1, f0: fw(1180), fc: 1180, q: 9, env });
  nz(x, 0, D, 0.12, R.seed(), { type: 1, f0: 2500, q: 0.6, env });
  for (let i = 0; i < x.length; i++) x[i] *= 0.75 + 0.5 * Math.abs(wob[i]);
  sat(x, 1.5);
  lp1(x, 6000);
  return fin(x, 0.9, 0.01, 0.15);
});

def('car_door', { n: 1, g: 0.45, ref: 10, rev: 0.2, max: 2, iv: 0.1 }, (v, R) => {
  const x = new Float32Array(N(0.25));
  mech(x, 0.004, 0.5, R, 0.9, 1.5);                                                                 // latch
  tone(x, 0.018, 0.2, 125, 68, 1.2, { pt: 0.03, tau: 0.05, a: 0.0015 });                            // thunk
  nz(x, 0.018, 0.12, 0.8, R.seed(), { type: 0, f0: 550, f1: 200, tau: 0.028, a: 0.001 });
  modal(x, 0.018, 0.25, [[236, 1, 0.06], [410, 0.5, 0.04], [655, 0.3, 0.03]]);
  sat(x, 1.3);
  return fin(x, 0.9, 0.0008, 0.04);
});

// ---- UI / misc -----------------------------------------------------------------------
def('ui_click', { n: 1, g: 0.26, rev: 0, max: 3, iv: 0.02, pv: 0 }, (v, R) => {
  const x = new Float32Array(N(0.045));
  tone(x, 0, 0.04, 1250, 820, 1, { tau: 0.008, a: 0.0008 });
  tone(x, 0, 0.02, 2500, 1900, 0.2, { wave: 1, tau: 0.004, a: 0.0006 });
  nz(x, 0, 0.005, 0.15, R.seed(), { type: 1, f0: 3500, q: 1, tau: 0.001 });
  return fin(x, 0.9, 0.0005, 0.01);
});

def('ui_hover', { n: 1, g: 0.14, rev: 0, max: 3, iv: 0.03, pv: 0 }, (v, R) => {
  const x = new Float32Array(N(0.035));
  tone(x, 0, 0.03, 1750, 1900, 1, { tau: 0.007, a: 0.0015 });
  tone(x, 0, 0.03, 2630, 2800, 0.2, { tau: 0.005, a: 0.0015 });
  return fin(x, 0.9, 0.001, 0.01);
});

def('ui_toast', { n: 1, g: 0.34, rev: 0.25, max: 2, iv: 0.1, pv: 0 }, (v, R) => {
  const x = new Float32Array(N(0.5));
  const bell = (t, f, a) => modal(x, t, a, [[f, 1, 0.16], [f * 2, 0.3, 0.1], [f * 3, 0.1, 0.06], [f * 1.003, 0.5, 0.14]]);
  bell(0, 880, 0.5);                                                                                // A5
  bell(0.11, 1318.5, 0.55);                                                                         // E6
  lp1(x, 7000);
  return fin(x, 0.9, 0.001, 0.06);
});

def('combo', { n: 1, g: 0.36, rev: 0.2, max: 4, iv: 0.03, pv: 0 }, (v, R) => {
  const x = new Float32Array(N(0.25));
  const st = (t, f, d, a) => {
    tone(x, t, d, f, f, a, { wave: 3, tau: 0.07, a: 0.003 });
    tone(x, t, d, f * 1.007, f * 1.007, a * 0.8, { wave: 3, tau: 0.07, a: 0.003 });
    tone(x, t, d, f * 2, f * 2, a * 0.4, { wave: 2, pw: 0.4, tau: 0.05, a: 0.003 });
  };
  st(0, 523.25, 0.08, 0.6); st(0.055, 659.25, 0.08, 0.6); st(0.11, 783.99, 0.14, 0.7);              // rising stab
  svf(x, 0, 5200, 1400, 1.2);
  return fin(x, 0.9, 0.001, 0.04);
});

def('slowmo_in', { n: 1, g: 0.6, rev: 0.3, max: 2, iv: 0.1, pv: 0, prio: 3 }, (v, R) => {
  const D = 0.9, x = new Float32Array(N(D));
  tone(x, 0, D, 230, 42, 1.0, { a: 0.02, env: [0, 0, 0.05, 1, 0.5, 0.6, D, 0] });                   // pitch dive
  tone(x, 0, D, 460, 84, 0.3, { wave: 1, a: 0.02, env: [0, 0, 0.05, 1, 0.4, 0.3, D, 0] });
  nz(x, 0, D, 0.6, R.seed(), { type: 0, f0: 7000, f1: 160, q: 1.4, shape: 0.6, env: [0, 0, 0.04, 1, 0.5, 0.5, D, 0] });
  tone(x, 0, 0.3, 90, 40, 0.6, { pt: 0.05, tau: 0.09, a: 0.004 });
  sat(x, 1.3);
  return finS(widen(x, 13, 0.5, 300), 0.9, 0.01, 0.2);
});

def('slowmo_out', { n: 1, g: 0.5, rev: 0.25, max: 2, iv: 0.1, pv: 0, prio: 3 }, (v, R) => {
  const D = 0.6, x = new Float32Array(N(D));
  tone(x, 0, D, 48, 250, 0.9, { a: 0.05, env: [0, 0, 0.42, 1, 0.52, 0.8, D, 0] });                  // rising
  tone(x, 0, D, 96, 500, 0.25, { wave: 1, a: 0.05, env: [0, 0, 0.42, 1, D, 0] });
  nz(x, 0, D, 0.6, R.seed(), { type: 0, f0: 180, f1: 6000, q: 1.4, shape: 1.5, env: [0, 0, 0.45, 1, D, 0] });
  sat(x, 1.3);
  return finS(widen(x, 13, 0.5, 300), 0.9, 0.02, 0.1);
});

def('whoosh', { n: 1, g: 0.4, ref: 14, rev: 0.2, max: 4, iv: 0.05 }, (v, R) => {
  const D = 0.4, x = new Float32Array(N(D));
  nz(x, 0, D, 1, R.seed(), {
    type: 1, f0: (p) => 500 + 1500 * Math.sin(Math.PI * Math.pow(p, 0.8)), fc: 1200, q: 1.2, env: [0, 0, 0.16, 1, D, 0],
  });
  nz(x, 0, D, 0.2, R.seed(), { type: 2, f0: 2800, q: 0.7, env: [0, 0, 0.16, 1, 0.3, 0.2, D, 0] });
  lp1(x, 8000);
  return fin(x, 0.9, 0.01, 0.08);
});

def('splash', { n: 1, g: 0.5, ref: 18, rev: 0.25, max: 3, iv: 0.1 }, (v, R) => {
  const x = new Float32Array(N(0.8));
  nz(x, 0, 0.1, 0.9, R.seed(), { type: 0, f0: 1600, f1: 500, tau: 0.025, a: 0.001 });               // slap
  tone(x, 0, 0.15, 160, 70, 0.7, { pt: 0.03, tau: 0.04, a: 0.002 });
  nz(x, 0.01, 0.75, 0.6, R.seed(), { type: 1, f0: 2200, f1: 1100, q: 0.5, env: [0, 0, 0.03, 1, 0.2, 0.45, 0.75, 0] });
  nz(x, 0.01, 0.6, 0.2, R.seed(), { type: 2, f0: 4000, q: 0.7, env: [0, 0, 0.04, 1, 0.6, 0] });
  for (let k = 0; k < 26; k++) {                                                                    // droplets / bubbles
    const t = 0.04 + Math.pow(R.f(), 1.2) * 0.66, f = R.x(500, 2600), d = R.r(0.012, 0.035);
    tone(x, t, d, f, f * R.r(1.25, 1.7), R.r(0.1, 0.3), { tau: d * 0.4, a: 0.002 });
  }
  lp1(x, 9000);
  return fin(x, 0.9, 0.001, 0.1);
});

def('thunder_low', { n: 1, g: 0.8, ref: 300, rev: 0.4, max: 3, iv: 0.3, prop: 1, prio: 2 }, (v, R) => {
  const D = 3, x = new Float32Array(N(D));
  const env = [0, 0, 0.22, 1, 1.1, 0.65, D, 0];
  const rum = noise(D, R.seed(), { type: 0, f0: 110, f1: 60, q: 0.8, env });
  const w = wobble(rum.length, R.seed(), 3.5);
  for (let i = 0; i < rum.length; i++) rum[i] *= 0.5 + Math.abs(w[i]) * 1.7;
  add(x, rum, 0, 1);
  nz(x, 0, D, 0.35, R.seed(), { type: 1, f0: 240, f1: 130, q: 0.6, env });
  tone(x, 0, D, (t) => 41 + 4 * Math.sin(t * 3.3), 0, 0.5, { env, a: 0.2 });
  for (let k = 0; k < 4; k++) tone(x, R.r(0.1, 1.6), 0.8, R.r(55, 75), 34, R.r(0.3, 0.6), { pt: 0.1, tau: 0.2, a: 0.01 });
  sat(x, 1.4);
  lp1(x, 700); hp1(x, 16);
  return finS(widen(x, 21, 0.5, 150), 0.9, 0.03, 0.4);
});

// -------------------------------------------------------------------------------------
// 3. Loops (seamless) and music drum hits
// -------------------------------------------------------------------------------------
const LOOPS = {};
function loopDef(name, meta, gen) { meta.name = name; meta.gen = gen; LOOPS[name] = meta; }

// like mkLoop() but with a linear crossfade: for exactly periodic material that only needs
// its filter start-up transient removed.
function mkLoopLin(x, loopSec, xf) {
  const n = N(loopSec), m = Math.min(N(xf), x.length - n), out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = x[i];
  for (let i = 0; i < m; i++) { const p = i / m; out[i] = x[i] * p + x[n + i] * (1 - p); }
  return out;
}
function normTo(x, peak) { const m = peakOf(x); if (m > 1e-9) scale(x, peak / m); return x; }
const flat = { a: 0, rel: 0 };   // no fades for loop material

loopDef('rocket_roar', { g: 0.75, ref: 80, rev: 0.25, prio: 4 }, (R) => {
  const D = 3, XF = 0.35, L = N(D + XF), x = new Float32Array(L);
  const low = noise(D + XF, R.seed(), { type: 0, f0: 140, q: 0.8, ...flat });
  const mid = noise(D + XF, R.seed(), { type: 1, f0: 420, q: 0.5, ...flat });
  const hi = noise(D + XF, R.seed(), { type: 1, f0: 1500, q: 0.6, ...flat });
  const w1 = wobble(L, R.seed(), 55), w2 = wobble(L, R.seed(), 11);
  for (let i = 0; i < L; i++) {
    const cr = Math.abs(w1[i]) * 1.6;                      // fast crackle modulation
    const sl = 0.75 + Math.abs(w2[i]) * 0.7;               // slower surging
    x[i] = (low[i] + mid[i] * 0.7 * (0.4 + cr) + hi[i] * 0.3 * cr * cr) * sl;
  }
  const pops = white(L, R.seed());
  for (let i = 0; i < L; i++) pops[i] = Math.abs(pops[i]) > 0.996 ? pops[i] * 3 : 0;
  lp1(pops, 2500);
  add(x, pops, 0, 0.8);
  sat(x, 1.4);
  lp1(x, 8000); hp1(x, 25);
  return normTo(mkLoop(x, D, XF), 0.88);
});

loopDef('fire', { g: 0.3, ref: 12, rev: 0.1 }, (R) => {
  const D = 4, XF = 0.4, T = D + XF, L = N(T), x = new Float32Array(L);
  const bed = noise(T, R.seed(), { type: 0, f0: 380, q: 0.7, ...flat });
  const w = wobble(L, R.seed(), 6);
  for (let i = 0; i < L; i++) x[i] = bed[i] * 0.25 * (0.6 + Math.abs(w[i]) * 1.2);
  nz(x, 0, T, 0.09, R.seed(), { type: 1, f0: 2500, q: 0.5, ...flat });
  const n = Math.round(T * 20);                            // crackles and snaps
  for (let k = 0; k < n; k++) {
    const t = R.f() * (T - 0.05), a = Math.pow(R.f(), 3) * 0.9 + 0.08;
    nz(x, t, 0.025, a, R.seed(), { type: 1, f0: R.x(1200, 5000), q: R.r(1, 3), tau: R.r(0.001, 0.005), a: 0.0003 });
    if (a > 0.5) tone(x, t, 0.04, R.r(200, 400), 120, a * 0.5, { pt: 0.01, tau: 0.01, a: 0.0005 });
  }
  lp1(x, 9000); hp1(x, 30);
  return normTo(mkLoop(x, D, XF), 0.85);
});

loopDef('engine', { g: 0.35, ref: 14, rev: 0.12 }, (R) => {
  // Exactly periodic harmonic stack (all partials are multiples of 0.5 Hz -> whole cycles in 2 s).
  const D = 2, XF = 0.25, L = N(D + XF), ton = new Float32Array(L), f0 = 55;
  const hs = [[0.5, 0.2], [1, 0.7], [1.5, 0.3], [2, 0.9], [2.5, 0.25], [3, 0.7], [4, 0.5], [5, 0.35], [6, 0.25], [7, 0.18], [8, 0.12], [10, 0.08], [12, 0.05]];
  for (let k = 0; k < hs.length; k++) {
    const w = TAU * f0 * hs[k][0] / SR, a = hs[k][1], ph = hs[k][0] % 1 ? R.f() * TAU : 0;
    for (let i = 0; i < L; i++) ton[i] += a * Math.sin(w * i + ph);
  }
  const wA = TAU * 27.5 / SR, wB = TAU * 13.5 / SR, w0 = TAU * f0 / SR;
  for (let i = 0; i < L; i++) ton[i] *= 0.4 * (1 + 0.25 * Math.sin(wA * i) + 0.1 * Math.sin(wB * i));
  const exh = noise(D + XF, R.seed(), { type: 0, f0: 650, q: 0.7, ...flat });   // exhaust noise pulsed at the firing rate
  for (let i = 0; i < L; i++) { const p = 0.5 + 0.5 * Math.sin(w0 * i); exh[i] *= 0.3 * p * p; }
  sat(ton, 1.3); lp1(ton, 3500); lp1(exh, 3500);
  const out = mkLoopLin(ton, D, 0.06), nl = mkLoop(exh, D, XF);
  for (let i = 0; i < out.length; i++) out[i] += nl[i];
  return normTo(out, 0.85);
});

loopDef('ambience', { g: 0.12, rev: 0, bus: 'amb' }, (R) => {
  const D = 12, XF = 1.0, T = D + XF, L = N(T);
  const com = noise(T, R.seed(), { type: 0, f0: 380, q: 0.6, ...flat });        // distant traffic (shared)
  const wind = noise(T, R.seed(), { type: 1, f0: 650, q: 0.7, ...flat });       // faint wind
  const w = wobble(L, R.seed(), 0.25), w2 = wobble(L, R.seed(), 0.15);
  const ev = new Float32Array(L);                                               // very sparse far-away events
  const horn = (t, fa, fb, d, a) => {
    for (let e = 0; e < 3; e++) {                                               // with a couple of street echoes
      tone(ev, t + e * 0.27, d, fa, fa, a / (1 + e * 1.6), { wave: 3, a: 0.03, rel: 0.12 });
      tone(ev, t + e * 0.27, d, fb, fb, a / (1 + e * 1.6), { wave: 3, a: 0.03, rel: 0.12 });
    }
  };
  horn(3.1, 311, 392, 0.5, 0.05);
  horn(8.5, 277, 349, 0.22, 0.035);
  lp1(ev, 800); lp1(ev, 800);
  const gull = (t, n, a) => {
    for (let k = 0; k < n; k++) {
      const d = 0.2 + k * 0.03, t0 = t + k * 0.3, top = 1900 - k * 120;
      const s = osc(d, (tt) => top - 650 * Math.pow(tt / d, 0.7) + 180 * Math.sin(Math.PI * tt / d), 0, { wave: 3, a: 0.03, rel: 0.08 });
      for (let i = 0; i < s.length; i++) s[i] *= 0.7 + 0.3 * Math.sin(TAU * 27 * i / SR);
      lp1(s, 2600); lp1(s, 2600);
      add(ev, s, t0, a / (1 + k * 0.4));
      add(ev, s, t0 + 0.21, a * 0.3 / (1 + k * 0.4));
    }
  };
  gull(5.7, 3, 0.04);
  gull(10.3, 2, 0.028);
  const out = [];
  for (let c = 0; c < 2; c++) {
    const side = noise(T, R.seed(), { type: 0, f0: 420, q: 0.6, ...flat });
    const x = new Float32Array(L), pan = c ? 0.6 : 1;
    for (let i = 0; i < L; i++) {
      const sw = 0.8 + w[i] * 0.5;
      x[i] = (com[i] * 0.55 + side[i] * 0.6) * sw + wind[i] * 0.3 * (0.5 + Math.abs(w2[i])) * (c ? 1 : 0.8);
    }
    lp1(x, 5000); hp1(x, 25);
    const lp = mkLoop(x, D, XF);
    add(lp, ev, 0, pan);                                                        // events sit slightly left
    out.push(lp);
  }
  const m = Math.max(peakOf(out[0]), peakOf(out[1]));
  scale(out[0], 0.8 / m); scale(out[1], 0.8 / m);
  return out;
});

loopDef('wind', { g: 0.4, rev: 0 }, (R) => {
  const D = 4, XF = 0.5, T = D + XF, L = N(T), out = [];
  for (let c = 0; c < 2; c++) {
    const wa = wobble(L, R.seed(), 0.5), wb = wobble(L, R.seed(), 0.8);
    const x = noise(T, R.seed(), {
      type: 1, f0: (p) => 700 * Math.pow(2, 1.3 * wa[Math.min(L - 1, (p * L) | 0)]), fc: 700, q: 1.1, ...flat,
    });
    nz(x, 0, T, 0.12, R.seed(), { type: 2, f0: 2500, q: 0.7, ...flat });
    for (let i = 0; i < L; i++) x[i] *= 0.55 + Math.abs(wb[i]) * 1.1;
    lp1(x, 7000);
    out.push(mkLoop(x, D, XF));
  }
  const m = Math.max(peakOf(out[0]), peakOf(out[1]));
  scale(out[0], 0.85 / m); scale(out[1], 0.85 / m);
  return out;
});

loopDef('alarm_far', { g: 0.16, ref: 120, rev: 0.5 }, (R) => {
  // Distant siren wail: 850 +- 250 Hz, 3 s period -> exactly periodic over the 6 s loop.
  const D = 6, XF = 0.1, L = N(D + XF), x = new Float32Array(L);
  for (let i = 0; i < L; i++) {
    const t = i / SR, ph = 850 * t - (250 * 3 / TAU) * Math.cos(TAU * t / 3);
    const p = ph - Math.floor(ph);
    x[i] = (p < 0.5 ? 0.5 : -0.5) + (2 * p - 1) * 0.5;
  }
  lp1(x, 1100); lp1(x, 1100); lp1(x, 1600);
  const lp = mkLoopLin(x, D, XF), n = lp.length, out = new Float32Array(n);
  const d1 = N(0.19), d2 = N(0.41);                                             // city echoes (wrapped, stays periodic)
  for (let i = 0; i < n; i++) out[i] = lp[i] + 0.45 * lp[(i - d1 + n) % n] + 0.25 * lp[(i - d2 + n) % n];
  return normTo(out, 0.8);
});

// ---- music drum kit (pre-rendered) ----------------------------------------------------
const DRUMS = {
  kick: (R) => {
    const x = new Float32Array(N(0.4));
    tone(x, 0, 0.4, 155, 52, 1.2, { pt: 0.03, tau: 0.13, a: 0.001 });
    nz(x, 0, 0.02, 0.25, R.seed(), { type: 1, f0: 2800, q: 0.8, tau: 0.002, a: 0.0003 });
    sat(x, 1.3);
    return fin(x, 0.9, 0.0005, 0.05);
  },
  kickHard: (R) => {
    const x = new Float32Array(N(0.45));
    tone(x, 0, 0.45, 200, 54, 1.4, { pt: 0.026, tau: 0.13, a: 0.0008 });
    nz(x, 0, 0.03, 0.5, R.seed(), { type: 1, f0: 3200, q: 0.8, tau: 0.003, a: 0.0003 });
    nz(x, 0, 0.06, 0.3, R.seed(), { type: 0, f0: 500, tau: 0.012 });
    sat(x, 2.2);
    return fin(x, 0.9, 0.0004, 0.05);
  },
  snare: (R) => {
    const x = new Float32Array(N(0.32));
    tone(x, 0, 0.2, 240, 180, 0.8, { pt: 0.02, tau: 0.05, a: 0.0008 });
    tone(x, 0, 0.15, 410, 330, 0.4, { pt: 0.02, tau: 0.035, a: 0.0008 });
    nz(x, 0, 0.25, 0.8, R.seed(), { type: 1, f0: 1900, q: 0.6, tau: 0.075, a: 0.0005 });
    nz(x, 0, 0.2, 0.3, R.seed(), { type: 2, f0: 5000, q: 0.7, tau: 0.05, a: 0.0005 });
    nz(x, 0.01, 0.2, 0.26, R.seed(), { type: 1, f0: 1300, q: 0.5, env: [0, 0, 0.012, 1, 0.14, 0.75, 0.165, 0] });   // gated room
    sat(x, 1.4);
    lp1(x, 10000);
    return fin(x, 0.9, 0.0004, 0.03);
  },
  clap: (R) => {
    const x = new Float32Array(N(0.32));
    for (let i = 0; i < 4; i++) nz(x, i * 0.0115, 0.03, 0.8, R.seed(), { type: 1, f0: 1500 + i * 60, q: 1.4, tau: 0.005, a: 0.0006 });
    nz(x, 0.035, 0.25, 0.7, R.seed(), { type: 1, f0: 1400, q: 1.0, tau: 0.06, a: 0.001 });
    nz(x, 0.01, 0.2, 0.2, R.seed(), { type: 1, f0: 2200, q: 0.5, env: [0, 0, 0.012, 1, 0.14, 0.7, 0.165, 0] });     // gated room
    lp1(x, 9000);
    return fin(x, 0.9, 0.0005, 0.03);
  },
  hatC: (R) => {
    const x = new Float32Array(N(0.07));
    nz(x, 0, 0.07, 1, R.seed(), { type: 2, f0: 6000, q: 0.8, tau: 0.014, a: 0.0005 });
    nz(x, 0, 0.07, 0.4, R.seed(), { type: 1, f0: 8000, q: 2, tau: 0.02, a: 0.0005 });
    lp1(x, 9500); lp1(x, 9500);
    return fin(x, 0.9, 0.0004, 0.01);
  },
  hatO: (R) => {
    const x = new Float32Array(N(0.32));
    nz(x, 0, 0.32, 1, R.seed(), { type: 2, f0: 5500, q: 0.8, tau: 0.09, a: 0.001 });
    nz(x, 0, 0.32, 0.4, R.seed(), { type: 1, f0: 7500, q: 2, tau: 0.11, a: 0.001 });
    lp1(x, 9500); lp1(x, 9500);
    return fin(x, 0.9, 0.0005, 0.04);
  },
  rim: (R) => {
    const x = new Float32Array(N(0.09));
    modal(x, 0, 0.8, [[1720, 1, 0.011], [830, 0.6, 0.018], [2900, 0.3, 0.006]]);
    nz(x, 0, 0.01, 0.4, R.seed(), { type: 1, f0: 3000, q: 1, tau: 0.002, a: 0.0003 });
    return fin(x, 0.9, 0.0004, 0.01);
  },
  tom: (R) => {
    const x = new Float32Array(N(0.35));
    tone(x, 0, 0.35, 175, 105, 1, { pt: 0.04, tau: 0.11, a: 0.001 });
    nz(x, 0, 0.03, 0.25, R.seed(), { type: 1, f0: 1800, q: 0.8, tau: 0.004 });
    sat(x, 1.3);
    return fin(x, 0.9, 0.0005, 0.05);
  },
  shaker: (R) => {
    const x = new Float32Array(N(0.08));
    nz(x, 0, 0.08, 1, R.seed(), { type: 1, f0: 6200, q: 1.2, env: [0, 0, 0.018, 1, 0.08, 0] });
    lp1(x, 11000);
    return fin(x, 0.9, 0.002, 0.02);
  },
  crash: (R) => {
    const x = new Float32Array(N(1.7));
    nz(x, 0, 1.7, 1, R.seed(), { type: 2, f0: 4200, q: 0.7, tau: 0.42, a: 0.002 });
    nz(x, 0, 1.7, 0.5, R.seed(), { type: 1, f0: 7500, q: 1.5, tau: 0.5, a: 0.002 });
    nz(x, 0, 0.3, 0.5, R.seed(), { type: 1, f0: 1500, q: 0.6, tau: 0.05, a: 0.001 });
    lp1(x, 9500); lp1(x, 9500);
    return fin(x, 0.9, 0.001, 0.3);
  },
  riser: (R) => {
    const D = 1.1, x = new Float32Array(N(D));
    nz(x, 0, D, 1, R.seed(), { type: 1, f0: 400, f1: 6500, q: 2.2, shape: 1.3, env: [0, 0, 0.7, 0.35, D, 1], rel: 0.01 });
    nz(x, 0, D, 0.3, R.seed(), { type: 2, f0: 3000, q: 0.7, env: [0, 0, 0.8, 0.2, D, 1], rel: 0.01 });
    lp1(x, 10000);
    return fin(x, 0.9, 0.02, 0.012);
  },
  boom: (R) => {
    const x = new Float32Array(N(1.3));
    tone(x, 0, 1.3, 84, 42, 1.2, { pt: 0.1, tau: 0.42, a: 0.003 });
    nz(x, 0, 0.5, 0.4, R.seed(), { type: 0, f0: 400, f1: 120, tau: 0.1, a: 0.002 });
    sat(x, 1.3);
    return fin(x, 0.9, 0.002, 0.25);
  },
};

// ---- raw sample cache -----------------------------------------------------------------
// key "kind:name#v" -> { sr, len, nch, ch: Float32Array[] | null, buf: AudioBuffer | null }
const RAW = new Map();
const warned = {};
function warnOnce(key, msg) {
  if (warned[key]) return;
  warned[key] = 1;
  try { console.warn('[audio] ' + msg); } catch (e) { /* ignore */ }
}
function rawOf(kind, name, v) {
  const key = kind + ':' + name + '#' + v;
  let r = RAW.get(key);
  if (r) return r;
  let d;
  try {
    const R = RNG(hashStr(key) || 1);
    if (kind === 's') d = SOUNDS[name].gen(v, R);
    else if (kind === 'l') d = LOOPS[name].gen(R);
    else d = DRUMS[name](R);
  } catch (e) {
    warnOnce('gen:' + key, 'failed to generate ' + key + ': ' + (e && e.message));
    d = new Float32Array(64);
  }
  const ch = d instanceof Float32Array ? [d] : d;
  r = { sr: SR, len: ch[0].length, nch: ch.length, ch, buf: null };
  RAW.set(key, r);
  return r;
}

// -------------------------------------------------------------------------------------
// 4. Engine: context, buses, reverb, spatialization, voices
//
//   one-shot / loop voice -> sfxIn ----------------------------+
//                        \-> send[k] -> convolver -> return ---+-> compressor -> sfxGain -+
//   ambience loops -> ambBus (duckable) -----------------------+                          |
//   music synth -> musicIn -> lowpass (slow-mo) -> slowGain -> duckGain -> musicGain -----+-> master
//   master -> limiter -> soft clipper -> destination
// -------------------------------------------------------------------------------------
const MAX_VOICES = 48;          // global one-shot voice cap
const MAX_LIVE_LOOPS = 16;      // loops beyond this (quietest first) are virtualised
const MIN_GAIN = 0.003;         // sounds quieter than this are skipped
const MASTER_TRIM = 0.9;
const SFX_TRIM = 0.6;           // after the SFX compressor (which adds ~4 dB of make-up)
const MUSIC_TRIM = 0.26;        // keeps the music clearly under the effects (x default music volume 0.7)
const REVERB_RETURN = 0.8;
const SEND_LEVELS = [0.1, 0.18, 0.28, 0.4, 0.55, 0.75];

let ctx = null;
const E = {
  failed: false,
  vol: { master: 1, sfx: 1, music: 0.7 },
  timeScale: 1, rateMul: 1,
  lis: { x: 0, y: 0, z: 0, fx: 0, fy: 0, fz: -1, rx: 1, rz: 0 },
  voices: [], loops: [],
  userSuspended: false, resumeAt: -1e9, houseT: 0,
  n: {},                        // graph nodes
};
const SP = { g: 1, pan: 0, cut: 20000, d: 0 };   // scratch result of spatialize()

const perfNow = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
const isNum = (v) => typeof v === 'number' && isFinite(v);
function setT(param, value, tc, at) {            // smooth AudioParam change (never throws)
  try { param.setTargetAtTime(value, at === undefined ? ctx.currentTime : at, tc || 0.02); } catch (e) { try { param.value = value; } catch (e2) { /* ignore */ } }
}
function kill(node) { try { node.disconnect(); } catch (e) { /* ignore */ } }

// Stereo "street canyon" impulse response: a few discrete slap-backs + decorrelated noise tail
// with a two-slope exponential decay and a progressively closing lowpass. Unit energy per channel.
function makeImpulse(sr) {
  const n = Math.round(2.6 * sr), out = [];
  for (let c = 0; c < 2; c++) {
    const x = white(n, 9001 + c * 7717);
    let y1 = 0, y2 = 0, a = 1, energy = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      if ((i & 63) === 0) a = 1 - Math.exp(-TAU * (1100 + 8500 * Math.exp(-t / 0.55)) / sr);
      y1 += a * (x[i] - y1); y2 += a * (y1 - y2);
      const env = (0.8 * Math.exp(-t / 0.22) + 0.2 * Math.exp(-t / 0.5)) * (t < 0.035 ? t / 0.035 : 1) * (t > 2.45 ? (2.6 - t) / 0.15 : 1);
      x[i] = y2 * env;
      energy += x[i] * x[i];
    }
    const taps = c ? [0.021, 0.047, 0.083, 0.131, 0.197] : [0.017, 0.039, 0.071, 0.113, 0.173];
    const a0 = Math.sqrt(0.35 * energy / 1.6);
    for (let k = 0; k < taps.length; k++) {
      const i0 = Math.round(taps[k] * sr), g = a0 * (k & 1 ? -1 : 1) / (1 + k * 0.8);
      x[i0] += g * 0.6; x[i0 + 1] += g * 0.5; x[i0 + 2] += g * 0.3;      // slightly smeared (darker) reflections
    }
    let e2 = 0;
    for (let i = 0; i < n; i++) e2 += x[i] * x[i];
    scale(x, 1 / Math.sqrt(e2 + 1e-12));
    x[0] = 0;
    out.push(x);
  }
  return out;
}

function makeClipCurve() {
  // identity up to 0.8, then a smooth knee that never exceeds ~0.95 (final safety against clipping)
  const n = 2049, c = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1, ax = Math.abs(x);
    const y = ax <= 0.8 ? ax : 0.8 + 0.18 * Math.tanh((ax - 0.8) / 0.18);
    c[i] = x < 0 ? -y : y;
  }
  return c;
}

function buildGraph() {
  const n = E.n, dest = ctx.destination;
  n.master = ctx.createGain(); n.master.gain.value = E.vol.master * MASTER_TRIM;
  n.limiter = ctx.createDynamicsCompressor();
  n.limiter.threshold.value = -4; n.limiter.knee.value = 4; n.limiter.ratio.value = 16;
  n.limiter.attack.value = 0.002; n.limiter.release.value = 0.12;
  n.master.connect(n.limiter);
  let tail = n.limiter;
  if (ctx.createWaveShaper) {
    try {
      n.clip = ctx.createWaveShaper(); n.clip.curve = makeClipCurve();
      tail.connect(n.clip); tail = n.clip;
    } catch (e) { n.clip = null; }
  }
  tail.connect(dest);

  // SFX bus
  n.sfxIn = ctx.createGain();
  n.comp = ctx.createDynamicsCompressor();
  n.comp.threshold.value = -16; n.comp.knee.value = 10; n.comp.ratio.value = 2.5;
  n.comp.attack.value = 0.005; n.comp.release.value = 0.2;
  n.sfxGain = ctx.createGain(); n.sfxGain.gain.value = E.vol.sfx * SFX_TRIM;
  n.sfxIn.connect(n.comp); n.comp.connect(n.sfxGain); n.sfxGain.connect(n.master);
  n.ambBus = ctx.createGain(); n.ambBus.connect(n.sfxIn);

  // reverb
  n.sends = [];
  n.revIn = ctx.createGain();
  n.revOut = ctx.createGain(); n.revOut.gain.value = REVERB_RETURN;
  let rev = null;
  try {
    rev = ctx.createConvolver();
    rev.normalize = false;
    const ir = makeImpulse(ctx.sampleRate), b = ctx.createBuffer(2, ir[0].length, ctx.sampleRate);
    for (let c = 0; c < 2; c++) { if (b.copyToChannel) b.copyToChannel(ir[c], c); else b.getChannelData(c).set(ir[c]); }
    rev.buffer = b;
  } catch (e) { rev = null; warnOnce('reverb', 'reverb unavailable: ' + (e && e.message)); }
  n.convolver = rev;
  if (rev) { n.revIn.connect(rev); rev.connect(n.revOut); n.revOut.connect(n.sfxIn); }
  for (let i = 0; i < SEND_LEVELS.length; i++) {
    const s = ctx.createGain(); s.gain.value = SEND_LEVELS[i];
    s.connect(n.revIn); n.sends.push(s);
  }

  // music bus
  n.musicIn = ctx.createGain();
  n.musicLP = ctx.createBiquadFilter(); n.musicLP.type = 'lowpass'; n.musicLP.frequency.value = 20000; n.musicLP.Q.value = 0.6;
  n.musicSlow = ctx.createGain();
  n.musicDuck = ctx.createGain();
  n.musicGain = ctx.createGain(); n.musicGain.gain.value = E.vol.music * MUSIC_TRIM;
  n.musicIn.connect(n.musicLP); n.musicLP.connect(n.musicSlow); n.musicSlow.connect(n.musicDuck);
  n.musicDuck.connect(n.musicGain); n.musicGain.connect(n.master);
}

function sendIndex(amount) {
  if (!(amount >= 0.05) || !E.n.convolver) return -1;
  let best = 0, bd = 9;
  for (let i = 0; i < SEND_LEVELS.length; i++) { const d = Math.abs(SEND_LEVELS[i] - amount); if (d < bd) { bd = d; best = i; } }
  return best;
}

// AudioBuffer for a cached raw sound (context required).
function bufOf(kind, name, v) {
  let r = rawOf(kind, name, v);
  if (r.buf) return r.buf;
  let b;
  try {
    b = ctx.createBuffer(r.nch, r.len, r.sr);
  } catch (e) {                                   // exotic: context refuses that rate -> regenerate at its own rate
    RAW.delete(kind + ':' + name + '#' + v);
    r = rawOf(kind, name, v);
    b = ctx.createBuffer(r.nch, r.len, r.sr);
  }
  for (let c = 0; c < r.nch; c++) { if (b.copyToChannel) b.copyToChannel(r.ch[c], c); else b.getChannelData(c).set(r.ch[c]); }
  r.buf = b; r.ch = null;                         // the AudioBuffer owns the samples now
  return b;
}

// Distance attenuation, pan, distance lowpass for a world position -> SP
function spatialize(x, y, z, def) {
  const L = E.lis, dx = x - L.x, dy = y - L.y, dz = z - L.z;
  const d = Math.sqrt(dx * dx + dy * dy + dz * dz), ref = def.ref || 15;
  SP.d = d;
  SP.g = ref / (ref + (def.roll || 1) * Math.max(0, d - ref));
  let pan = d > 1e-3 ? (dx * L.rx + dz * L.rz) / d : 0;
  if (d < 2.5) pan *= d / 2.5;                    // very close sources collapse to the centre
  SP.pan = clamp(pan * 0.85, -0.85, 0.85);
  const k = clamp((d - (10 + ref * 0.5)) / (220 + ref * 2), 0, 1);
  SP.cut = 20000 * Math.pow(0.045, k);            // 20 kHz .. 900 Hz
  return SP;
}

function canSchedule() {
  if (!ctx) return false;
  if (ctx.state === 'running') return true;
  return !E.userSuspended && ctx.state !== 'closed' && perfNow() - E.resumeAt < 600;
}

// ---- one-shot voices -------------------------------------------------------------------
function releaseVoice(v) {
  if (v.done) return;
  v.done = true;
  v.def._active = Math.max(0, (v.def._active || 0) - 1);
  const i = E.voices.indexOf(v);
  if (i >= 0) { E.voices[i] = E.voices[E.voices.length - 1]; E.voices.pop(); }
}
function freeVoice(v) {
  releaseVoice(v);
  if (v.freed) return;
  v.freed = true;
  try { v.src.onended = null; } catch (e) { /* ignore */ }
  kill(v.src); kill(v.gn); if (v.out !== v.gn) kill(v.out); if (v.lp && v.lp !== v.out) kill(v.lp);
}
function stealVoice(v) {                          // fast fade, then stop
  const now = ctx.currentTime;
  releaseVoice(v);
  setT(v.gn.gain, 0, 0.008, now);
  try { v.src.stop(now + 0.05); } catch (e) { /* ignore */ }
}

function playSound(name, opts) {
  const def = SOUNDS[name];
  if (!def) { warnOnce('unk:' + name, 'unknown sound "' + name + '"'); return; }
  if (!canSchedule()) return;
  const o = opts || {}, now = ctx.currentTime;
  const vol = num(o.volume, 1);
  if (!(vol > 0)) return;
  let g = def.g * Math.min(vol, 4), pan = 0, cut = 20000, send = def.rev || 0;
  let delay = clamp(num(o.delay, 0), 0, 30);
  if (isNum(o.x) && isNum(o.z)) {
    spatialize(o.x, num(o.y, E.lis.y), o.z, def);
    g *= SP.g; pan = SP.pan; cut = SP.cut;
    if (def.prop) delay += Math.min(0.9, SP.d / 343);
    send = Math.min(0.75, send * (1 + 1.2 * (1 - SP.g)));
  }
  if (g < MIN_GAIN) return;
  const when = now + delay;
  if (def.iv && Math.abs(when - def._last) < def.iv) return;        // min re-trigger interval
  const score = g * (def.prio || 1);
  if ((def._active || 0) >= (def.max || 4)) {                       // per-sound cap: steal its oldest voice
    let old = null;
    for (let i = 0; i < E.voices.length; i++) { const v = E.voices[i]; if (v.def === def && (!old || v.t0 < old.t0)) old = v; }
    if (old) stealVoice(old); else def._active = 0;
  }
  if (E.voices.length >= MAX_VOICES) {                              // global cap: steal the weakest / oldest
    let weak = null, ws = Infinity;
    for (let i = 0; i < E.voices.length; i++) {
      const v = E.voices[i], s = v.score * (now > v.t0 + (v.end - v.t0) * 0.5 ? 0.4 : 1);
      if (s < ws) { ws = s; weak = v; }
    }
    if (!weak || ws > score) return;
    stealVoice(weak);
  }
  def._last = when;
  let vi = 0;
  if (def.n > 1) { vi = (Math.random() * def.n) | 0; if (vi === def._lv) vi = (vi + 1) % def.n; def._lv = vi; }
  const buffer = bufOf('s', name, vi);
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  const pv = def.pv === undefined ? 0.04 : def.pv;
  const base = isNum(o.pitch) && o.pitch > 0 ? clamp(o.pitch, 0.05, 8) : 1 + (Math.random() * 2 - 1) * pv;
  const rate = base * (def.lock ? E.timeScale : E.rateMul);
  src.playbackRate.value = rate;
  const gn = ctx.createGain();
  gn.gain.value = g;
  src.connect(gn);
  let out = gn, lp = null;
  if (cut < 16000) {
    lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = cut; lp.Q.value = 0.5;
    out.connect(lp); out = lp;
  }
  if (pan !== 0 && ctx.createStereoPanner) {
    const p = ctx.createStereoPanner(); p.pan.value = pan;
    out.connect(p); out = p;
  }
  out.connect(E.n.sfxIn);
  const si = sendIndex(send);
  if (si >= 0) out.connect(E.n.sends[si]);
  const dur = buffer.duration || (buffer.length / buffer.sampleRate);
  const v = { src, gn, out, lp, def, score, base, rate, t0: when, end: when + dur / rate, done: false, freed: false };
  def._active = (def._active || 0) + 1;
  E.voices.push(v);
  src.onended = () => freeVoice(v);
  src.start(when);
}

// ---- loops -----------------------------------------------------------------------------
// Loops are "virtual" objects; audio nodes only exist while the loop is audible (and among the
// MAX_LIVE_LOOPS loudest), so the game can keep dozens of positioned loops alive cheaply.
const DUMMY_HANDLE = Object.freeze({ setPosition() {}, setVolume() {}, setPitch() {}, stop() {} });

function loopTarget(L) {
  let g = L.def.g * L.vol, pan = 0, cut = 20000;
  if (L.spatial) { spatialize(L.x, L.y, L.z, L.def); g *= SP.g; pan = SP.pan; cut = SP.cut; }
  L.tg = g; L.tpan = pan; L.tcut = cut;
}

function spawnLoop(L) {
  const n = E.n, now = ctx.currentTime, def = L.def;
  const src = ctx.createBufferSource();
  src.buffer = bufOf('l', L.name, 0);
  src.loop = true;
  src.playbackRate.value = L.pitch * E.rateMul;
  const gn = ctx.createGain();
  gn.gain.value = 0;
  src.connect(gn);
  let out = gn;
  L.lp = L.pn = null;
  if (def.ref) {                                   // spatialisable loops get a lowpass + panner
    L.lp = ctx.createBiquadFilter(); L.lp.type = 'lowpass'; L.lp.frequency.value = L.tcut; L.lp.Q.value = 0.5;
    out.connect(L.lp); out = L.lp;
    if (ctx.createStereoPanner) { L.pn = ctx.createStereoPanner(); L.pn.pan.value = L.tpan; out.connect(L.pn); out = L.pn; }
  }
  out.connect(def.bus === 'amb' ? n.ambBus : n.sfxIn);
  const si = sendIndex(def.rev || 0);
  if (si >= 0) out.connect(n.sends[si]);
  const dur = src.buffer.duration || (src.buffer.length / src.buffer.sampleRate) || 1;
  src.start(now, Math.random() * dur * 0.98);      // random phase so equal loops never comb
  setT(gn.gain, L.tg, Math.max(0.004, L.fadeIn / 3), now);
  L.fadeIn = 0.25;                                 // later re-spawns (virtual -> live) use a soft fade
  L.cg = L.tg; L.cpan = L.tpan; L.ccut = L.tcut;
  L.src = src; L.gn = gn; L.live = true; L.quiet = 0;
}

function unspawnLoop(L, fade) {
  if (!L.live) return;
  L.live = false;
  const now = ctx.currentTime, f = Math.max(0.01, fade), nodes = [L.src, L.gn, L.lp, L.pn], src = L.src;
  setT(L.gn.gain, 0, f / 5, now);
  src.onended = () => { for (let i = 0; i < nodes.length; i++) if (nodes[i]) kill(nodes[i]); };
  try { src.stop(now + f * 1.2 + 0.05); } catch (e) { /* ignore */ }
  L.src = L.gn = L.lp = L.pn = null;
}

function refreshLoop(L) {
  if (!L.live) return;
  const now = ctx.currentTime;
  if (Math.abs(L.tg - L.cg) > 0.001 + L.cg * 0.01) { setT(L.gn.gain, L.tg, 0.05, now); L.cg = L.tg; }
  if (L.pn && Math.abs(L.tpan - L.cpan) > 0.01) { setT(L.pn.pan, L.tpan, 0.05, now); L.cpan = L.tpan; }
  if (L.lp && Math.abs(L.tcut - L.ccut) > L.ccut * 0.03) { setT(L.lp.frequency, L.tcut, 0.08, now); L.ccut = L.tcut; }
}

function liveLoops() { let c = 0; for (let i = 0; i < E.loops.length; i++) if (E.loops[i].live) c++; return c; }

function updateLoops(dt) {
  const loops = E.loops;
  if (!loops.length || ctx.state === 'closed') return;
  let aud = 0;
  for (let i = 0; i < loops.length; i++) {
    const L = loops[i];
    loopTarget(L);
    L.want = L.tg >= MIN_GAIN;
    if (L.want) aud++;
  }
  if (aud > MAX_LIVE_LOOPS) {                      // keep only the loudest ones alive
    const sorted = loops.filter((l) => l.want).sort((a, b) => b.tg * (b.def.prio || 1) - a.tg * (a.def.prio || 1));
    for (let i = MAX_LIVE_LOOPS; i < sorted.length; i++) sorted[i].want = false;
  }
  for (let i = 0; i < loops.length; i++) {
    const L = loops[i];
    if (L.want) {
      L.quiet = 0;
      if (!L.live) spawnLoop(L); else refreshLoop(L);
    } else if (L.live) {
      L.quiet += dt;
      refreshLoop(L);
      if (L.quiet > 0.35) unspawnLoop(L, 0.15);
    }
  }
}

function startLoop(name, opts) {
  const def = LOOPS[name];
  if (!def) { warnOnce('unkloop:' + name, 'unknown loop "' + name + '"'); return DUMMY_HANDLE; }
  if (E.loops.length >= 256) { warnOnce('loopcap', 'too many loops alive (are handles being leaked?)'); return DUMMY_HANDLE; }
  const o = opts || {};
  const L = {
    def, name,
    vol: clamp(num(o.volume, 1), 0, 4), pitch: clamp(num(o.pitch, 1), 0.05, 8), fadeIn: clamp(num(o.fadeIn, 0.1), 0, 30),
    spatial: !!def.ref && isNum(o.x) && isNum(o.z), x: num(o.x, 0), y: num(o.y, E.lis.y), z: num(o.z, 0),
    live: false, stopped: false, want: false, quiet: 0,
    tg: 0, tpan: 0, tcut: 20000, cg: 0, cpan: 0, ccut: 20000, src: null, gn: null, lp: null, pn: null,
  };
  E.loops.push(L);
  const touch = () => {
    if (!ctx || !L.live) return;
    try { loopTarget(L); refreshLoop(L); } catch (e) { /* ignore */ }
  };
  const handle = {
    setPosition(x, y, z) {
      if (L.stopped || !def.ref || !isNum(x) || !isNum(z)) return;
      L.x = x; L.y = num(y, L.y); L.z = z; L.spatial = true;
      touch();
    },
    setVolume(v) {
      if (L.stopped || !isNum(v)) return;
      L.vol = clamp(v, 0, 4);
      touch();
    },
    setPitch(p) {
      if (L.stopped || !isNum(p) || !(p > 0)) return;
      L.pitch = clamp(p, 0.05, 8);
      if (ctx && L.live) setT(L.src.playbackRate, L.pitch * E.rateMul, 0.03);
    },
    stop(fadeSec) {
      if (L.stopped) return;
      L.stopped = true;
      const i = E.loops.indexOf(L);
      if (i >= 0) E.loops.splice(i, 1);
      if (ctx && L.live) { try { unspawnLoop(L, clamp(num(fadeSec, 0.2), 0, 30)); } catch (e) { /* ignore */ } }
    },
  };
  if (ctx && ctx.state !== 'closed') {
    try {
      loopTarget(L);
      if (L.tg >= MIN_GAIN && liveLoops() < MAX_LIVE_LOOPS) spawnLoop(L);
    } catch (e) { warnOnce('loop', 'startLoop failed: ' + (e && e.message)); }
  }
  return handle;
}

// ---- listener / volumes / time scale / ducking -----------------------------------------
function setListener(px, py, pz, fx, fy, fz) {
  const L = E.lis;
  if (isNum(px) && isNum(py) && isNum(pz)) { L.x = px; L.y = py; L.z = pz; }
  if (isNum(fx) && isNum(fz)) {
    const len = Math.sqrt(fx * fx + fz * fz);
    if (len > 1e-4) { L.fx = fx / len; L.fz = fz / len; L.fy = num(fy, 0); L.rx = -L.fz; L.rz = L.fx; }   // right = forward x up
  }
}

function setVolume(which, v) {
  E.vol[which] = clamp(num(v, E.vol[which]), 0, 1);
  if (!ctx) return;
  const n = E.n;
  if (which === 'master') setT(n.master.gain, E.vol.master * MASTER_TRIM, 0.02);
  else if (which === 'sfx') setT(n.sfxGain.gain, E.vol.sfx * SFX_TRIM, 0.02);
  else setT(n.musicGain.gain, E.vol.music * MUSIC_TRIM, 0.02);
}

function setTimeScale(s) {
  if (!isNum(s)) return;
  s = clamp(s, 0.1, 2);
  if (Math.abs(s - E.timeScale) < 1e-4) return;
  E.timeScale = s;
  E.rateMul = Math.pow(s, 0.6);
  if (!ctx) return;
  const now = ctx.currentTime;
  for (let i = 0; i < E.loops.length; i++) {
    const L = E.loops[i];
    if (L.live) setT(L.src.playbackRate, L.pitch * E.rateMul, 0.06, now);
  }
  for (let i = 0; i < E.voices.length; i++) {      // tails of playing one-shots bend with the slow motion too
    const v = E.voices[i], r = v.base * (v.def.lock ? s : E.rateMul);
    if (r === v.rate) continue;
    v.end = now + Math.max(0, v.end - now) * v.rate / r;
    v.rate = r;
    setT(v.src.playbackRate, r, 0.06, now);
  }
  const slow = s < 0.999, k = clamp(s, 0.2, 1);    // bullet time: music gets dull and a little quieter
  setT(E.n.musicLP.frequency, slow ? clamp(20000 * k * k, 500, 20000) : 20000, 0.12, now);
  setT(E.n.musicSlow.gain, slow ? 0.6 + 0.4 * k : 1, 0.12, now);
}

function duck(amount, seconds) {
  if (!ctx) return;
  const a = clamp(num(amount, 0.6), 0, 1), s = clamp(num(seconds, 1.5), 0.05, 30), now = ctx.currentTime;
  const params = [E.n.musicDuck.gain, E.n.ambBus.gain];
  for (let i = 0; i < params.length; i++) {
    const p = params[i];
    try { p.cancelScheduledValues(now); } catch (e) { /* ignore */ }
    setT(p, 1 - a, 0.035, now);                    // fast dip ...
    setT(p, 1, s * 0.25, now + 0.12 + s * 0.2);    // ... hold, then recover within ~`seconds`
  }
}

function resume() {
  E.userSuspended = false;
  E.resumeAt = perfNow();
  if (!ctx || ctx.state === 'running' || ctx.state === 'closed' || !ctx.resume) return;
  try { const p = ctx.resume(); if (p && p.catch) p.catch(() => {}); } catch (e) { /* ignore */ }
}
function suspend() {
  E.userSuspended = true;
  if (!ctx || ctx.state !== 'running' || !ctx.suspend) return;
  try { const p = ctx.suspend(); if (p && p.catch) p.catch(() => {}); } catch (e) { /* ignore */ }
}

function update(dt) {
  if (!ctx) return;
  dt = clamp(num(dt, 0.016), 0, 0.25);
  updateLoops(dt);
  E.houseT += dt;
  if (E.houseT < 0.5) return;
  E.houseT = 0;                                    // housekeeping: reap voices whose 'ended' never arrived
  const now = ctx.currentTime;
  for (let i = E.voices.length - 1; i >= 0; i--) {
    const v = E.voices[i];
    if (now > v.end + 1.5) { try { v.src.stop(); } catch (e) { /* ignore */ } freeVoice(v); }
  }
}

function init() {
  if (ctx) return true;
  if (E.failed) return false;
  const G = typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : null);
  const AC = G && (G.AudioContext || G.webkitAudioContext);
  if (!AC) { E.failed = true; return false; }
  let c = null;
  try {
    try { c = new AC({ latencyHint: 'interactive' }); } catch (e) { c = new AC(); }
    ctx = c;
    if (isNum(ctx.sampleRate) && ctx.sampleRate >= 8000) SR = ctx.sampleRate;
    buildGraph();
  } catch (e) {
    ctx = null;
    E.tries = (E.tries || 0) + 1;
    if (E.tries >= 3) E.failed = true;
    try { if (c && c.close) c.close(); } catch (e2) { /* ignore */ }
    warnOnce('init', 'WebAudio init failed: ' + (e && e.message));
    return false;
  }
  E.resumeAt = perfNow();
  try { if (ctx.state !== 'running' && ctx.resume) { const p = ctx.resume(); if (p && p.catch) p.catch(() => {}); } } catch (e) { /* ignore */ }
  if (!E.autoResume && typeof window !== 'undefined' && window.addEventListener) {
    // browsers may keep the context suspended until a gesture arrives; keep nudging it
    E.autoResume = true;
    const h = () => { if (ctx && !E.userSuspended && ctx.state !== 'running' && ctx.state !== 'closed') resume(); };
    try {
      window.addEventListener('pointerdown', h, true);
      window.addEventListener('keydown', h, true);
      window.addEventListener('touchstart', h, true);
    } catch (e) { /* ignore */ }
  }
  try { updateLoops(0); } catch (e) { /* ignore */ }
  try { if (M.want) musicStart(); } catch (e) { /* ignore */ }
  return true;
}

// -------------------------------------------------------------------------------------
// 5. Adaptive procedural music: original synthwave in A minor, 108 BPM, 16th-note grid.
//    A small persistent synth graph (pad, sub, bass, arp, lead, delay) + pre-rendered drums,
//    driven by a lookahead scheduler. Layers are weighted by the smoothed intensity.
// -------------------------------------------------------------------------------------
const BPM = 108, STEP = 60 / BPM / 4;             // one 16th note in seconds

// chords: bass root (MIDI), 4-note pad voicing, 6 ascending arp tones
const CH = {
  Am: { root: 33, pad: [57, 60, 64, 67], arp: [57, 60, 64, 69, 72, 76] },
  F: { root: 29, pad: [57, 60, 65, 67], arp: [57, 60, 65, 69, 72, 77] },
  C: { root: 36, pad: [55, 60, 64, 67], arp: [55, 60, 64, 67, 72, 76] },
  G: { root: 31, pad: [55, 59, 62, 67], arp: [55, 59, 62, 67, 71, 74] },
  Dm: { root: 38, pad: [57, 60, 62, 65], arp: [57, 62, 65, 69, 74, 77] },
  E: { root: 28, pad: [56, 59, 64, 68], arp: [56, 59, 64, 68, 71, 76] },
  Em: { root: 28, pad: [55, 59, 64, 67], arp: [55, 59, 64, 67, 71, 76] },
};

// 8-bar sections: chord per bar + lead motif as [step (0..127), midi, length in steps]
const SECTIONS = {
  A: {
    chords: ['Am', 'Am', 'F', 'F', 'C', 'C', 'G', 'G'],
    lead: [[0, 76, 6], [6, 74, 2], [8, 72, 4], [12, 69, 4], [16, 72, 6], [22, 71, 2], [24, 69, 8],
      [32, 77, 6], [38, 76, 2], [40, 72, 4], [44, 69, 4], [48, 72, 4], [52, 74, 4], [56, 76, 8],
      [64, 79, 6], [70, 76, 2], [72, 74, 4], [76, 72, 4], [80, 76, 6], [86, 74, 2], [88, 72, 8],
      [96, 74, 6], [102, 71, 2], [104, 67, 4], [108, 71, 4], [112, 74, 4], [116, 76, 4], [120, 71, 6]],
  },
  B: {
    chords: ['Dm', 'Dm', 'F', 'F', 'Am', 'Am', 'E', 'E'],
    lead: [[0, 77, 6], [6, 76, 2], [8, 74, 4], [12, 69, 4], [16, 74, 6], [22, 76, 2], [24, 77, 8],
      [32, 81, 6], [38, 79, 2], [40, 77, 4], [44, 72, 4], [48, 77, 4], [52, 76, 4], [56, 72, 8],
      [64, 76, 6], [70, 72, 2], [72, 69, 4], [76, 72, 4], [80, 76, 6], [86, 74, 2], [88, 72, 8],
      [96, 71, 6], [102, 76, 2], [104, 80, 4], [108, 76, 4], [112, 80, 4], [116, 83, 4], [120, 76, 6]],
  },
  C: {
    chords: ['Am', 'Am', 'Em', 'Em', 'F', 'F', 'G', 'G'],
    lead: [[0, 69, 4], [4, 72, 4], [8, 76, 8], [16, 74, 4], [20, 72, 4], [24, 69, 8],
      [32, 67, 4], [36, 71, 4], [40, 76, 8], [48, 74, 4], [52, 71, 4], [56, 67, 8],
      [64, 69, 4], [68, 72, 4], [72, 77, 8], [80, 76, 4], [84, 72, 4], [88, 69, 8],
      [96, 71, 4], [100, 74, 4], [104, 79, 8], [112, 77, 4], [116, 76, 4], [120, 74, 6]],
  },
};
for (const k in SECTIONS) {                        // step -> note lookup
  const s = SECTIONS[k];
  s.leadAt = new Array(128).fill(null);
  for (let i = 0; i < s.lead.length; i++) s.leadAt[s.lead[i][0]] = s.lead[i];
}
const FORM = ['A', 'A', 'B', 'A', 'C', 'A', 'B', 'C'];   // 64-bar cycle; details are re-rolled every section

const ARPS = [                                     // index into chord.arp per 16th, -1 = rest
  [0, 1, 2, 3, 4, 5, 4, 3, 0, 1, 2, 3, 4, 5, 4, 3],
  [0, 2, 1, 3, 2, 4, 3, 5, 4, 2, 3, 1, 2, 0, 1, 2],
  [0, 3, 5, 3, 1, 4, 5, 4, 0, 3, 5, 3, 2, 4, 5, 4],
  [0, -1, 2, 3, -1, 5, 3, 2, 0, -1, 2, 3, -1, 5, 4, 3],
  [5, 4, 3, 2, 1, 0, 1, 2, 5, 4, 3, 2, 3, 4, 5, 4],
];
const BASSP = [                                    // semitone offset from the root on each 8th
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 12, 0, 0, 0, 12],
  [0, 0, 12, 0, 0, 7, 0, 12],
  [0, 12, 0, 12, 0, 12, 0, 12],
];
const PERC = [0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1, 0];

const M = {
  want: false, playing: false, timer: null, g: null,
  step: 0, nextT: 0, secIdx: -1, sec: null, chord: null,
  target: 0.3, I: 0.3, lastWall: 0, rng: RNG(0xC0FFEE),
};
const sstep = (x, a, b) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

function musicBuild() {
  const g = { nodes: [], oscs: [] }, now = ctx.currentTime;
  const keep = (n) => { g.nodes.push(n); return n; };
  const G = (v) => { const n = ctx.createGain(); n.gain.value = v; return keep(n); };
  const O = (type, f, det) => {
    const o = ctx.createOscillator();
    o.type = type; o.frequency.value = f; if (det) o.detune.value = det;
    o.start(now); g.oscs.push(o);
    return o;
  };
  const F = (type, f, q) => { const n = ctx.createBiquadFilter(); n.type = type; n.frequency.value = f; n.Q.value = q; return keep(n); };
  const P = (pan) => {
    if (!ctx.createStereoPanner) return G(1);
    const n = ctx.createStereoPanner(); n.pan.value = pan; return keep(n);
  };
  const chain = (...ns) => { for (let i = 0; i < ns.length - 1; i++) ns[i].connect(ns[i + 1]); return ns[ns.length - 1]; };

  g.out = G(0);                                    // start / stop fades
  g.intro = F('lowpass', 18000, 0.7);              // opening filter sweep (via detune, in cents)
  g.mix = G(1);
  g.pump = G(1);                                   // sidechain-style pumping for pad + bass
  chain(g.pump, g.mix, g.intro, g.out, E.n.musicIn);

  // warm pad: 4 notes x 2 detuned saws, spread left / right, slow-moving lowpass
  g.padF = F('lowpass', 700, 0.8);
  g.padVCA = G(1);
  g.padLvl = G(0.9);
  chain(g.padF, g.padVCA, g.padLvl, g.pump);
  const padL = P(-0.8), padR = P(0.8);
  padL.connect(g.padF); padR.connect(g.padF);
  g.pad = [];
  for (let i = 0; i < 4; i++) {
    for (let k = 0; k < 2; k++) {
      const o = O('sawtooth', 220, k ? 8 : -8);
      chain(o, G(0.11), k ? padR : padL);
      g.pad.push(o);
    }
  }
  chain(O('sine', 0.08), G(450), g.padF.detune);   // slow filter LFO (+-450 cents)

  // sub bass on the root
  g.sub = O('sine', 55);
  g.subVCA = G(0);
  chain(g.sub, g.subVCA, g.pump);

  // pulsing bass: saw + square through an enveloped lowpass
  g.bassA = O('sawtooth', 110); g.bassB = O('square', 110, 6);
  g.bassF = F('lowpass', 300, 4);
  g.bassVCA = G(0);
  g.bassLvl = G(0);
  chain(g.bassA, G(0.6), g.bassF); chain(g.bassB, G(0.3), g.bassF);
  chain(g.bassF, g.bassVCA, g.bassLvl, g.pump);

  // ping-pong-ish delay (dotted 8th), darkened feedback
  g.send = G(1);
  if (ctx.createDelay) {
    const dL = keep(ctx.createDelay(1.5)), dR = keep(ctx.createDelay(1.5));
    dL.delayTime.value = STEP * 3; dR.delayTime.value = STEP * 3;
    const wet = G(0.6);
    chain(g.send, F('lowpass', 2800, 0.5), dL, P(-0.8), wet, g.mix);
    chain(dL, G(0.42), dR, P(0.8), wet);
    chain(dR, G(0.42), dL);
  }

  // plucky arp
  g.arpA = O('sawtooth', 440); g.arpB = O('square', 880);
  g.arpF = F('lowpass', 1200, 3);
  g.arpVCA = G(0);
  g.arpLvl = G(0);
  chain(g.arpA, G(0.6), g.arpF); chain(g.arpB, G(0.22), g.arpF);
  chain(g.arpF, g.arpVCA, g.arpLvl, P(0.3), g.mix);
  chain(g.arpLvl, G(0.5), g.send);

  // lead: saw + square with delayed vibrato
  g.leadA = O('sawtooth', 440, -6); g.leadB = O('square', 440, 7);
  g.vib = G(0);                                    // vibrato depth in cents
  chain(O('sine', 5.4), g.vib);
  g.vib.connect(g.leadA.detune); g.vib.connect(g.leadB.detune);
  g.leadF = F('lowpass', 2400, 1.5);
  g.leadVCA = G(0);
  g.leadLvl = G(0);
  chain(g.leadA, G(0.55), g.leadF); chain(g.leadB, G(0.3), g.leadF);
  chain(g.leadF, g.leadVCA, g.leadLvl, P(-0.12), g.mix);
  chain(g.leadLvl, G(0.45), g.send);

  // drums
  g.drum = G(1); g.drum.connect(g.mix);
  g.hat = P(0.3); g.hat.connect(g.drum);
  g.perc = P(-0.4); g.perc.connect(g.drum);
  return g;
}

function musicDestroy(g) {
  const now = ctx ? ctx.currentTime : 0;
  for (let i = 0; i < g.oscs.length; i++) { try { g.oscs[i].stop(now); } catch (e) { /* ignore */ } kill(g.oscs[i]); }
  for (let i = 0; i < g.nodes.length; i++) kill(g.nodes[i]);
}

function drumHit(name, t, vel, dest, rate) {
  if (!(vel > 0.004)) return;
  const src = ctx.createBufferSource();
  src.buffer = bufOf('d', name, 0);
  if (rate) src.playbackRate.value = rate;
  const gn = ctx.createGain();
  gn.gain.value = vel;
  src.connect(gn); gn.connect(dest);
  src.onended = () => { kill(src); kill(gn); };
  src.start(t);
}

function musicNewSection(idx) {
  const R = M.rng, prev = M.sec, name = FORM[idx % FORM.length];
  M.sec = {
    def: SECTIONS[name], name,
    arp: prev ? (prev.arp + 1 + R.i(ARPS.length - 1)) % ARPS.length : 0,   // never the same pattern twice in a row
    bass: R.i(BASSP.length),
    leadMode: idx <= 0 ? 0 : R.i(4),               // 0 full motif, 1 call & response, 2 octave lift at the end, 3 enters half way
    breakdown: idx > 0 && R.f() < 0.22,            // drums drop out for the first two bars
    sweep: R.f() < 0.5,                            // pad filter opens towards the end of the section
    hatVar: R.i(3), fill: R.i(3),
    arpOct: R.f() < 0.3 ? 12 : 0,
  };
}

// Schedule everything that happens on 16th-note `s` at context time `t`.
// `late` steps (scheduler hiccup) only keep the harmonic state up to date and drop their notes.
function musicStep(s, t, late) {
  const g = M.g, st = s & 15, bar = s >> 4, sb = bar & 7, secIdx = s >> 7;
  if (secIdx !== M.secIdx) { M.secIdx = secIdx; musicNewSection(secIdx); }
  const sec = M.sec, def = sec.def, chord = CH[def.chords[sb]];
  const I = M.I, wP = sstep(I, 0.12, 0.24), wM = sstep(I, 0.37, 0.5), wH = sstep(I, 0.66, 0.8);
  const now = ctx.currentTime, tt = Math.max(t, now + 0.005);

  if (M.chord !== chord) {                         // chord change: glide the pad, re-swell softly
    M.chord = chord;
    for (let i = 0; i < 4; i++) {
      const f = mtof(chord.pad[i]);
      g.pad[i * 2].frequency.setTargetAtTime(f, tt, 0.02);
      g.pad[i * 2 + 1].frequency.setTargetAtTime(f, tt, 0.02);
    }
    g.sub.frequency.setTargetAtTime(mtof(chord.root), tt, 0.03);
    g.padVCA.gain.setTargetAtTime(0.6, Math.max(now, tt - 0.05), 0.025);
    g.padVCA.gain.setTargetAtTime(1, tt + 0.03, 0.3);
  }
  if ((st & 3) === 0) {                            // every beat: layer levels + filter movement follow the intensity
    const sweepK = sec.sweep && sb >= 6 ? 1 + (sb - 5 + st / 16) * 0.55 : 1;
    setT(g.padF.frequency, (650 + 1700 * I + 1400 * wH) * sweepK, 0.6, tt);
    setT(g.padLvl.gain, 0.95 - 0.25 * wM, 0.5, tt);
    setT(g.subVCA.gain, 0.1 - 0.04 * wP, 0.5, tt);
    setT(g.bassLvl.gain, 0.3 * wP, 0.45, tt);
    setT(g.arpLvl.gain, 0.5 * wM, 0.45, tt);
    setT(g.leadLvl.gain, 0.28 * wH, 0.45, tt);
  }
  if (late) return;

  const drums = !(sec.breakdown && sb < 2);
  const lastBar = sb === 7, phraseEnd = sb === 3 || sb === 7;

  // --- transitions ---
  if (lastBar && st === 8) drumHit('riser', t, 0.09 + 0.08 * wM, g.drum);
  if ((s & 127) === 0 && s > 0) {
    drumHit('crash', t, 0.07 + 0.11 * wM, g.hat);
    drumHit('boom', t, 0.14 + 0.14 * wP, g.drum);
  }

  // --- kick (four on the floor) + sidechain pump ---
  if (wP > 0.02 && drums) {
    let kv = 0;
    if ((st & 3) === 0) kv = 1;
    else if (wH > 0.3 && st === 14 && (bar & 1)) kv = 0.7;
    else if (wH > 0.3 && st === 10 && sec.fill === 2 && (bar & 3) === 3) kv = 0.65;
    if (lastBar && st > 12 && wM > 0.3) kv = 0;    // leave room for the fill
    if (kv) {
      drumHit('kick', t, 0.36 * kv * wP * (1 - 0.7 * wH), g.drum);
      drumHit('kickHard', t, 0.36 * kv * wH, g.drum);
      const depth = 0.12 * wP + 0.45 * wH;
      g.pump.gain.setTargetAtTime(1 - depth, t, 0.006);
      g.pump.gain.setTargetAtTime(1, t + 0.04, 0.085);
    }
  }

  // --- hats ---
  if (wP > 0.02 && drums) {
    if (wM > 0.3 && (st & 3) === 2) drumHit('hatO', t, 0.2 * wM, g.hat);
    else if ((st & 1) === 0) drumHit('hatC', t, ((st & 3) === 2 ? 0.28 : 0.2) * wP, g.hat);
    else if (wM > 0.2 && (sec.hatVar !== 0 || (st & 3) === 3)) drumHit('hatC', t, 0.1 * wM * (0.7 + 0.6 * M.rng.f()), g.hat, 1.06);
  }

  // --- snare / clap on 2 and 4, fills at phrase ends ---
  if (wM > 0.02 && drums) {
    if (st === 4 || st === 12) {
      drumHit('snare', t, 0.3 * wM, g.drum);
      drumHit('clap', t, 0.18 * wM, g.perc);
    } else if (phraseEnd && st > 12) {
      if (sec.fill === 0) drumHit('snare', t, (0.12 + 0.06 * (st - 12)) * wM, g.drum, 1.04);
      else if (sec.fill === 1 && st >= 14) drumHit('snare', t, 0.2 * wM, g.drum);
      else if (sec.fill === 2) drumHit('tom', t, 0.26 * wM, g.perc, 1.3 - 0.15 * (st - 13));
    }
  }

  // --- extra percussion at high intensity ---
  if (wH > 0.02 && drums) {
    if (PERC[st]) drumHit('rim', t, 0.16 * wH, g.perc);
    if (st & 1) drumHit('shaker', t, 0.09 * wH, g.hat);
  }

  // --- pulsing 8th-note bass ---
  if (wP > 0.02 && (st & 1) === 0) {
    const f = mtof(chord.root + 12 + BASSP[sec.bass][st >> 1]), acc = (st & 3) === 0 ? 1 : 0.8;
    g.bassA.frequency.setValueAtTime(f, t);
    g.bassB.frequency.setValueAtTime(f, t);
    g.bassF.frequency.setTargetAtTime((500 + 900 * I + 900 * wH) * acc, t, 0.004);
    g.bassF.frequency.setTargetAtTime(260 + 240 * I, t + 0.025, 0.06);
    g.bassVCA.gain.setTargetAtTime(acc, t, 0.004);
    g.bassVCA.gain.setTargetAtTime(0, t + STEP * 1.15, 0.03);
  }

  // --- 16th-note arp ---
  if (wM > 0.02) {
    const idx = ARPS[sec.arp][st];
    if (idx >= 0) {
      const f = mtof(chord.arp[idx] + sec.arpOct), acc = (st & 3) === 0 ? 1 : (st & 1) ? 0.7 : 0.85;
      g.arpA.frequency.setValueAtTime(f, t);
      g.arpB.frequency.setValueAtTime(f * 2, t);
      g.arpF.frequency.setTargetAtTime(1500 + 2600 * I * acc, t, 0.003);
      g.arpF.frequency.setTargetAtTime(1000 + 700 * I, t + 0.02, 0.06);
      g.arpVCA.gain.setTargetAtTime(acc, t, 0.003);
      g.arpVCA.gain.setTargetAtTime(0, t + 0.06, 0.045);
    }
  }

  // --- lead motif ---
  if (wH > 0.02) {
    const nt = def.leadAt[s & 127], mode = sec.leadMode;
    const on = mode === 1 ? (sb & 3) < 2 : mode === 3 ? sb >= 4 : true;
    if (nt && on) {
      let m = nt[1];
      if (mode === 2 && sb >= 6 && m <= 76) m += 12;
      const f = mtof(m), dur = nt[2] * STEP;
      g.leadA.frequency.setTargetAtTime(f, t, 0.012);
      g.leadB.frequency.setTargetAtTime(f, t, 0.012);
      g.leadVCA.gain.setTargetAtTime(1, t, 0.012);
      g.leadVCA.gain.setTargetAtTime(0, t + dur - 0.045, 0.05);
      g.leadF.frequency.setTargetAtTime(3000 + 1500 * wH, t, 0.01);
      g.leadF.frequency.setTargetAtTime(2400, t + 0.08, 0.2);
      g.vib.gain.setTargetAtTime(0, t, 0.01);
      if (nt[2] >= 6) g.vib.gain.setTargetAtTime(22, t + 0.25, 0.15);
    }
  }
}

function musicTick() {
  if (!M.playing || !ctx || !M.g) return;
  const wall = perfNow(), dtw = clamp((wall - M.lastWall) / 1000, 0, 0.5);
  M.lastWall = wall;
  M.I += (M.target - M.I) * (1 - Math.exp(-dtw / 0.9));          // intensity smoothing (~2 s to settle)
  if (ctx.state !== 'running') return;
  const now = ctx.currentTime;
  const hidden = typeof document !== 'undefined' && document.hidden;
  const ahead = hidden ? 1.3 : 0.12;                             // timers are throttled to ~1 Hz in hidden tabs
  if (M.nextT < now - 0.5) {                                     // fell far behind: jump ahead, never catch up
    const skip = Math.ceil((now + 0.03 - M.nextT) / STEP);
    M.step += skip; M.nextT += skip * STEP;
  }
  let guard = 0;
  while (M.nextT < now + ahead && guard++ < 48) {
    try { musicStep(M.step, M.nextT, M.nextT < now - 0.01); } catch (e) { warnOnce('music', 'music scheduler error: ' + (e && e.message)); }
    M.step++; M.nextT += STEP;
  }
}

function musicStart() {
  M.want = true;
  if (M.playing || !ctx || ctx.state === 'closed') return;      // without a context it starts from init()
  try {
    const g = musicBuild(), now = ctx.currentTime;
    M.g = g; M.playing = true;
    M.step = 0; M.secIdx = -1; M.sec = null; M.chord = null;
    M.nextT = now + 0.1; M.lastWall = perfNow(); M.I = M.target;
    g.out.gain.setTargetAtTime(1, now, 0.3);                     // fade in ...
    g.intro.detune.value = -7200;                                // ... while the filter opens from ~280 Hz
    g.intro.detune.setTargetAtTime(0, now + 0.2, 1.2);
    M.timer = setInterval(musicTick, 25);
    if (M.timer && M.timer.unref) M.timer.unref();
    musicTick();
  } catch (e) {
    M.playing = false; M.g = null;
    warnOnce('mstart', 'music start failed: ' + (e && e.message));
  }
}

function musicStop(fadeSec) {
  M.want = false;
  if (!M.playing) return;
  M.playing = false;
  if (M.timer) { clearInterval(M.timer); M.timer = null; }
  const g = M.g;
  M.g = null;
  if (!g || !ctx) return;
  const f = clamp(num(fadeSec, 1.2), 0.02, 30);
  try {
    const now = ctx.currentTime;
    try { g.out.gain.cancelScheduledValues(now); } catch (e) { /* ignore */ }
    setT(g.out.gain, 0, f / 4, now);
  } catch (e) { /* ignore */ }
  const tm = setTimeout(() => { try { musicDestroy(g); } catch (e) { /* ignore */ } }, (f * 1.3 + 0.3) * 1000);
  if (tm && tm.unref) tm.unref();
}

// -------------------------------------------------------------------------------------
// 6. Prewarm + public API
// -------------------------------------------------------------------------------------
const PW = { promise: null, done: false, cbs: [], wrapping: false };
const yieldToMain = () => new Promise((r) => setTimeout(r, 0));
const tabHidden = () => typeof document !== 'undefined' && !!document.hidden;

// Turn already generated sample data into AudioBuffers in small slices (needs a context).
async function wrapAll() {
  if (!ctx || PW.wrapping) return;
  PW.wrapping = true;
  try {
    let last = perfNow();
    for (const key of Array.from(RAW.keys())) {
      const r = RAW.get(key);
      if (!r || r.buf || !r.ch) continue;
      const m = /^(.):(.*)#(\d+)$/.exec(key);
      if (!m) continue;
      try { bufOf(m[1], m[2], +m[3]); } catch (e) { /* wrapped lazily on first use instead */ }
      if (perfNow() - last > 6) { await yieldToMain(); last = perfNow(); }
    }
  } finally { PW.wrapping = false; }
}

function prewarm(onProgress) {
  const cb = typeof onProgress === 'function' ? onProgress : null;
  if (PW.promise) {
    if (cb) { if (PW.done) { try { cb(1); } catch (e) { /* ignore */ } } else PW.cbs.push(cb); }
    return PW.promise;
  }
  if (cb) PW.cbs.push(cb);
  const report = (f) => { for (let i = 0; i < PW.cbs.length; i++) { try { PW.cbs[i](f); } catch (e) { /* ignore */ } } };
  PW.promise = (async () => {
    const tasks = [];
    for (const name in SOUNDS) for (let v = 0; v < SOUNDS[name].n; v++) tasks.push(['s', name, v]);
    for (const name in DRUMS) tasks.push(['d', name, 0]);
    for (const name in LOOPS) tasks.push(['l', name, 0]);
    report(0);
    await yieldToMain();
    let last = perfNow();
    for (let i = 0; i < tasks.length; i++) {
      const t = tasks[i];
      rawOf(t[0], t[1], t[2]);                     // never throws (falls back to silence)
      report((i + 1) / (tasks.length + 1));
      // time-sliced: give the page a frame whenever ~10 ms of work has piled up
      // (a hidden tab throttles timers to 1 Hz, so yield far less often there)
      if (perfNow() - last > (tabHidden() ? 300 : 10)) { await yieldToMain(); last = perfNow(); }
    }
    if (ctx) await wrapAll();
    PW.done = true;
    report(1);
  })().catch((e) => { PW.done = true; warnOnce('prewarm', 'prewarm failed: ' + (e && e.message)); report(1); });
  return PW.promise;
}

function fail(where, e) { warnOnce('api:' + where, where + '() failed: ' + (e && e.message)); }

export const audio = {
  /** Generate all sample data (time-sliced). May be called before init(). onProgress(0..1). */
  prewarm(onProgress) {
    try { return prewarm(onProgress); } catch (e) { fail('prewarm', e); return Promise.resolve(); }
  },
  /** Create the AudioContext + buses (call from a user gesture). Idempotent. Returns true if audio is available. */
  init() {
    try {
      const fresh = !ctx, ok = init();
      if (ok && fresh && RAW.size) wrapAll().catch(() => {});
      return ok;
    } catch (e) { fail('init', e); return false; }
  },
  resume() { try { resume(); } catch (e) { fail('resume', e); } },
  suspend() { try { suspend(); } catch (e) { fail('suspend', e); } },
  setListener(px, py, pz, fx, fy, fz) { try { setListener(px, py, pz, fx, fy, fz); } catch (e) { fail('setListener', e); } },
  setMasterVolume(v) { try { setVolume('master', v); } catch (e) { fail('setMasterVolume', e); } },
  setSfxVolume(v) { try { setVolume('sfx', v); } catch (e) { fail('setSfxVolume', e); } },
  setMusicVolume(v) { try { setVolume('music', v); } catch (e) { fail('setMusicVolume', e); } },
  setTimeScale(s) { try { setTimeScale(s); } catch (e) { fail('setTimeScale', e); } },
  /** opts: { x, y, z, volume = 1, pitch = 1, delay = 0 } - without x/z the sound is non-spatial. */
  play(name, opts) { try { playSound(name, opts); } catch (e) { fail('play', e); } },
  /** opts: { x, y, z, volume = 1, pitch = 1, fadeIn = 0.1 } -> { setPosition, setVolume, setPitch, stop } */
  startLoop(name, opts) {
    try { return startLoop(name, opts); } catch (e) { fail('startLoop', e); return DUMMY_HANDLE; }
  },
  duck(amount, seconds) { try { duck(amount, seconds); } catch (e) { fail('duck', e); } },
  update(dt) { try { update(dt); } catch (e) { fail('update', e); } },
  music: {
    start() { try { musicStart(); } catch (e) { fail('music.start', e); } },
    stop(fadeSec) { try { musicStop(fadeSec); } catch (e) { fail('music.stop', e); } },
    toggle() {
      try { if (M.want) musicStop(); else musicStart(); } catch (e) { fail('music.toggle', e); }
      return M.want;
    },
    setIntensity(x) { if (isNum(x)) M.target = clamp(x, 0, 1); },
    get playing() { return M.want; },
    get intensity() { return M.I; },
    _tick() { try { musicTick(); } catch (e) { fail('music._tick', e); } },   // test hook
  },
  names: Object.keys(SOUNDS),
  loopNames: Object.keys(LOOPS),
  /** true once init() succeeded */
  get ready() { return !!ctx; },
  get context() { return ctx; },
  _debug: { RAW, E, M, SOUNDS, LOOPS, DRUMS, rawOf },
};

export default audio;
