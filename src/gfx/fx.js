// High level visual effects built on the particle system: explosions, dust, tracers, lights, decals, shockwaves.
import * as THREE from 'three';
import { PT } from './particles.js';
import { GU } from './materials.js';
import { makeCanvas, canvasTex } from './textures.js';
import { rand, TAU, clamp, RNG } from '../core/utils.js';

function blotchTex(seed, dark) {
  const S = 256, c = makeCanvas(S, S), g = c.getContext('2d'), rng = new RNG(seed);
  for (let i = 0; i < 90; i++) {
    const a = rng.range(0, TAU), d = Math.pow(rng.next(), 0.8) * S * 0.3, r = rng.range(S * 0.05, S * 0.2);
    const x = S / 2 + Math.cos(a) * d, y = S / 2 + Math.sin(a) * d;
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    const col = dark ? '8,7,6' : '205,198,186';
    gr.addColorStop(0, `rgba(${col},${rng.range(0.2, 0.5)})`); gr.addColorStop(1, `rgba(${col},0)`);
    g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill();
  }
  return canvasTex(c, { srgb: true, aniso: 4 });
}

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _e = new THREE.Euler();

class DecalLayer {
  constructor(scene, tex, cap, opacity) {
    const geo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    this.mesh = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({
      map: tex, transparent: true, opacity, depthWrite: false, roughness: 1, metalness: 0,
      polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -6,
    }), cap);
    this.mesh.frustumCulled = false; this.mesh.receiveShadow = true; this.mesh.renderOrder = 3;
    this.cap = cap; this.next = 0;
    _m.makeScale(0, 0, 0);
    for (let i = 0; i < cap; i++) this.mesh.setMatrixAt(i, _m);
    scene.add(this.mesh);
  }
  add(x, y, z, size) {
    _e.set(0, Math.random() * TAU, 0); _q.setFromEuler(_e);
    _m.compose(_p.set(x, y, z), _q, _s.set(size, 1, size));
    this.mesh.setMatrixAt(this.next, _m);
    this.next = (this.next + 1) % this.cap;
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}

