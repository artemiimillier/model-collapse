// Vehicles: procedural car models (instanced), parked cars, lane-following traffic with traffic lights,
// damage / fire / explosions / chain reactions and tumbling wrecks.
import * as THREE from 'three';
import { GeoBuilder, makeVPBR } from '../gfx/materials.js';
import { NB } from '../world/city.js';
import { clamp, damp, dampAngle, rand, randInt, pick, TAU, RNG } from '../core/utils.js';

const M = GeoBuilder.mat;
const GLASS = [0x0a0e13, 0.06, 0.9];

// side profiles: x from rear (-) to front (+), y up. `top` is the outline from rear-bottom up and over to front-bottom.
const TYPES = {
  sedan: {
    L: 4.6, W: 1.86, clr: 0.24, wr: 0.34, wx: [1.42, -1.38],
    top: [[-2.28, 0.3], [-2.3, 0.62], [-2.2, 0.95], [-1.35, 1.0], [0.95, 0.98], [2.14, 0.84], [2.3, 0.62], [2.28, 0.3]],
    cab: [[-1.55, 0.97], [-0.92, 1.42], [0.28, 1.42], [1.02, 0.96]], roof: [-0.9, 0.26, 1.44], h: 1.44,
  },
  sport: {
    L: 4.45, W: 1.92, clr: 0.18, wr: 0.35, wx: [1.38, -1.3],
    top: [[-2.2, 0.26], [-2.22, 0.56], [-2.1, 0.86], [-1.2, 0.86], [0.75, 0.82], [2.02, 0.64], [2.22, 0.48], [2.2, 0.26]],
    cab: [[-1.7, 0.84], [-0.75, 1.18], [0.02, 1.18], [0.86, 0.8]], roof: [-0.74, 0.0, 1.2], h: 1.2,
  },
  suv: {
    L: 4.85, W: 1.98, clr: 0.34, wr: 0.4, wx: [1.48, -1.45],
    top: [[-2.4, 0.4], [-2.42, 0.8], [-2.36, 1.14], [-1.5, 1.16], [1.0, 1.14], [2.22, 1.0], [2.42, 0.76], [2.4, 0.4]],
    cab: [[-2.26, 1.14], [-2.06, 1.76], [0.36, 1.76], [1.08, 1.12]], roof: [-2.04, 0.34, 1.78], h: 1.78,
  },
  hatch: {
    L: 4.05, W: 1.8, clr: 0.24, wr: 0.33, wx: [1.24, -1.2],
    top: [[-2.0, 0.3], [-2.02, 0.66], [-1.96, 1.0], [-1.3, 1.02], [0.86, 0.98], [1.86, 0.84], [2.02, 0.62], [2.0, 0.3]],
    cab: [[-1.94, 1.0], [-1.6, 1.48], [0.2, 1.48], [0.92, 0.96]], roof: [-1.58, 0.18, 1.5], h: 1.5,
  },
  van: {
    L: 5.3, W: 2.04, clr: 0.3, wr: 0.38, wx: [1.75, -1.6],
    top: [[-2.62, 0.36], [-2.64, 1.0], [-2.62, 2.08], [1.5, 2.08], [1.72, 1.2], [2.5, 1.08], [2.64, 0.78], [2.62, 0.36]],
    cab: [[1.28, 1.2], [1.42, 1.98], [1.56, 1.98], [2.16, 1.14]], roof: null, h: 2.1,
  },
  pickup: {
    L: 5.4, W: 1.98, clr: 0.36, wr: 0.4, wx: [1.75, -1.65],
    top: [[-2.68, 0.42], [-2.7, 0.84], [-2.66, 1.14], [-0.5, 1.14], [1.3, 1.12], [2.48, 1.0], [2.7, 0.78], [2.68, 0.42]],
    cab: [[-0.46, 1.12], [-0.34, 1.76], [0.72, 1.76], [1.38, 1.1]], roof: [-0.32, 0.7, 1.78], h: 1.78,
  },
};
const TYPE_NAMES = Object.keys(TYPES);
const PAINTS = [0xe9eaec, 0xe9eaec, 0x101114, 0x101114, 0x8d9299, 0x8d9299, 0x3d4148, 0x1b2a4a, 0x8e1b1b, 0xb3261e, 0x1f5a4a, 0xd9a21b, 0xd4571c, 0x2e6fb5, 0x6a6f3b, 0xf2efe6];
const CAP = 44;

function buildCar(t) {
  const sh = new THREE.Shape();
  const top = t.top;
  sh.moveTo(top[0][0], top[0][1]);
  for (let i = 1; i < top.length; i++) sh.lineTo(top[i][0], top[i][1]);
  // bottom edge, front -> rear, with wheel arches
  const ar = t.wr + 0.07, y = top[0][1];
  sh.lineTo(t.wx[0] + ar, y); sh.absarc(t.wx[0], y, ar, 0, Math.PI, false);
  sh.lineTo(t.wx[1] + ar, y); sh.absarc(t.wx[1], y, ar, 0, Math.PI, false);
  sh.closePath();
  const bt = 0.13;
  const body = new THREE.ExtrudeGeometry(sh, { depth: t.W - 2 * bt, bevelEnabled: true, bevelThickness: bt, bevelSize: 0.06, bevelSegments: 3, curveSegments: 7 });
  body.translate(0, 0, -(t.W - 2 * bt) / 2);
  body.rotateY(-Math.PI / 2);
  const paint = new GeoBuilder();
  paint.add(body, null, 0xffffff, 0.4, 0.5);
  if (t.roof) {
    const [r0, r1, ry] = t.roof;
    paint.add(new THREE.BoxGeometry(t.W * 0.8, 0.06, r1 - r0 + 0.1), M(0, ry, (r0 + r1) / 2), 0xffffff, 0.4, 0.5);
    // pillars
    for (const s of [-1, 1]) {
      paint.add(new THREE.BoxGeometry(0.07, ry - t.cab[0][1], 0.09), M(s * t.W * 0.39, (ry + t.cab[0][1]) / 2, (r0 + r1) / 2 - 0.1), 0xffffff, 0.4, 0.5);
    }
  }
  const det = new GeoBuilder();
  // greenhouse
  const cs = new THREE.Shape();
  cs.moveTo(t.cab[0][0], t.cab[0][1]);
  for (let i = 1; i < t.cab.length; i++) cs.lineTo(t.cab[i][0], t.cab[i][1]);
  cs.closePath();
  const cw = t.W * 0.84, cbt = 0.1;
  const cab = new THREE.ExtrudeGeometry(cs, { depth: cw - 2 * cbt, bevelEnabled: true, bevelThickness: cbt, bevelSize: 0.03, bevelSegments: 2, curveSegments: 4 });
  cab.translate(0, 0, -(cw - 2 * cbt) / 2);
  cab.rotateY(-Math.PI / 2);
  det.add(cab, null, GLASS[0], GLASS[1], GLASS[2]);
  const fz = t.L / 2, y0 = t.clr;
  det.box(t.W * 0.9, 0.22, t.L * 0.86, 0, y0 + 0.06, 0, 0x08080a, 0.9, 0); // underbody
  det.box(t.W * 0.98, 0.2, 0.2, 0, y0 + 0.14, fz - 0.04, 0x101012, 0.5, 0.3); // bumpers
  det.box(t.W * 0.98, 0.2, 0.2, 0, y0 + 0.14, -fz + 0.04, 0x101012, 0.5, 0.3);
  det.box(t.W * 0.5, 0.16, 0.06, 0, y0 + 0.36, fz + 0.035, 0x050506, 0.35, 0.6); // grille
  const lh = top[top.length - 3][1] - 0.13;
  for (const s of [-1, 1]) {
    det.box(0.42, 0.13, 0.07, s * (t.W / 2 - 0.3), lh, fz + 0.03, 0xfff2d0, 0.2, 0.2, -5); // headlights
    det.box(0.4, 0.13, 0.07, s * (t.W / 2 - 0.3), top[2][1] - 0.16, -fz - 0.03, 0xff1a10, 0.25, 0.2, -2.2); // tail lights
    det.box(0.08, 0.1, 0.17, s * (t.W / 2 + 0.07), t.cab[t.cab.length - 1][1] + 0.08, t.cab[t.cab.length - 1][0] - 0.25, 0x0c0c0e, 0.4, 0.4); // mirrors
  }
  det.box(0.5, 0.12, 0.02, 0, y0 + 0.2, fz + 0.07, 0xdadada, 0.5, 0.1); // plates
  det.box(0.5, 0.12, 0.02, 0, y0 + 0.32, -fz - 0.07, 0xdadada, 0.5, 0.1);
  if (t === TYPES.pickup) det.box(t.W * 0.86, 0.5, 2.0, 0, 0.78, -1.62, 0x0c0c0d, 0.8, 0.1); // bed liner
  return { paint: paint.build(), detail: det.build() };
}

function buildWheel() {
  const gb = new GeoBuilder();
  const tire = new THREE.CylinderGeometry(1, 1, 0.26, 20).rotateZ(Math.PI / 2);
  gb.add(tire, null, 0x0b0b0c, 0.85, 0);
  gb.add(new THREE.CylinderGeometry(0.64, 0.64, 0.275, 16).rotateZ(Math.PI / 2), null, 0x9a9da3, 0.3, 0.9);
  gb.add(new THREE.CylinderGeometry(0.2, 0.2, 0.3, 10).rotateZ(Math.PI / 2), null, 0x2a2b2e, 0.4, 0.8);
  for (let i = 0; i < 5; i++) gb.add(new THREE.BoxGeometry(0.285, 0.62, 0.13), M(0, 0, 0, (i / 5) * TAU), 0x15161a, 0.5, 0.6);
  return gb.build();
}

const _m = new THREE.Matrix4(), _l = new THREE.Matrix4(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _p = new THREE.Vector3(), _s = new THREE.Vector3(1, 1, 1), _c = new THREE.Color(), _v = new THREE.Vector3();
const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);
const _hit = {};