export class FX {
  constructor(game) {
    this.game = game;
    this.p = game.particles;
    const scene = game.scene;
    this.trauma = 0;
    this.dustBudget = 0;
    // pooled point lights (constant count => no shader recompiles)
    this.lights = [];
    for (let i = 0; i < 3; i++) {
      const l = new THREE.PointLight(0xffffff, 0, 0, 2);
      l.userData = { t: 0, dur: 0, i0: 0 };
      scene.add(l);
      this.lights.push(l);
    }
    // decals
    this.scorch = new DecalLayer(scene, blotchTex(11, true), 220, 0.92);
    this.dustDecal = new DecalLayer(scene, blotchTex(23, false), 160, 0.6);
    // additive fireball cores
    this.balls = [];
    const bg = new THREE.IcosahedronGeometry(1, 3);
    for (let i = 0; i < 6; i++) {
      const m = new THREE.Mesh(bg, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
      m.visible = false; m.userData = { t: 0, dur: 0, r: 1 };
      scene.add(m); this.balls.push(m);
    }
    // ground shock rings
    this.rings = [];
    const rg = new THREE.RingGeometry(0.9, 1, 72).rotateX(-Math.PI / 2);
    for (let i = 0; i < 5; i++) {
      const m = new THREE.Mesh(rg, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, side: THREE.DoubleSide }));
      m.visible = false; m.userData = { t: 0, dur: 0, r: 1 };
      scene.add(m); this.rings.push(m);
    }
    this.emitters = [];
  }

  n(count) {
    const v = count * this.p.mul;
    const f = Math.floor(v);
    return f + (Math.random() < v - f ? 1 : 0);
  }

  // ---------------------------------------------------------------- primitives
  shake(a) { this.trauma = Math.min(1.2, this.trauma + a); }
  shakeAt(x, y, z, power, radius) {
    const c = this.game.camera.position;
    const d = Math.hypot(c.x - x, c.y - y, c.z - z);
    const k = clamp(1 - d / radius, 0, 1);
    if (k > 0) this.shake(power * k * k);
  }
  flash(a, r = 1, g = 0.95, b = 0.85) {
    const gfx = this.game.gfx;
    gfx.flash = Math.max(gfx.flash, a);
    gfx.final.uFlashColor.value.setRGB(r, g, b);
  }
  light(x, y, z, r, g, b, intensity, dur) {
    let best = this.lights[0], bv = 1e9;
    for (const l of this.lights) { const v = l.intensity; if (v < bv) { bv = v; best = l; } }
    if (bv > intensity) return;
    best.position.set(x, y, z); best.color.setRGB(r, g, b); best.intensity = intensity;
    best.userData.t = 0; best.userData.dur = dur; best.userData.i0 = intensity;
  }
  ball(x, y, z, r, dur, cr = 6, cg = 3.5, cb = 1.4) {
    let m = this.balls.find((b) => !b.visible) || this.balls[0];
    m.visible = true; m.position.set(x, y, z); m.material.color.setRGB(cr, cg, cb);
    m.userData.t = 0; m.userData.dur = dur; m.userData.r = r;
  }
  ring(x, y, z, r, dur, cr = 2, cg = 1.4, cb = 0.8) {
    let m = this.rings.find((b) => !b.visible) || this.rings[0];
    m.visible = true; m.position.set(x, y + 0.2, z); m.material.color.setRGB(cr, cg, cb);
    m.userData.t = 0; m.userData.dur = dur; m.userData.r = r;
  }
  shockwave(x, y, z, r, dur = 1.2, strength = 0.035) {
    this.game.gfx.addShockwave(_p.set(x, y, z), r, dur, strength);
  }
  decal(x, z, size, dark = true) {
    const y = this.game.city.groundY(x, z) + 0.035;
    if (y < -0.5) return;
    (dark ? this.scorch : this.dustDecal).add(x, y, z, size);
  }

  // ---------------------------------------------------------------- dust / smoke
  dustPuff(x, y, z, size, vx, vy, vz, life = 6, alpha = 0.5, shade = 1) {
    const w = GU.uWind.value, k = 0.56 + Math.random() * 0.12;
    this.p.spawn({
      x, y, z, vx, vy, vz, life: life * rand(0.75, 1.25), s0: size * rand(0.45, 0.7), s1: size * rand(2.0, 3.1),
      type: (Math.random() * 3) | 0, r: k * 1.06 * shade, g: k * shade, b: k * 0.9 * shade, a: alpha, lit: 1,
      drag: rand(0.9, 1.6), tx: w.x * 0.8, ty: rand(0.3, 1.1), tz: w.z * 0.8, rotv: rand(-0.35, 0.35), fin: 0.08,
    });
  }
  dustBurst(x, y, z, size, count, speed, up = 2) {
    const n = this.n(count);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * TAU, sp = speed * rand(0.4, 1);
      this.dustPuff(x + Math.cos(a) * size * 0.3, y + rand(0, size * 0.4), z + Math.sin(a) * size * 0.3, size, Math.cos(a) * sp, rand(0.2, up), Math.sin(a) * sp, rand(4, 8), 0.5);
    }
  }
  /** Small puff when a block of rubble slams into the ground (rate limited per frame). */
  impactDust(x, y, z, size, speed) {
    if (this.dustBudget <= 0) return;
    this.dustBudget--;
    const a = Math.random() * TAU, sp = Math.min(12, speed * 0.4);
    this.dustPuff(x, y + 0.5, z, size * 1.6, Math.cos(a) * sp, rand(1, 3), Math.sin(a) * sp, rand(3, 6), 0.42);
    if (Math.random() < 0.5) {
      const b = a + 2 + Math.random() * 2;
      this.dustPuff(x, y + 0.5, z, size * 1.2, Math.cos(b) * sp, rand(0.5, 2), Math.sin(b) * sp, rand(2.5, 5), 0.38);
    }
    if (Math.random() < 0.35) this.shards(x, y + 0.5, z, 2, 6 + speed * 0.3, size * 0.14);
  }
  shards(x, y, z, count, speed, size = 0.3, r = 0.3, g = 0.29, b = 0.27) {
    const n = this.n(count);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * TAU, e = rand(0.3, 1.3), sp = speed * rand(0.4, 1);
      const sz = size * rand(0.5, 1.5);
      this.p.spawn({
        x, y, z, vx: Math.cos(a) * Math.cos(e) * sp, vy: Math.sin(e) * sp, vz: Math.sin(a) * Math.cos(e) * sp,
        life: rand(1.2, 2.6), s0: sz, s1: sz, type: PT.SHARD, r, g, b, a: 1, lit: 1, drag: 0.25, ty: -60, rotv: rand(-12, 12), fin: 0.01,
      });
    }
  }
  sparks(x, y, z, count, speed, r = 7, g = 3.6, b = 1.1, grav = 26, size = 0.11, life = 1) {
    const n = this.n(count);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * TAU, e = Math.asin(rand(-0.35, 1)), sp = speed * rand(0.35, 1);
      this.p.spawn({
        x, y, z, vx: Math.cos(a) * Math.cos(e) * sp, vy: Math.sin(e) * sp, vz: Math.sin(a) * Math.cos(e) * sp,
        life: life * rand(0.4, 1.3), s0: size, s1: size * 0.3, type: PT.STREAK, r, g, b, r1: r * 0.4, g1: g * 0.15, b1: b * 0.1,
        a: 1, add: 1, drag: 0.5, ty: -grav * 2, stretch: 0.03, fin: 0.01,
      });
    }
  }
  smoke(x, y, z, size, vx, vy, vz, life, dark = 0.07, alpha = 0.7) {
    const w = GU.uWind.value;
    this.p.spawn({
      x, y, z, vx, vy, vz, life, s0: size * rand(0.5, 0.8), s1: size * rand(2.2, 3.4), type: (Math.random() * 3) | 0,
      r: dark, g: dark * 0.95, b: dark * 0.9, r1: dark * 2.6 + 0.05, g1: dark * 2.5 + 0.05, b1: dark * 2.4 + 0.05, a: alpha, lit: 1,
      drag: 1.2, tx: w.x * 1.6, ty: rand(2.2, 4.5), tz: w.z * 1.6, rotv: rand(-0.45, 0.45), fin: 0.1,
    });
  }
  flame(x, y, z, size, vx, vy, vz, life) {
    this.p.spawn({
      x, y, z, vx, vy, vz, life, s0: size * rand(0.6, 1), s1: size * rand(1.6, 2.6), type: PT.FIRE,
      r: 5.5, g: 2.8, b: 0.75, r1: 0.9, g1: 0.16, b1: 0.03, a: 0.95, add: 0.85, drag: 2.0, ty: 3.5, rotv: rand(-1.6, 1.6), fin: 0.05,
    });
  }

  // ---------------------------------------------------------------- explosions
  explosion(x, y, z, s = 1, { smoke = true, ring = true, decal = true, sound = 'explosion_big' } = {}) {
    const p = this.p, ss = Math.sqrt(s);
    p.spawn({ x, y: y + s, z, life: 0.24, s0: 7 * s, s1: 24 * s, type: PT.GLOW, r: 7, g: 4.6, b: 2.2, a: 1, add: 1, fin: 0.01 });
    p.spawn({ x, y: y + s, z, life: 0.16, s0: 12 * s, s1: 34 * s, type: PT.FLARE, r: 9, g: 7, b: 4, a: 1, add: 1, fin: 0.01 });
    let n = this.n(15);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * TAU, e = Math.asin(rand(-0.15, 1)), sp = rand(3, 12) * ss;
      this.flame(x + Math.cos(a) * s * 0.7, y + rand(0.2, 1.5) * s, z + Math.sin(a) * s * 0.7, 2.6 * s, Math.cos(a) * Math.cos(e) * sp, Math.sin(e) * sp + 2, Math.sin(a) * Math.cos(e) * sp, rand(0.55, 1.25));
    }
    if (smoke) {
      n = this.n(11);
      for (let i = 0; i < n; i++) {
        const a = Math.random() * TAU, sp = rand(1, 6) * ss;
        p.spawn({
          x: x + Math.cos(a) * s, y: y + rand(0.5, 2.5) * s, z: z + Math.sin(a) * s, vx: Math.cos(a) * sp, vy: rand(2, 7), vz: Math.sin(a) * sp, delay: rand(0.04, 0.35),
          life: rand(3.5, 7), s0: rand(2.4, 4) * s, s1: rand(9, 16) * s, type: (Math.random() * 3) | 0, r: 0.07, g: 0.065, b: 0.06, r1: 0.22, g1: 0.21, b1: 0.2,
          a: 0.78, lit: 1, drag: 1.3, tx: GU.uWind.value.x * 1.5, ty: rand(2, 4.5), tz: GU.uWind.value.z * 1.5, rotv: rand(-0.5, 0.5), fin: 0.1,
        });
      }
    }
    this.sparks(x, y + 0.5, z, 36, 46 * ss, 7, 3.6, 1.1, 24, 0.13 * ss, 1.2);
    this.shards(x, y + 0.5, z, 14, 26 * ss, 0.42 * ss);
    if (ring) {
      n = this.n(14);
      for (let i = 0; i < n; i++) {
        const a = (i / n) * TAU + rand(-0.2, 0.2), sp = rand(13, 24) * ss;
        this.dustPuff(x + Math.cos(a) * s, y + 0.6, z + Math.sin(a) * s, 3.2 * s, Math.cos(a) * sp, rand(0.3, 2), Math.sin(a) * sp, rand(2.6, 5), 0.42);
      }
      this.ring(x, y, z, 15 * s, 0.5);
    }
    this.ball(x, y + s, z, 5.2 * s, 0.3);
    this.light(x, y + 2 * s, z, 1, 0.62, 0.3, 2600 * s * s, 0.5);
    this.shockwave(x, y + 1, z, 46 * ss, 0.8, 0.028 * ss);
    if (decal) this.decal(x, z, 9 * s, true);
    this.shakeAt(x, y, z, 0.75 * ss, 90 * ss);
    const cam = this.game.camera.position;
    const d = Math.hypot(cam.x - x, cam.y - y, cam.z - z);
    if (d < 22 * ss) this.flash(0.35 * (1 - d / (22 * ss)));
    if (sound && this.game.audio) this.game.audio.play(sound, { x, y, z });
  }

  /** The ChatGPT blast. */
  megaExplosion(x, y, z, R = 60) {
    const p = this.p, w = GU.uWind.value;
    p.spawn({ x, y: y + 6, z, life: 0.5, s0: 50, s1: 210, type: PT.GLOW, r: 9, g: 6.5, b: 3.4, a: 1, add: 1, fin: 0.01 });
    p.spawn({ x, y: y + 6, z, life: 0.35, s0: 90, s1: 320, type: PT.FLARE, r: 10, g: 8, b: 5, a: 1, add: 1, fin: 0.01 });
    let n = this.n(70);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * TAU, e = Math.asin(rand(0, 1)), sp = rand(14, 58);
      p.spawn({
        x: x + Math.cos(a) * 5, y: y + rand(1, 8), z: z + Math.sin(a) * 5, vx: Math.cos(a) * Math.cos(e) * sp, vy: Math.sin(e) * sp + 4, vz: Math.sin(a) * Math.cos(e) * sp,
        life: rand(1.1, 2.9), s0: rand(7, 13), s1: rand(22, 40), type: PT.FIRE, r: 6, g: 3, b: 0.8, r1: 0.7, g1: 0.12, b1: 0.03, a: 0.95, add: 0.85, drag: 1.5, ty: 7, rotv: rand(-1.2, 1.2), fin: 0.03,
      });
    }
    // rising mushroom
    n = this.n(46);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * TAU, d = rand(0, 12);
      p.spawn({
        x: x + Math.cos(a) * d, y: y + rand(2, 16), z: z + Math.sin(a) * d, vx: Math.cos(a) * rand(1, 7), vy: rand(10, 26), vz: Math.sin(a) * rand(1, 7), delay: rand(0.1, 1.5),
        life: rand(5, 10), s0: rand(10, 16), s1: rand(34, 60), type: (Math.random() * 3) | 0, r: 0.5, g: 0.2, b: 0.06, r1: 0.1, g1: 0.095, b1: 0.09,
        a: 0.85, lit: 0.75, add: 0.25, drag: 0.55, tx: w.x * 2, ty: rand(5, 11), tz: w.z * 2, rotv: rand(-0.4, 0.4), fin: 0.06,
      });
    }
    // ground dust wall racing outwards
    n = this.n(110);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU + rand(-0.1, 0.1), sp = rand(34, 78);
      this.dustPuff(x + Math.cos(a) * 6, y + rand(0.5, 5), z + Math.sin(a) * 6, rand(9, 15), Math.cos(a) * sp, rand(0.5, 5), Math.sin(a) * sp, rand(6, 11), 0.55);
    }
    this.sparks(x, y + 2, z, 170, 95, 7, 3.6, 1.1, 20, 0.3, 2.4);
    this.shards(x, y + 2, z, 90, 70, 1.3);
    this.ball(x, y + 5, z, 34, 0.55, 8, 5, 2.2);
    this.ring(x, y, z, R * 1.7, 1.0, 3, 2, 1.2);
    this.light(x, y + 14, z, 1, 0.6, 0.28, 220000, 1.6);
    this.shockwave(x, y + 3, z, 210, 2.0, 0.075);
    this.game.gfx.addShockwave(_p.set(x, y + 3, z), 120, 1.1, 0.05);
    this.decal(x, z, 58, true); this.decal(x + rand(-14, 14), z + rand(-14, 14), 40, true);
    this.shakeAt(x, y, z, 1.2, 420);
    const cam = this.game.camera.position;
    const d = Math.hypot(cam.x - x, cam.y - y, cam.z - z);
    this.flash(clamp(1.5 - d / 160, 0.25, 1.4), 1, 0.92, 0.8);
    this.game.gfx.radialTarget = Math.max(this.game.gfx.radialTarget, clamp(1.2 - d / 200, 0.2, 1.0));
    this.emitters.push({ kind: 'column', x, y, z, t: 0, dur: 16, acc: 0, size: 16 });
    this.emitters.push({ kind: 'embers', x, y, z, t: 0, dur: 9, acc: 0, r: R * 1.1 });
    if (this.game.audio) { this.game.audio.play('explosion_mega', { x, y, z }); this.game.audio.duck(0.7, 2.5); }
  }

  // ---------------------------------------------------------------- weapons
  tracer(x0, y0, z0, x1, y1, z1, r = 6, g = 4.2, b = 1.8, width = 0.055) {
    let dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
    const d = Math.hypot(dx, dy, dz) || 1;
    const sp = 420, len = 0.022;
    dx /= d; dy /= d; dz /= d;
    this.p.spawn({
      x: x0 + dx * 1.2, y: y0 + dy * 1.2, z: z0 + dz * 1.2, vx: dx * sp, vy: dy * sp, vz: dz * sp, life: Math.max(0.035, (d - 5) / sp),
      s0: width, s1: width, type: PT.STREAK, r, g, b, a: 1, add: 1, drag: 0.02, tx: dx * sp, ty: dy * sp, tz: dz * sp, stretch: len, fin: 0.001,
    });
  }
  muzzle(x, y, z, dx, dy, dz, s = 1) {
    this.p.spawn({ x: x + dx * 0.25, y: y + dy * 0.25, z: z + dz * 0.25, life: 0.05, s0: 0.75 * s, s1: 1.1 * s, type: PT.MUZZLE, r: 9, g: 6, b: 2.6, a: 1, add: 1, fin: 0.001 });
    this.p.spawn({ x, y, z, life: 0.07, s0: 1.6 * s, s1: 2.6 * s, type: PT.GLOW, r: 4, g: 2.4, b: 0.9, a: 0.8, add: 1, fin: 0.001 });
    this.p.spawn({ x: x + dx * 0.3, y: y + dy * 0.3, z: z + dz * 0.3, vx: dx * 5, vy: dy * 5 + 0.6, vz: dz * 5, life: 0.7, s0: 0.25, s1: 1.3, type: PT.SMOKE_A, r: 0.5, g: 0.5, b: 0.5, a: 0.22, lit: 1, drag: 3, ty: 0.7, fin: 0.05 });
    this.light(x, y, z, 1, 0.7, 0.35, 34 * s, 0.07);
  }
  bulletImpact(x, y, z, nx, ny, nz, metal = false) {
    const p = this.p;
    if (metal) {
      this.sparks(x, y, z, 9, 16, 8, 6, 3, 18, 0.06, 0.5);
    } else {
      for (let i = 0; i < 2; i++) {
        p.spawn({
          x, y, z, vx: nx * rand(1.5, 4) + rand(-1, 1), vy: ny * rand(1.5, 4) + rand(0, 1.5), vz: nz * rand(1.5, 4) + rand(-1, 1), life: rand(0.8, 1.6),
          s0: 0.3, s1: rand(1.2, 2.2), type: (Math.random() * 3) | 0, r: 0.6, g: 0.57, b: 0.52, a: 0.42, lit: 1, drag: 2.6, ty: 0.5, fin: 0.03,
        });
      }
      this.shards(x, y, z, 3, 7, 0.09);
      if (Math.random() < 0.5) this.sparks(x, y, z, 3, 12, 8, 6, 3, 18, 0.05, 0.35);
    }
    p.spawn({ x, y, z, life: 0.06, s0: 0.5, s1: 0.9, type: PT.GLOW, r: 5, g: 3.5, b: 1.5, a: 0.9, add: 1, fin: 0.001 });
  }

  // ---------------------------------------------------------------- robot effects
  glyphBurst(x, y, z, count, r = 3.2, g = 1.25, b = 0.6, speed = 9) {
    const n = this.n(count);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * TAU, e = Math.asin(rand(-0.2, 1)), sp = speed * rand(0.4, 1);
      this.p.spawn({
        x, y, z, vx: Math.cos(a) * Math.cos(e) * sp, vy: Math.sin(e) * sp + 2, vz: Math.sin(a) * Math.cos(e) * sp, life: rand(0.9, 1.9),
        s0: rand(0.35, 0.75), s1: rand(0.2, 0.4), type: PT.GLYPH_A + ((Math.random() * 4) | 0), r, g, b, a: 1, add: 0.7, drag: 1.6, ty: -3, rot: rand(-0.5, 0.5), rotv: rand(-2, 2), fin: 0.02,
      });
    }
  }
  starBurst(x, y, z, s = 1, count = 40) {
    const cols = [[1.2, 2.2, 7], [4.2, 2.2, 7], [7, 2.4, 3.6], [6, 5, 2]];
    const n = this.n(count);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * TAU, e = Math.asin(rand(-1, 1)), sp = rand(6, 30) * s, c = cols[(Math.random() * cols.length) | 0];
      this.p.spawn({
        x, y, z, vx: Math.cos(a) * Math.cos(e) * sp, vy: Math.sin(e) * sp, vz: Math.sin(a) * Math.cos(e) * sp, life: rand(0.6, 1.7),
        s0: rand(0.5, 1.5) * s, s1: 0.1, type: PT.STAR, r: c[0], g: c[1], b: c[2], a: 1, add: 1, drag: 1.8, ty: -2, rotv: rand(-4, 4), fin: 0.02,
      });
    }
    this.p.spawn({ x, y, z, life: 0.3, s0: 4 * s, s1: 16 * s, type: PT.FLARE, r: 5, g: 6, b: 10, a: 1, add: 1, fin: 0.01 });
  }
  /** Glowing gradient trail segment (Gemini). */
  trail(x, y, z, k, size = 2.2) {
    // k in 0..1 cycles blue -> purple -> pink
    const r = 1.0 + 5 * k, g = 1.6 + 0.8 * Math.sin(k * 3.14), b = 7 - 3.5 * k;
    this.p.spawn({ x, y, z, life: 0.75, s0: size, s1: size * 0.25, type: PT.GLOW, r, g, b, a: 0.9, add: 1, drag: 1, fin: 0.01 });
    if (Math.random() < 0.5) this.p.spawn({
      x: x + rand(-1, 1), y: y + rand(-1, 1), z: z + rand(-1, 1), vx: rand(-3, 3), vy: rand(-3, 3), vz: rand(-3, 3), life: rand(0.5, 1.2),
      s0: rand(0.4, 1), s1: 0.05, type: PT.STAR, r: r * 1.2, g: g * 1.2, b: b * 1.2, a: 1, add: 1, drag: 1.5, rotv: rand(-5, 5), fin: 0.02,
    });
  }
  /** Rocket exhaust; call every frame while the engine burns. power 0..1 */
  exhaust(x, y, z, dx, dy, dz, power, dt, scale = 1) {
    const p = this.p;
    const nf = this.n(70 * dt * (0.4 + power));
    for (let i = 0; i < nf; i++) {
      const sp = rand(22, 40) * (0.4 + power);
      p.spawn({
        x: x + rand(-0.4, 0.4) * scale, y: y + rand(-0.4, 0.4) * scale, z: z + rand(-0.4, 0.4) * scale, vx: dx * sp + rand(-3, 3), vy: dy * sp + rand(-3, 3), vz: dz * sp + rand(-3, 3),
        life: rand(0.25, 0.6), s0: rand(1.4, 2.2) * scale, s1: rand(3, 5) * scale, type: PT.FIRE, r: 8, g: 5, b: 2, r1: 1.4, g1: 0.25, b1: 0.04, a: 0.95, add: 0.9, drag: 2.5, fin: 0.02, rotv: rand(-2, 2),
      });
    }
    const ns = this.n(34 * dt * (0.3 + power));
    for (let i = 0; i < ns; i++) {
      const sp = rand(8, 20);
      p.spawn({
        x, y, z, vx: dx * sp + rand(-4, 4), vy: dy * sp + rand(-2, 2), vz: dz * sp + rand(-4, 4), life: rand(5, 11), s0: rand(2.5, 4) * scale, s1: rand(12, 22) * scale,
        type: (Math.random() * 3) | 0, r: 0.82, g: 0.8, b: 0.78, a: 0.6, lit: 1, drag: 1.1, tx: GU.uWind.value.x, ty: rand(0.2, 1.2), tz: GU.uWind.value.z, rotv: rand(-0.4, 0.4), fin: 0.05,
      });
    }
  }
  /** Billowing ground cloud at rocket ignition. */
  launchCloud(x, y, z, dt, power = 1) {
    const n = this.n(60 * dt * power);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * TAU, sp = rand(8, 24);
      this.p.spawn({
        x: x + Math.cos(a) * 1.5, y: y + rand(0.3, 1.6), z: z + Math.sin(a) * 1.5, vx: Math.cos(a) * sp, vy: rand(0, 3), vz: Math.sin(a) * sp, life: rand(4, 9),
        s0: rand(2, 3.5), s1: rand(10, 18), type: (Math.random() * 3) | 0, r: 0.85, g: 0.82, b: 0.8, a: 0.6, lit: 1, drag: 1.5, ty: rand(0.5, 2), rotv: rand(-0.5, 0.5), fin: 0.05,
      });
    }
  }
  water(x, y, z, dt) {
    const n = this.n(90 * dt);
    for (let i = 0; i < n; i++) {
      this.p.spawn({
        x, y, z, vx: rand(-1.6, 1.6), vy: rand(12, 17), vz: rand(-1.6, 1.6), life: rand(1.4, 2.2), s0: rand(0.12, 0.3), s1: rand(0.5, 1.2), type: PT.STREAK,
        r: 1.5, g: 1.9, b: 2.3, a: 0.5, add: 0.6, drag: 0.35, ty: -30, stretch: 0.045, fin: 0.02,
      });
    }
  }

  // ---------------------------------------------------------------- emitters
  fire(x, y, z, dur, size = 2) { this.emitters.push({ kind: 'fire', x, y, z, t: 0, dur, acc: 0, size }); }
  collapseDust(b, dur) { this.emitters.push({ kind: 'collapse', b, t: 0, dur, acc: 0 }); }
  geyser(x, y, z, dur) { this.emitters.push({ kind: 'geyser', x, y, z, t: 0, dur, acc: 0 }); }

  update(dt, realDt) {
    this.dustBudget = Math.round(14 * this.p.mul);
    this.trauma = Math.max(0, this.trauma - realDt * (0.9 + this.trauma * 1.2));
    for (const l of this.lights) {
      if (l.intensity <= 0) continue;
      const u = l.userData; u.t += dt;
      const k = 1 - u.t / u.dur;
      l.intensity = k > 0 ? u.i0 * k * k : 0;
    }
    for (const m of this.balls) {
      if (!m.visible) continue;
      const u = m.userData; u.t += dt;
      const k = u.t / u.dur;
      if (k >= 1) { m.visible = false; continue; }
      m.scale.setScalar(u.r * (0.25 + 0.75 * (1 - Math.pow(1 - k, 3))));
      m.material.opacity = (1 - k) * (1 - k);
    }
    for (const m of this.rings) {
      if (!m.visible) continue;
      const u = m.userData; u.t += dt;
      const k = u.t / u.dur;
      if (k >= 1) { m.visible = false; continue; }
      m.scale.setScalar(u.r * (1 - Math.pow(1 - k, 2.5)) + 0.01);
      m.material.opacity = (1 - k) * 0.9;
    }
    const p = this.p, w = GU.uWind.value;
    for (let i = this.emitters.length - 1; i >= 0; i--) {
      const e = this.emitters[i];
      e.t += dt;
      if (e.t >= e.dur) { this.emitters.splice(i, 1); continue; }
      const k = e.t / e.dur;
      if (e.kind === 'fire') {
        e.acc += dt * 13 * p.mul * (1 - k * 0.6);
        while (e.acc >= 1) {
          e.acc -= 1;
          this.flame(e.x + rand(-1, 1) * e.size * 0.5, e.y + rand(0, 0.6), e.z + rand(-1, 1) * e.size * 0.5, e.size, rand(-0.6, 0.6), rand(2, 5), rand(-0.6, 0.6), rand(0.5, 1.1));
          if (Math.random() < 0.3) this.smoke(e.x + rand(-1, 1), e.y + e.size * 1.2, e.z + rand(-1, 1), e.size * 1.5, rand(-0.5, 0.5), rand(3, 6), rand(-0.5, 0.5), rand(5, 10), 0.06, 0.6);
          if (Math.random() < 0.05) this.sparks(e.x, e.y + 1, e.z, 2, 7, 7, 3.6, 1.1, 6, 0.07, 1.6);
        }
        if (Math.random() < dt * 5) this.light(e.x, e.y + 2, e.z, 1, 0.5, 0.18, 55 * e.size * rand(0.6, 1), 0.3);
      } else if (e.kind === 'collapse') {
        const b = e.b, W = b.x1 - b.x0, D = b.z1 - b.z0, per = 2 * (W + D);
        const big = clamp(b.height / 60, 0.6, 2.2);
        e.acc += dt * per * 0.36 * p.mul * (1 - k) * (1 - k) * 2.2;
        while (e.acc >= 1) {
          e.acc -= 1;
          // random point on the footprint perimeter, pushed outwards
          let t = Math.random() * per, x, z, nx = 0, nz = 0;
          if (t < W) { x = b.x0 + t; z = b.z0; nz = -1; } else if (t < W + D) { x = b.x1; z = b.z0 + (t - W); nx = 1; }
          else if (t < 2 * W + D) { x = b.x1 - (t - W - D); z = b.z1; nz = 1; } else { x = b.x0; z = b.z1 - (t - 2 * W - D); nx = -1; }
          const sp = rand(5, 15) * big;
          this.dustPuff(x, rand(0.5, Math.min(b.height * 0.35, 16)), z, rand(7, 11) * big, nx * sp + rand(-3, 3), rand(0.5, 5), nz * sp + rand(-3, 3), rand(7, 13), 0.55);
          if (Math.random() < 0.35) {
            this.dustPuff(b.cx + rand(-0.4, 0.4) * W, rand(4, Math.min(b.height * 0.6, 40)), b.cz + rand(-0.4, 0.4) * D, rand(8, 13) * big, rand(-4, 4), rand(2, 9), rand(-4, 4), rand(8, 14), 0.5);
          }
        }
      } else if (e.kind === 'column') {
        e.acc += dt * 9 * p.mul * (1 - k * 0.7);
        while (e.acc >= 1) {
          e.acc -= 1;
          const a = Math.random() * TAU, d = rand(0, 10);
          p.spawn({
            x: e.x + Math.cos(a) * d, y: e.y + rand(1, 6), z: e.z + Math.sin(a) * d, vx: rand(-2, 2), vy: rand(8, 16), vz: rand(-2, 2), life: rand(8, 14),
            s0: rand(7, 11), s1: rand(26, 44), type: (Math.random() * 3) | 0, r: 0.06, g: 0.055, b: 0.05, r1: 0.2, g1: 0.19, b1: 0.18, a: 0.8, lit: 1,
            drag: 0.5, tx: w.x * 3, ty: rand(5, 9), tz: w.z * 3, rotv: rand(-0.3, 0.3), fin: 0.08,
          });
          if (Math.random() < 0.5 && k < 0.6) this.flame(e.x + Math.cos(a) * d, e.y + 1, e.z + Math.sin(a) * d, 5, rand(-1, 1), rand(4, 9), rand(-1, 1), rand(0.8, 1.6));
        }
      } else if (e.kind === 'embers') {
        e.acc += dt * 46 * p.mul * (1 - k);
        while (e.acc >= 1) {
          e.acc -= 1;
          const a = Math.random() * TAU, d = Math.sqrt(Math.random()) * e.r;
          p.spawn({
            x: e.x + Math.cos(a) * d, y: e.y + rand(25, 70), z: e.z + Math.sin(a) * d, vx: rand(-3, 3), vy: rand(-12, -4), vz: rand(-3, 3), life: rand(2.5, 5),
            s0: rand(0.1, 0.24), s1: 0.04, type: PT.SPARK, r: 7, g: 2.6, b: 0.6, a: 1, add: 1, drag: 0.8, tx: w.x * 3, ty: -7, tz: w.z * 3, fin: 0.05,
          });
        }
      } else if (e.kind === 'geyser') {
        this.water(e.x, e.y, e.z, dt);
      }
    }
  }
}