export class Vehicles {
  constructor(game) {
    this.game = game;
    this.list = [];
    this.traffic = [];
    const scene = game.scene;
    const paintMat = new THREE.MeshPhysicalMaterial({ color: 0xffffff, metalness: 0.5, roughness: 0.36, clearcoat: 1, clearcoatRoughness: 0.07 });
    const detMat = makeVPBR({}, 'char');
    this.T = {};
    for (const name of TYPE_NAMES) {
      const t = TYPES[name], g = buildCar(t);
      const mk = (geo, mat) => {
        const im = new THREE.InstancedMesh(geo, mat, CAP);
        im.castShadow = true; im.receiveShadow = true; im.frustumCulled = false;
        im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        for (let i = 0; i < CAP; i++) { im.setMatrixAt(i, ZERO); im.setColorAt(i, _c.setRGB(1, 1, 1)); }
        scene.add(im);
        return im;
      };
      const free = [];
      for (let i = CAP - 1; i >= 0; i--) free.push(i);
      this.T[name] = { t, paint: mk(g.paint, paintMat), detail: mk(g.detail, detMat), free };
    }
    this.wheelCap = CAP * TYPE_NAMES.length * 4;
    this.wheels = new THREE.InstancedMesh(buildWheel(), detMat, this.wheelCap);
    this.wheels.castShadow = true; this.wheels.frustumCulled = false;
    this.wheels.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < this.wheelCap; i++) this.wheels.setMatrixAt(i, ZERO);
    scene.add(this.wheels);
    this.wheelFree = [];
    for (let i = this.wheelCap / 4 - 1; i >= 0; i--) this.wheelFree.push(i);
    this.clock = 0;
    this.spawnT = 0;
    this.trafficTarget = 30;
    this.dirty = true;
    game.events.on('blast', (x, y, z, radius, power, opts) => this.onBlast(x, y, z, radius, power, opts));
  }

  // ------------------------------------------------------------------ creation
  add(type, x, z, yaw, mode, color) {
    const T = this.T[type];
    if (!T || !T.free.length || !this.wheelFree.length) return null;
    const v = {
      type, t: T.t, slot: T.free.pop(), wslot: this.wheelFree.pop(), x, y: 0, z, yaw, pitch: 0, roll: 0, speed: 0, mode,
      hp: 100, color: color ?? pick(PAINTS), spin: 0, steer: 0, burn: 0, smokeAcc: 0, alarm: 0, crushed: 1,
      vel: new THREE.Vector3(), w: new THREE.Vector3(), q: new THREE.Quaternion(), rest: 0, dead: false, stuck: 0, honk: 0,
      axis: 'z', sign: 1, road: 0, turn: null, dirty: true,
    };
    v.y = this.game.destruction.groundAt(x, z);
    _c.set(v.color);
    T.paint.setColorAt(v.slot, _c);
    T.paint.instanceColor.needsUpdate = true;
    this.list.push(v);
    this.write(v);
    return v;
  }

  remove(v) {
    const T = this.T[v.type];
    T.paint.setMatrixAt(v.slot, ZERO); T.detail.setMatrixAt(v.slot, ZERO);
    for (let i = 0; i < 4; i++) this.wheels.setMatrixAt(v.wslot * 4 + i, ZERO);
    T.free.push(v.slot); this.wheelFree.push(v.wslot);
    T.paint.instanceMatrix.needsUpdate = T.detail.instanceMatrix.needsUpdate = this.wheels.instanceMatrix.needsUpdate = true;
    let i = this.list.indexOf(v); if (i >= 0) this.list.splice(i, 1);
    i = this.traffic.indexOf(v); if (i >= 0) this.traffic.splice(i, 1);
    v.dead = true;
  }

  /** Parked cars along the kerbs and in the parking lots. */
  populate() {
    const city = this.game.city, rng = new RNG(4711);
    const types = ['sedan', 'sedan', 'hatch', 'suv', 'suv', 'sport', 'van', 'pickup', 'hatch', 'sedan'];
    for (let r = 0; r <= NB; r++) {
      const po = city.parkOffset(r);
      for (let k = 0; k < NB; k++) {
        for (let a = city.blockMin[k] + 10; a < city.blockMax[k] - 10; a += 6.4) {
          for (const side of [-1, 1]) {
            if ((r === 0 && side < 0) || (r === NB && side > 0)) continue;
            for (const axis of ['z', 'x']) {
              if (rng.next() > 0.078) continue;
              const perp = city.roadC[r] + side * po;
              // heading: the travel direction of that side of the road
              let yaw, x, z;
              if (axis === 'z') { x = perp + rng.range(-0.12, 0.12); z = a + rng.range(-0.5, 0.5); yaw = side < 0 ? 0 : Math.PI; }
              else { x = a + rng.range(-0.5, 0.5); z = perp + rng.range(-0.12, 0.12); yaw = side > 0 ? Math.PI / 2 : -Math.PI / 2; }
              this.add(rng.pick(types), x, z, yaw + rng.range(-0.03, 0.03), 'parked', rng.pick(PAINTS));
            }
          }
        }
      }
    }
    for (const sp of city.lotSpots) {
      if (rng.next() > 0.5) continue;
      this.add(rng.pick(types), sp.x, sp.z, sp.yaw + (rng.chance(0.5) ? Math.PI : 0), 'parked', rng.pick(PAINTS));
    }
  }

  laneCoord(axis, sign, road) {
    const city = this.game.city, lo = city.laneOffset(road);
    return city.roadC[road] + (axis === 'x' ? sign * lo : -sign * lo);
  }

  spawnTraffic() {
    const game = this.game, city = game.city, p = game.player.pos;
    const cam = game.camera; cam.getWorldDirection(_v);
    for (let tries = 0; tries < 12; tries++) {
      const axis = Math.random() < 0.5 ? 'x' : 'z', road = randInt(0, NB), sign = Math.random() < 0.5 ? -1 : 1;
      // spawn mid-block
      const k = randInt(0, NB - 1);
      const along = rand(city.blockMin[k] + 12, city.blockMax[k] - 12);
      const perp = this.laneCoord(axis, sign, road);
      const x = axis === 'z' ? perp : along, z = axis === 'z' ? along : perp;
      const dx = x - p.x, dz = z - p.z, d = Math.hypot(dx, dz);
      if (d < 70 || d > 300) continue;
      if (d < 150 && (dx * _v.x + dz * _v.z) / d > 0.3) continue;
      if (game.destruction.pile(x, z) > 0.5) continue;
      let ok = true;
      for (const o of this.list) if (Math.abs(o.x - x) < 9 && Math.abs(o.z - z) < 9) { ok = false; break; }
      if (!ok) continue;
      const yaw = axis === 'z' ? (sign > 0 ? 0 : Math.PI) : (sign > 0 ? Math.PI / 2 : -Math.PI / 2);
      const v = this.add(pick(['sedan', 'sedan', 'hatch', 'suv', 'sport', 'van', 'pickup']), x, z, yaw, 'traffic');
      if (!v) return;
      v.axis = axis; v.sign = sign; v.road = road; v.cruise = rand(9, 13.5); v.speed = v.cruise * 0.8;
      this.traffic.push(v);
      return;
    }
  }

  // ------------------------------------------------------------------ queries
  raycast(ox, oy, oz, dx, dy, dz, maxT, tMin) {
    let best = maxT, hit = null;
    for (const v of this.list) {
      const cx = v.x - ox, cz = v.z - oz, cy = v.y + 0.8 - oy;
      const tc = cx * dx + cy * dy + cz * dz;
      if (tc < tMin - 4 || tc > best + 4) continue;
      const d2 = cx * cx + cy * cy + cz * cz - tc * tc;
      if (d2 > 11) continue;
      // ray in car space (yaw only)
      const s = Math.sin(-v.yaw), c = Math.cos(-v.yaw);
      const lox = -(cx * c + cz * s), loz = -(-cx * s + cz * c), loy = oy - v.y;
      const ldx = dx * c + dz * s, ldz = -dx * s + dz * c;
      const hx = v.t.W / 2, hz = v.t.L / 2, h1 = v.t.h * v.crushed, h0 = 0.15;
      let t0 = tMin, t1 = best;
      // slabs
      if (Math.abs(ldx) < 1e-6) { if (Math.abs(lox) > hx) continue; } else { let a = (-hx - lox) / ldx, b = (hx - lox) / ldx; if (a > b) { const q = a; a = b; b = q; } t0 = Math.max(t0, a); t1 = Math.min(t1, b); }
      if (Math.abs(dy) < 1e-6) { if (loy < h0 || loy > h1) continue; } else { let a = (h0 - loy) / dy, b = (h1 - loy) / dy; if (a > b) { const q = a; a = b; b = q; } t0 = Math.max(t0, a); t1 = Math.min(t1, b); }
      if (Math.abs(ldz) < 1e-6) { if (Math.abs(loz) > hz) continue; } else { let a = (-hz - loz) / ldz, b = (hz - loz) / ldz; if (a > b) { const q = a; a = b; b = q; } t0 = Math.max(t0, a); t1 = Math.min(t1, b); }
      if (t0 <= t1 && t0 < best) { best = t0; hit = v; }
    }
    if (!hit) return null;
    _hit.t = best; _hit.v = hit;
    return _hit;
  }

  /** Push a circle out of cars (player / robots). */
  collideCircle(o, r, y) {
    let hit = false;
    for (const v of this.list) {
      const dx = o.x - v.x, dz = o.z - v.z;
      if (dx * dx + dz * dz > 16 || y > v.y + v.t.h + 0.3) continue;
      const s = Math.sin(-v.yaw), c = Math.cos(-v.yaw);
      const lx = dx * c + dz * s, lz = -dx * s + dz * c;
      const hx = v.t.W / 2, hz = v.t.L / 2;
      const px = clamp(lx, -hx, hx), pz = clamp(lz, -hz, hz);
      let ex = lx - px, ez = lz - pz;
      const d2 = ex * ex + ez * ez;
      if (d2 >= r * r) continue;
      hit = true;
      let nx, nz;
      if (d2 > 1e-6) { const d = Math.sqrt(d2), push = r - d; nx = lx + (ex / d) * push; nz = lz + (ez / d) * push; }
      else { const a = hx - Math.abs(lx), b = hz - Math.abs(lz); if (a < b) { nx = (lx < 0 ? -1 : 1) * (hx + r); nz = lz; } else { nx = lx; nz = (lz < 0 ? -1 : 1) * (hz + r); } }
      // back to world
      const s2 = Math.sin(v.yaw), c2 = Math.cos(v.yaw);
      o.x = v.x + nx * c2 + nz * s2; o.z = v.z - nx * s2 + nz * c2;
    }
    return hit;
  }

  // ------------------------------------------------------------------ damage
  damage(v, dmg, x, y, z) {
    if (v.mode === 'wreck' && v.burn <= 0 && v.hp <= 0) return;
    const was = v.hp;
    v.hp -= dmg;
    if (v.mode === 'traffic' && was > 0) { v.cruise = 0; v.alarm = 3; }
    if (v.mode === 'parked' && was === 100 && v.hp < 100 && Math.random() < 0.3) this.alarmOn(v);
    if (v.hp <= 0 && was > 0) this.explode(v);
  }

  alarmOn(v) {
    if (v.alarm > 0) return;
    v.alarm = 6;
    this.game.audio?.play('car_alarm', { x: v.x, y: v.y + 1, z: v.z, volume: 0.6 });
  }

  explode(v) {
    const game = this.game;
    v.hp = 0;
    this.toWreck(v);
    v.vel.set(rand(-3, 3), rand(7, 11), rand(-3, 3));
    v.w.set(rand(-4, 4), rand(-2, 2), rand(-4, 4));
    v.burn = rand(18, 40);
    game.events.emit('carDestroyed', v);
    game.explode(v.x, v.y + 0.7, v.z, 7.5, 12, 1.0, { fromCar: v });
  }

  toWreck(v) {
    if (v.mode === 'thrown') return;
    const i = this.traffic.indexOf(v);
    if (i >= 0) this.traffic.splice(i, 1);
    v.mode = 'thrown'; v.rest = 0;
    _e.set(v.pitch, v.yaw, v.roll); v.q.setFromEuler(_e);
    if (v.hp <= 0) {
      const T = this.T[v.type];
      _c.set(v.color).multiplyScalar(0.06).addScalar(0.012);
      T.paint.setColorAt(v.slot, _c); T.paint.instanceColor.needsUpdate = true;
      _c.setRGB(0.25, 0.25, 0.25);
      T.detail.setColorAt(v.slot, _c); T.detail.instanceColor.needsUpdate = true;
    }
  }

  onBlast(x, y, z, radius, power, opts = {}) {
    for (const v of this.list) {
      if (opts.fromCar === v) continue;
      const dx = v.x - x, dy = v.y + 0.6 - y, dz = v.z - z, d = Math.hypot(dx, dy, dz);
      if (d > radius * 1.5) { if (d < radius * 1.5 + 45 && v.mode === 'parked' && Math.random() < 0.25) this.alarmOn(v); continue; }
      const k = clamp(1 - d / (radius * 1.5), 0, 1);
      const inv = 1 / Math.max(d, 1);
      const push = power * k * (opts.soft ? 0.5 : 1);
      if (push > 2.5) {
        this.toWreck(v);
        v.vel.x += dx * inv * push * 0.9; v.vel.z += dz * inv * push * 0.9; v.vel.y += push * 0.55 + 2;
        v.w.x += rand(-1, 1) * push * 0.35; v.w.z += rand(-1, 1) * push * 0.35; v.w.y += rand(-1, 1) * push * 0.15;
        v.rest = 0;
      }
      if (!opts.soft) {
        const dmg = 130 * k * (opts.mega ? 2 : 1);
        if (v.hp > 0) {
          v.hp -= dmg;
          if (v.hp <= 0) {
            // chain reaction, slightly delayed
            const vv = v;
            game_later(this.game, rand(0.15, 0.7), () => { if (!vv.dead) { vv.hp = 1; this.damage(vv, 5); } });
            v.hp = 1;
          } else if (Math.random() < 0.5) this.alarmOn(v);
        }
      }
    }
  }

  // ------------------------------------------------------------------ transforms
  write(v) {
    const T = this.T[v.type], t = v.t;
    if (v.mode === 'thrown' || v.mode === 'wreck') _q.copy(v.q);
    else { _e.set(v.pitch, v.yaw, v.roll); _q.setFromEuler(_e); }
    _m.compose(_p.set(v.x, v.y, v.z), _q, _s.set(1, v.crushed, 1));
    T.paint.setMatrixAt(v.slot, _m);
    T.detail.setMatrixAt(v.slot, _m);
    T.paint.instanceMatrix.needsUpdate = T.detail.instanceMatrix.needsUpdate = true;
    const wr = t.wr * (v.crushed < 1 ? 0.8 : 1);
    for (let i = 0; i < 4; i++) {
      const front = i < 2, side = i % 2 ? 1 : -1;
      _e.set(v.spin, front ? v.steer : 0, 0); _q2.setFromEuler(_e);
      _l.compose(_p.set(side * (t.W / 2 - 0.16), wr, front ? t.wx[0] : t.wx[1]), _q2, _s.set(1, wr, wr));
      _l.premultiply(_m);
      this.wheels.setMatrixAt(v.wslot * 4 + i, _l);
    }
    _s.set(1, 1, 1);
    this.wheels.instanceMatrix.needsUpdate = true;
  }

  lightGreen(axis, i, j) {
    // 22 s cycle: NS green 0-9, yellow 9-11, EW green 11-20, yellow 20-22
    const ph = (this.clock + ((i * 3 + j * 5) % 4) * 5.5) % 22;
    return axis === 'z' ? ph < 9 : ph >= 11 && ph < 20;
  }
  lightState(axis, i, j) {
    const ph = (this.clock + ((i * 3 + j * 5) % 4) * 5.5) % 22;
    if (axis === 'z') return ph < 9 ? 2 : ph < 11 ? 1 : 0;
    return ph >= 11 && ph < 20 ? 2 : ph >= 20 ? 1 : 0;
  }

  update(dt) {
    if (dt <= 0) return;
    const game = this.game, city = game.city, des = game.destruction, fx = game.fx, p = game.player.pos;
    this.clock += dt;
    this.spawnT -= dt;
    if (this.spawnT <= 0) { this.spawnT = 0.5; if (this.traffic.length < this.trafficTarget) this.spawnTraffic(); }

    // ---- traffic
    for (let n = this.traffic.length - 1; n >= 0; n--) {
      const v = this.traffic[n];
      const dP = Math.hypot(v.x - p.x, v.z - p.z);
      if (dP > 340) { this.remove(v); continue; }
      const axisZ = v.axis === 'z';
      let along = axisZ ? v.z : v.x, perp = axisZ ? v.x : v.z;
      let target = v.cruise;
      // next intersection ahead
      let nr = -1, nd = 1e9;
      for (let r = 0; r <= NB; r++) { const d = (city.roadC[r] - along) * v.sign; if (d > -1 && d < nd) { nd = d; nr = r; } }
      if (nr >= 0) {
        const stopD = nd - (city.roadHalf[nr] + 6.2);
        const ii = axisZ ? v.road : nr, jj = axisZ ? nr : v.road;
        if (stopD > -1.5 && stopD < 34 && !this.lightGreen(v.axis, ii, jj)) target = Math.min(target, Math.sqrt(Math.max(0, 2 * 5 * (stopD - 0.3))));
        // decide a turn when entering the junction
        if (!v.turn && nd < city.roadHalf[nr] + 2 && v.turnFor !== nr) {
          v.turnFor = nr;
          const r = Math.random();
          const other = axisZ ? 'x' : 'z';
          const here = perp;
          const lim = city.half - 30;
          if (r < 0.22 || r > 0.8) {
            // right turn: for axis z moving +z the right is -x ; general: new sign
            const right = r < 0.22;
            let ns;
            if (axisZ) ns = right ? -v.sign : v.sign; else ns = right ? v.sign : -v.sign;
            if ((ns > 0 && here < lim) || (ns < 0 && here > -lim)) {
              v.turn = { axis: other, sign: ns, road: nr, at: this.laneCoord(other, ns, nr) };
            }
          }
          // dead end ahead? must turn
          if (!v.turn && ((v.sign > 0 && along > lim) || (v.sign < 0 && along < -lim))) {
            const ns = here > 0 ? -1 : 1;
            v.turn = { axis: other, sign: ns, road: nr, at: this.laneCoord(other, ns, nr) };
          }
        }
      }
      if (v.turn) {
        target = Math.min(target, 6.5);
        if ((v.turn.at - along) * v.sign <= 0) {
          // switch axis: continuous position
          const t = v.turn;
          v.axis = t.axis; v.sign = t.sign; v.road = t.road; v.turn = null;
          const tmp = along; along = perp; perp = t.at; void tmp;
          if (v.axis === 'z') { v.z = along; v.x = perp; } else { v.x = along; v.z = perp; }
          continue;
        }
      }
      // obstacles ahead
      const fxd = axisZ ? 0 : v.sign, fzd = axisZ ? v.sign : 0;
      let gap = 1e9;
      for (const o of this.list) {
        if (o === v) continue;
        const dx = o.x - v.x, dz = o.z - v.z;
        const f = dx * fxd + dz * fzd;
        if (f < 0.5 || f > 26) continue;
        const l = Math.abs(dx * fzd - dz * fxd);
        if (l > 1.7) continue;
        if (f < gap) gap = f;
      }
      { const dx = p.x - v.x, dz = p.z - v.z, f = dx * fxd + dz * fzd; if (f > 0 && f < 16 && Math.abs(dx * fzd - dz * fxd) < 1.8) gap = Math.min(gap, f); }
      if (game.bots) for (const b of game.bots.list) { const dx = b.x - v.x, dz = b.z - v.z, f = dx * fxd + dz * fzd; if (f > 0 && f < 14 && Math.abs(dx * fzd - dz * fxd) < 1.7 && !b.react) gap = Math.min(gap, f); }
      if (des.pile(v.x + fxd * 7, v.z + fzd * 7) > 0.6 || des.pile(v.x + fxd * 3.5, v.z + fzd * 3.5) > 0.5) gap = Math.min(gap, 5);
      if (gap < 1e8) target = Math.min(target, Math.max(0, (gap - 6.5) * 1.1));
      if (v.alarm > 0) { v.alarm -= dt; target = 0; }
      v.speed = v.speed < target ? Math.min(target, v.speed + 4.2 * dt) : Math.max(target, v.speed - 11 * dt);
      if (v.speed < 0.3 && target < 0.3) {
        v.stuck += dt;
        if (v.stuck > 5 && v.honk <= 0 && dP < 80) { v.honk = rand(4, 9); game.audio?.play('car_horn', { x: v.x, y: v.y + 1, z: v.z, volume: 0.5 }); }
        if (v.stuck > 14 && gap < 9) {
          // give up: turn around
          v.sign = -v.sign; v.stuck = 0; v.turn = null; v.turnFor = -1;
          perp = this.laneCoord(v.axis, v.sign, v.road);
        }
      } else v.stuck = 0;
      v.honk -= dt;
      along += v.sign * v.speed * dt;
      const lane = this.laneCoord(v.axis, v.sign, v.road);
      perp += clamp(lane - perp, -2.5 * dt, 2.5 * dt);
      if (axisZ) { v.z = along; v.x = perp; } else { v.x = along; v.z = perp; }
      const wantYaw = axisZ ? (v.sign > 0 ? 0 : Math.PI) : (v.sign > 0 ? Math.PI / 2 : -Math.PI / 2);
      const prevYaw = v.yaw;
      v.yaw = dampAngle(v.yaw, wantYaw, 5.5, dt);
      v.steer = clamp((v.yaw - prevYaw) / Math.max(dt, 1e-4) * 0.25, -0.5, 0.5);
      v.y = damp(v.y, des.groundAt(v.x, v.z), 10, dt);
      v.spin += (v.speed / v.t.wr) * dt;
      v.pitch = damp(v.pitch, clamp((target - v.speed) * -0.01, -0.03, 0.03), 5, dt);
      this.write(v);
    }

    // ---- everything: burning, tumbling, crushing
    for (let n = this.list.length - 1; n >= 0; n--) {
      const v = this.list[n];
      if (v.alarm > 0 && v.mode !== 'traffic') v.alarm -= dt;
      const dP2 = (v.x - p.x) * (v.x - p.x) + (v.z - p.z) * (v.z - p.z);
      // smoke / fire from damage
      if (v.hp < 55 && v.hp > 0 && dP2 < 200 * 200) {
        v.smokeAcc += dt * (v.hp < 28 ? 9 : 4);
        while (v.smokeAcc >= 1) {
          v.smokeAcc -= 1;
          const fz = Math.cos(v.yaw) * v.t.L * 0.32, fxx = Math.sin(v.yaw) * v.t.L * 0.32;
          if (v.hp < 28) fx.flame(v.x + fxx, v.y + 1, v.z + fz, 1.1, rand(-0.4, 0.4), rand(1.5, 3), rand(-0.4, 0.4), rand(0.4, 0.8));
          fx.smoke(v.x + fxx, v.y + 1.1, v.z + fz, 1.3, rand(-0.3, 0.3), rand(1.5, 3), rand(-0.3, 0.3), rand(2, 4), v.hp < 28 ? 0.06 : 0.3, 0.5);
        }
        if (v.hp < 28) { v.hp -= dt * 5; if (v.hp <= 0) { v.hp = 1; this.damage(v, 5); } }
      }
      if (v.burn > 0) {
        v.burn -= dt;
        if (dP2 < 220 * 220) {
          v.smokeAcc += dt * 9;
          while (v.smokeAcc >= 1) {
            v.smokeAcc -= 1;
            fx.flame(v.x + rand(-0.8, 0.8), v.y + 0.7, v.z + rand(-0.8, 0.8), 1.6, rand(-0.5, 0.5), rand(2, 4), rand(-0.5, 0.5), rand(0.5, 1));
            if (Math.random() < 0.45) fx.smoke(v.x, v.y + 1.6, v.z, 2.2, rand(-0.4, 0.4), rand(2.5, 5), rand(-0.4, 0.4), rand(4, 8), 0.05, 0.65);
          }
          if (Math.random() < dt * 4) fx.light(v.x, v.y + 1.5, v.z, 1, 0.5, 0.18, 70, 0.25);
        }
      }
      // crushed by rubble
      if (v.mode !== 'thrown') {
        const pl = des.pile(v.x, v.z);
        const gy = city.groundY(v.x, v.z);
        if (pl > 0.75 && v.y < gy + pl - 0.4 && v.crushed === 1) {
          v.crushed = 0.5;
          const i = this.traffic.indexOf(v); if (i >= 0) this.traffic.splice(i, 1);
          if (v.mode !== 'wreck') { v.mode = 'wreck'; _e.set(v.pitch, v.yaw, v.roll); v.q.setFromEuler(_e); }
          game.audio?.play('car_crash', { x: v.x, y: v.y, z: v.z });
          game.events.emit('carDestroyed', v);
          if (v.hp > 0 && Math.random() < 0.35) { const vv = v; game_later(game, rand(0.3, 1.5), () => { if (!vv.dead && vv.hp > 0) { vv.hp = 1; this.damage(vv, 5); } }); } else if (v.hp > 0) v.hp = 0;
          this.write(v);
        }
      }
      if (v.mode === 'thrown') this.stepThrown(v, dt);
    }
  }

  /** Rigid-body tumbling for cars thrown by explosions. */
  stepThrown(v, dt) {
    const des = this.game.des || this.game.destruction, fx = this.game.fx;
    const h = Math.min(dt, 1 / 30);
    v.vel.y -= 20 * h;
    v.x += v.vel.x * h; v.y += v.vel.y * h; v.z += v.vel.z * h;
    const q = v.q, w = v.w, hh = 0.5 * h;
    const nx = q.x + hh * (w.x * q.w + w.y * q.z - w.z * q.y), ny = q.y + hh * (w.y * q.w + w.z * q.x - w.x * q.z), nz = q.z + hh * (w.z * q.w + w.x * q.y - w.y * q.x), nw = q.w + hh * (-w.x * q.x - w.y * q.y - w.z * q.z);
    q.set(nx, ny, nz, nw).normalize();
    // box centred at half height in car space; support along world Y
    const hx = v.t.W / 2, hy = (v.t.h * v.crushed) / 2, hz = v.t.L / 2;
    const r10 = 2 * (q.x * q.y + q.w * q.z), r11 = 1 - 2 * (q.x * q.x + q.z * q.z), r12 = 2 * (q.y * q.z - q.w * q.x);
    const sup = Math.abs(r10) * hx + Math.abs(r11) * hy + Math.abs(r12) * hz;
    const cy = v.y + r11 * hy; // centre height (car origin is at the wheels' ground contact)
    const g = des.groundAt(v.x, v.z);
    const top = this.game.buildings.solidTop(v.x, cy - sup, v.z);
    const gg = Math.max(g, top);
    if (cy - sup < gg) {
      v.y += gg - (cy - sup);
      const imp = -v.vel.y;
      if (v.vel.y < 0) v.vel.y = imp > 2.5 ? imp * 0.28 : 0;
      v.vel.x *= imp > 2.5 ? 0.6 : Math.max(0, 1 - 5 * h); v.vel.z *= imp > 2.5 ? 0.6 : Math.max(0, 1 - 5 * h);
      if (imp > 4) {
        w.x = w.x * 0.5 + rand(-1.5, 1.5); w.z = w.z * 0.5 + rand(-1.5, 1.5); w.y *= 0.5;
        fx.sparks(v.x, gg + 0.2, v.z, 10, 10, 8, 6, 3, 16, 0.07, 0.5);
        fx.impactDust(v.x, gg, v.z, 3, imp);
        this.game.audio?.play('car_crash', { x: v.x, y: v.y, z: v.z, volume: clamp(imp / 14, 0.3, 1) });
      }
      // settle on wheels or roof
      const s = r11 < 0 ? -1 : 1;
      // up axis of the car in world space = column 1 of R
      const ux = 2 * (q.x * q.y - q.w * q.z), uz = 2 * (q.y * q.z + q.w * q.x);
      // torque = (s*up) x worldUp = (-s*uz? ...)
      w.x += -s * uz * 26 * h; w.z += s * ux * 26 * h;
      const dmp = Math.max(0, 1 - 6 * h);
      w.multiplyScalar(dmp);
      if (v.vel.lengthSq() < 0.4 && w.lengthSq() < 1) v.rest += h; else v.rest = 0;
      if (v.rest > 0.5) { v.mode = 'wreck'; v.vel.set(0, 0, 0); w.set(0, 0, 0); }
    }
    // collide with standing walls
    if (this.game.buildings.pointSolid(v.x, cy, v.z) >= 0) { v.x -= v.vel.x * h * 1.5; v.z -= v.vel.z * h * 1.5; v.vel.x *= -0.35; v.vel.z *= -0.35; }
    const lim = this.game.city.outer + 30;
    if (Math.abs(v.x) > lim || Math.abs(v.z) > lim + 60) { this.remove(v); return; }
    this.write(v);
  }
}

function game_later(game, t, fn) {
  game.destruction.timers.push({ t, fn });
}
