// Street furniture and vegetation: lamps (+ light pools), traffic lights, palms, trees, hydrants, benches, bus stops,
// the plaza sculpture, the park fountain and beach umbrellas. Everything is instanced.
import * as THREE from 'three';
import { GeoBuilder, makeVPBR, patchMaterial, GU } from '../gfx/materials.js';
import { makeCanvas, canvasTex } from '../gfx/textures.js';
import { NB, CURB_H, SIDEWALK } from './city.js';
import { RNG, TAU, rand } from '../core/utils.js';

const M = GeoBuilder.mat;
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _c = new THREE.Color();
const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);
const _hit = {};

class PropSet {
  constructor(scene, geo, mat, items, { shadow = true, receive = true } = {}) {
    this.items = items; // {x,y,z,ry,s, sx?}
    this.mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, items.length));
    this.mesh.castShadow = shadow; this.mesh.receiveShadow = receive; this.mesh.frustumCulled = false;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      _e.set(it.rx || 0, it.ry || 0, 0); _q.setFromEuler(_e);
      _m.compose(_p.set(it.x, it.y, it.z), _q, _s.set((it.sx || 1) * (it.s || 1), it.s || 1, it.s || 1));
      this.mesh.setMatrixAt(i, _m);
      it.alive = true;
    }
    this.mesh.count = items.length;
    this.mesh.instanceMatrix.needsUpdate = true;
    scene.add(this.mesh);
  }
  hide(i) {
    if (!this.items[i].alive) return false;
    this.items[i].alive = false;
    this.mesh.setMatrixAt(i, ZERO);
    this.mesh.instanceMatrix.needsUpdate = true;
    return true;
  }
}

function frondTexture() {
  const c = makeCanvas(256, 512), g = c.getContext('2d');
  g.clearRect(0, 0, 256, 512);
  g.lineCap = 'round';
  for (let i = 0; i < 46; i++) {
    const t = i / 45, y = 500 - t * 480;
    const len = 118 * Math.sin(Math.min(1, t * 1.25 + 0.12) * Math.PI) ** 0.7 + 10;
    for (const s of [-1, 1]) {
      const gr = g.createLinearGradient(128, y, 128 + s * len, y - 26);
      gr.addColorStop(0, '#2c5a22'); gr.addColorStop(1, '#6c9a3a');
      g.strokeStyle = gr; g.lineWidth = 9;
      g.beginPath(); g.moveTo(128, y); g.quadraticCurveTo(128 + s * len * 0.5, y - 6, 128 + s * len, y - 30 + t * 8); g.stroke();
    }
  }
  g.strokeStyle = '#3d4a22'; g.lineWidth = 7; g.beginPath(); g.moveTo(128, 510); g.lineTo(128, 14); g.stroke();
  return canvasTex(c, { srgb: true, aniso: 4 });
}
function glowTexture() {
  const c = makeCanvas(128, 128), g = c.getContext('2d');
  const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.35, 'rgba(255,255,255,0.45)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  return canvasTex(c, { srgb: false, mips: true });
}

function lampGeo() {
  const gb = new GeoBuilder(), K = 0x2a2d31;
  gb.cyl(0.085, 0.12, 7.6, 8, 0, 3.8, 0, K, 0.5, 0.7);
  gb.cyl(0.2, 0.24, 0.5, 8, 0, 0.25, 0, K, 0.5, 0.7);
  gb.box(2.3, 0.09, 0.09, 1.1, 7.66, 0, K, 0.5, 0.7, 0, 0, 0, 0.05);
  gb.box(0.9, 0.14, 0.38, 2.25, 7.68, 0, 0x1c1e21, 0.5, 0.7);
  gb.box(0.74, 0.03, 0.3, 2.25, 7.6, 0, 0xffe2b0, 0.3, 0, -9);
  return gb.build();
}
function signalGeo() {
  const gb = new GeoBuilder(), K = 0x24262a;
  gb.cyl(0.1, 0.13, 6.2, 8, 0, 3.1, 0, K, 0.5, 0.7);
  gb.cyl(0.07, 0.07, 5.6, 6, 2.8, 5.9, 0, K, 0.5, 0.7, 0, 0, 0, Math.PI / 2);
  gb.box(0.4, 1.2, 0.32, 5.5, 5.6, 0, 0x111214, 0.5, 0.4);
  gb.box(0.5, 1.3, 0.04, 5.5, 5.6, 0.18, 0xd9a21b, 0.6, 0.1);
  return gb.build();
}
function palmTrunkGeo() {
  const gb = new GeoBuilder();
  const segs = 9, H = 9;
  for (let i = 0; i < segs; i++) {
    const t = i / segs, t2 = (i + 1) / segs;
    const off = (x) => Math.sin(x * 1.5) * 0.9 * x;
    const r = 0.24 - t * 0.09;
    gb.add(new THREE.CylinderGeometry(r - 0.012, r + 0.012, H / segs + 0.06, 9), M(off((t + t2) / 2), (t + t2) / 2 * H, 0, 0, 0, -(off(t2) - off(t)) / (H / segs)), i % 2 ? 0x6b5a45 : 0x7a6850, 0.9, 0);
  }
  gb.sphere(0.42, 8, 6, Math.sin(1.5) * 0.9, H, 0, 0x4a4030, 0.9, 0);
  return gb.build();
}
function palmFrondGeo() {
  const parts = [], top = new THREE.Vector3(Math.sin(1.5) * 0.9, 9.05, 0);
  const n = 11;
  for (let i = 0; i < n; i++) {
    const g = new THREE.PlaneGeometry(1.5, 4.4, 1, 7);
    g.translate(0, 2.2, 0);
    const pos = g.attributes.position;
    const droop = 0.5 + (i % 3) * 0.28;
    for (let v = 0; v < pos.count; v++) {
      const y = pos.getY(v), t = y / 4.4;
      // bend: fronds arc up then droop
      pos.setXYZ(v, pos.getX(v) * (1 - t * 0.35), Math.sin(t * 1.9) * 1.6 - t * t * droop * 2.2, y * 0.9 + 0.2);
    }
    g.rotateY((i / n) * TAU + (i % 2) * 0.2);
    g.translate(top.x, top.y, top.z);
    g.computeVertexNormals();
    parts.push(g);
  }
  const gb = new GeoBuilder();
  for (const g of parts) gb.parts.push(g.toNonIndexed());
  // merge manually (keep uv for the texture)
  const total = parts.reduce((a, g) => a + g.index.count, 0);
  const P = new Float32Array(total * 3), N = new Float32Array(total * 3), U = new Float32Array(total * 2);
  let o = 0;
  for (const g of gb.parts) {
    P.set(g.attributes.position.array, o * 3); N.set(g.attributes.normal.array, o * 3); U.set(g.attributes.uv.array, o * 2);
    o += g.attributes.position.count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(P, 3)); out.setAttribute('normal', new THREE.BufferAttribute(N, 3)); out.setAttribute('uv', new THREE.BufferAttribute(U, 2));
  return out;
}
function treeGeo() {
  const gb = new GeoBuilder(), rng = new RNG(31);
  gb.cyl(0.14, 0.2, 2.6, 7, 0, 1.3, 0, 0x4a3a2c, 0.9, 0);
  const blobs = [[0, 3.6, 0, 1.7], [0.9, 3.2, 0.3, 1.2], [-0.8, 3.3, -0.4, 1.25], [0.2, 4.5, -0.2, 1.2], [-0.2, 3.1, 0.9, 1.1]];
  for (const b of blobs) {
    const g = new THREE.IcosahedronGeometry(b[3], 1);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) { const k = 0.82 + rng.next() * 0.36; p.setXYZ(i, p.getX(i) * k, p.getY(i) * k * 0.85, p.getZ(i) * k); }
    g.computeVertexNormals();
    gb.add(g, M(b[0], b[1], b[2]), [0x3f6b2e, 0x4b7a33, 0x35602a][(rng.next() * 3) | 0], 0.85, 0);
  }
  return gb.build();
}
function hydrantGeo() {
  const gb = new GeoBuilder(), R = 0xb3241c;
  gb.cyl(0.13, 0.15, 0.62, 10, 0, 0.31, 0, R, 0.5, 0.3);
  gb.sphere(0.14, 10, 8, 0, 0.64, 0, R, 0.5, 0.3);
  gb.cyl(0.05, 0.05, 0.1, 6, 0, 0.8, 0, 0x8a8c90, 0.4, 0.8);
  gb.cyl(0.06, 0.06, 0.38, 8, 0, 0.44, 0, 0x9a9da3, 0.4, 0.8, 0, Math.PI / 2);
  gb.cyl(0.19, 0.19, 0.06, 10, 0, 0.03, 0, 0x7a1811, 0.6, 0.3);
  return gb.build();
}
function benchGeo() {
  const gb = new GeoBuilder(), W = 0x7a5a3a, K = 0x1f2124;
  for (let i = 0; i < 4; i++) gb.box(1.7, 0.04, 0.1, 0, 0.46, -0.17 + i * 0.115, W, 0.7, 0);
  for (let i = 0; i < 3; i++) gb.box(1.7, 0.1, 0.035, 0, 0.62 + i * 0.13, -0.25, W, 0.7, 0);
  for (const s of [-0.7, 0.7]) { gb.box(0.05, 0.46, 0.44, s, 0.23, -0.02, K, 0.5, 0.7); gb.box(0.05, 0.5, 0.05, s, 0.7, -0.25, K, 0.5, 0.7); }
  return gb.build();
}
function binGeo() {
  const gb = new GeoBuilder();
  gb.cyl(0.27, 0.23, 0.82, 10, 0, 0.41, 0, 0x2e3a33, 0.6, 0.4);
  gb.cyl(0.3, 0.3, 0.06, 10, 0, 0.85, 0, 0x1a1c1e, 0.5, 0.6);
  return gb.build();
}
function busStopGeo() {
  const gb = new GeoBuilder(), K = 0x26282c;
  gb.box(3.8, 0.08, 1.7, 0, 2.55, 0, K, 0.4, 0.7);
  gb.box(3.7, 2.0, 0.04, 0, 1.4, -0.78, 0x101820, 0.06, 0.85);
  for (const s of [-1.82, 1.82]) gb.box(0.08, 2.55, 0.08, s, 1.27, -0.78, K, 0.4, 0.7);
  gb.box(0.1, 2.5, 1.5, 1.86, 1.25, 0, K, 0.4, 0.7);
  gb.box(0.04, 1.8, 1.2, 1.8, 1.3, 0, 0x7fd8ff, 0.3, 0, -1.6);
  gb.box(2.2, 0.06, 0.4, -0.4, 0.5, -0.5, 0x3a3d42, 0.5, 0.5);
  return gb.build();
}
function umbrellaGeo() {
  const gb = new GeoBuilder();
  gb.cyl(0.03, 0.03, 2.3, 6, 0, 1.15, 0, 0xdedede, 0.4, 0.6);
  gb.add(new THREE.ConeGeometry(1.5, 0.55, 10, 1, true), M(0, 2.4, 0), 0xffffff, 0.8, 0);
  gb.box(0.65, 0.07, 1.9, 0.9, 0.3, 0, 0xf2efe6, 0.8, 0);
  gb.box(0.65, 0.07, 1.9, -0.9, 0.3, 0, 0xf2efe6, 0.8, 0);
  return gb.build();
}

export class Props {
  constructor(game) {
    this.game = game;
    const scene = game.scene, city = game.city, rng = new RNG(90210);
    const mat = makeVPBR({}, 'char');
    const lamps = [], signals = [], trunks = [], trees = [], hydrants = [], benches = [], bins = [], stops = [], umbrellas = [];
    this.signalLamps = [];
    const H = CURB_H;
    const yawToRoad = (axis, side) => (axis === 'z' ? (side > 0 ? Math.PI : 0) : (side > 0 ? Math.PI / 2 : -Math.PI / 2));
    const place = (axis, perp, along) => (axis === 'z' ? [perp, along] : [along, perp]);

    for (let r = 0; r <= NB; r++) {
      const half = city.roadHalf[r], blvd = city.isBoulevard(r);
      for (let k = 0; k < NB; k++) {
        const a0 = city.blockMin[k], a1 = city.blockMax[k];
        for (const axis of ['z', 'x']) for (const side of [-1, 1]) {
          const c = city.roadC[r] + side * (half + 0.85);
          // which block type borders this sidewalk?
          const bi = side > 0 ? r : r - 1;
          const blk = bi >= 0 && bi < NB ? (axis === 'z' ? city.blocks[bi][k] : city.blocks[k][bi]) : null;
          const beachy = (axis === 'x' && r >= NB - 1) || (blk && blk.type === 'D');
          for (let a = a0 + 9; a < a1 - 6; a += 24) {
            const [x, z] = place(axis, c, a);
            lamps.push({ x, y: H, z, ry: yawToRoad(axis, side) });
          }
          for (let a = a0 + 21; a < a1 - 8; a += 24) {
            const [x, z] = place(axis, city.roadC[r] + side * (half + 1.5), a + rng.range(-1.5, 1.5));
            if (blk && blk.type === 'P') continue;
            if (beachy || blvd || rng.chance(0.2)) trunks.push({ x, y: H, z, ry: rng.range(0, TAU), s: rng.range(0.82, 1.2) });
            else if (rng.chance(0.75)) trees.push({ x, y: H, z, ry: rng.range(0, TAU), s: rng.range(0.85, 1.35) });
          }
          if (rng.chance(0.75)) { const [x, z] = place(axis, city.roadC[r] + side * (half + 0.6), rng.range(a0 + 12, a1 - 12)); hydrants.push({ x, y: H, z, ry: rng.range(0, TAU) }); }
          if (rng.chance(0.45)) { const [x, z] = place(axis, city.roadC[r] + side * (half + 3.6), rng.range(a0 + 12, a1 - 12)); benches.push({ x, y: H, z, ry: yawToRoad(axis, side) + Math.PI / 2 }); }
          if (rng.chance(0.6)) { const [x, z] = place(axis, city.roadC[r] + side * (half + 0.9), rng.range(a0 + 12, a1 - 12)); bins.push({ x, y: H, z, ry: 0 }); }
          if (rng.chance(0.1) && r > 0 && r < NB) { const [x, z] = place(axis, city.roadC[r] + side * (half + 2.0), (a0 + a1) / 2 + rng.range(-8, 8)); stops.push({ x, y: H, z, ry: yawToRoad(axis, side) + Math.PI / 2 }); }
        }
      }
    }
    // boulevard medians: palms
    for (let k = 0; k < NB; k++) {
      for (let a = city.blockMin[k] + 10; a < city.blockMax[k] - 8; a += 13) {
        trunks.push({ x: rng.range(-0.3, 0.3), y: 0.3, z: a, ry: rng.range(0, TAU), s: rng.range(0.95, 1.3) });
        trunks.push({ x: a, y: 0.3, z: rng.range(-0.3, 0.3), ry: rng.range(0, TAU), s: rng.range(0.95, 1.3) });
      }
    }
    // beach: palms + umbrellas
    for (let x = -city.outer + 10; x < city.outer - 10; x += 17) {
      trunks.push({ x: x + rng.range(-3, 3), y: H, z: city.outer - rng.range(1.5, 4), ry: rng.range(0, TAU), s: rng.range(0.9, 1.35) });
      if (rng.chance(0.7)) { const z = city.outer + rng.range(10, 34); umbrellas.push({ x: x + rng.range(-6, 6), y: city.groundY(0, z), z, ry: rng.range(-0.3, 0.3), col: rng.pick([0xff5a4d, 0x2ec4b6, 0xffd23b, 0xffffff, 0x4f8dff, 0xff7a3c]) }); }
    }
    // park / plaza blocks
    this.fountains = [];
    for (const col of city.blocks) for (const b of col) {
      const cx = (b.x0 + b.x1) / 2, cz = (b.z0 + b.z1) / 2;
      if (b.type === 'K') {
        for (let i = 0; i < 30; i++) {
          const x = rng.range(b.x0 + 8, b.x1 - 8), z = rng.range(b.z0 + 8, b.z1 - 8);
          if (Math.hypot(x - cx, z - cz) < 11) continue;
          (rng.chance(0.25) ? trunks : trees).push({ x, y: H + 0.03, z, ry: rng.range(0, TAU), s: rng.range(0.9, 1.7) });
        }
        for (let i = 0; i < 6; i++) { const a = (i / 6) * TAU; benches.push({ x: cx + Math.cos(a) * 9.5, y: H + 0.03, z: cz + Math.sin(a) * 9.5, ry: -a + Math.PI / 2 }); }
        this.fountains.push({ x: cx, z: cz, acc: 0 });
      } else if (b.type === 'Z') {
        for (let i = 0; i < 12; i++) { const a = (i / 12) * TAU; trunks.push({ x: cx + Math.cos(a) * 26, y: H, z: cz + Math.sin(a) * 26, ry: rng.range(0, TAU), s: rng.range(1, 1.3) }); }
        for (let i = 0; i < 8; i++) { const a = (i / 8) * TAU + 0.2; benches.push({ x: cx + Math.cos(a) * 15, y: H, z: cz + Math.sin(a) * 15, ry: -a + Math.PI / 2 }); }
        this.buildSculpture(scene, cx, cz, mat);
      }
    }
    for (const f of this.fountains) this.buildFountain(scene, f.x, f.z, mat);

    // traffic signals: one mast per approach of every inner junction
    for (let i = 0; i <= NB; i++) for (let j = 0; j <= NB; j++) {
      const cx = city.roadC[i], cz = city.roadC[j], hx = city.roadHalf[i], hz = city.roadHalf[j];
      const defs = [
        { axis: 'z', yaw: 0, hRoad: hx, hCross: hz }, { axis: 'z', yaw: Math.PI, hRoad: hx, hCross: hz },
        { axis: 'x', yaw: Math.PI / 2, hRoad: hz, hCross: hx }, { axis: 'x', yaw: -Math.PI / 2, hRoad: hz, hCross: hx },
      ];
      for (const d of defs) {
        const lx = -(d.hRoad + 0.9), lz = -(d.hCross + 0.9);
        const s = Math.sin(d.yaw), c = Math.cos(d.yaw);
        const x = cx + lx * c + lz * s, z = cz - lx * s + lz * c;
        if (!city.inIsland(x, z, 2)) continue;
        const arm = d.hRoad > 10 ? 1.55 : 1;
        signals.push({ x, y: H, z, ry: d.yaw, sx: arm });
        // lamp positions (head at local x = 5.5 * arm)
        const hxl = 5.5 * arm, hzl = -0.19;
        const wx = x + hxl * c + hzl * s, wz = z - hxl * s + hzl * c;
        this.signalLamps.push({ x: wx, z: wz, y: H + 5.6, axis: d.axis, i, j, state: -1, yaw: d.yaw });
      }
    }

    this.lamps = new PropSet(scene, lampGeo(), mat, lamps);
    this.signals = new PropSet(scene, signalGeo(), mat, signals);
    this.trunks = new PropSet(scene, palmTrunkGeo(), mat, trunks);
    this.trees = new PropSet(scene, treeGeo(), makeVPBR({}, 'char'), trees);
    this.hydrants = new PropSet(scene, hydrantGeo(), mat, hydrants);
    this.benches = new PropSet(scene, benchGeo(), mat, benches);
    this.bins = new PropSet(scene, binGeo(), mat, bins);
    this.stops = new PropSet(scene, busStopGeo(), mat, stops);
    this.umbrellas = new PropSet(scene, umbrellaGeo(), mat, umbrellas);
    this.umbrellas.mesh.material = makeVPBR({ side: THREE.DoubleSide }, 'char2');
    for (let i = 0; i < umbrellas.length; i++) this.umbrellas.mesh.setColorAt(i, _c.set(umbrellas[i].col));
    if (this.umbrellas.mesh.instanceColor) this.umbrellas.mesh.instanceColor.needsUpdate = true;

    // palm fronds (alpha tested, swaying)
    const frondMat = new THREE.MeshStandardMaterial({ map: frondTexture(), alphaTest: 0.45, side: THREE.DoubleSide, roughness: 0.7, metalness: 0 });
    patchMaterial(frondMat, 'frond', (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nuniform float uTime;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          float mcPh = instanceMatrix[3].x * 0.37 + instanceMatrix[3].z * 0.21;
          float mcW = uv.y * uv.y;
          transformed.x += sin( uTime * 1.3 + mcPh + position.y ) * 0.32 * mcW;
          transformed.y += sin( uTime * 1.9 + mcPh * 1.7 + position.x ) * 0.22 * mcW;`);
    });
    this.fronds = new PropSet(scene, palmFrondGeo(), frondMat, trunks.map((t) => ({ ...t })));
    this.fronds.mesh.customDepthMaterial = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: frondMat.map, alphaTest: 0.45 });

    // lamp light pools on the ground (visible at dusk / night)
    const poolItems = lamps.map((l) => ({ x: l.x + Math.cos(l.ry) * 2.2, y: 0.05, z: l.z - Math.sin(l.ry) * 2.2, ry: 0, s: 13 }));
    this.poolMat = new THREE.MeshBasicMaterial({ map: glowTexture(), color: new THREE.Color(1.0, 0.72, 0.42), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8 });
    this.pools = new PropSet(scene, new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), this.poolMat, poolItems, { shadow: false, receive: false });
    this.pools.mesh.renderOrder = 4;

    // traffic light bulbs
    const bulb = new THREE.SphereGeometry(0.13, 8, 6);
    this.bulbs = new THREE.InstancedMesh(bulb, new THREE.MeshBasicMaterial({ color: 0xffffff, fog: true }), this.signalLamps.length * 3);
    this.bulbs.frustumCulled = false;
    for (let n = 0; n < this.signalLamps.length; n++) {
      const L = this.signalLamps[n];
      for (let k = 0; k < 3; k++) {
        _m.makeTranslation(L.x, L.y + 0.36 - k * 0.36, L.z);
        this.bulbs.setMatrixAt(n * 3 + k, _m);
        this.bulbs.setColorAt(n * 3 + k, _c.setRGB(0.02, 0.02, 0.02));
      }
    }
    scene.add(this.bulbs);
    this.sigT = 0;
    this.sets = [this.lamps, this.signals, this.trunks, this.trees, this.hydrants, this.benches, this.bins, this.stops, this.umbrellas];

    game.events.on('blast', (x, y, z, radius, power, opts) => { if (!(opts && opts.soft)) this.clear(x, z, radius * 0.75, true); });
    game.events.on('buildingDestroyed', (b) => {
      game.destruction.timers.push({ t: 5 + b.height / 25, fn: () => this.clearBuried(b) });
    });
  }

  buildSculpture(scene, x, z, mat) {
    const gb = new GeoBuilder();
    gb.cyl(5.2, 5.8, 1.2, 28, 0, 0.6, 0, 0x2a2c30, 0.4, 0.3);
    gb.cyl(3.4, 3.8, 0.8, 28, 0, 1.6, 0, 0x1a1c1f, 0.3, 0.5);
    const base = new THREE.Mesh(gb.build(), mat);
    base.position.set(x, CURB_H, z); base.castShadow = base.receiveShadow = true;
    scene.add(base);
    const knot = new THREE.Mesh(new THREE.TorusKnotGeometry(3.6, 1.05, 220, 28, 2, 3), new THREE.MeshStandardMaterial({ color: 0xffc46b, metalness: 1, roughness: 0.08, envMapIntensity: 1.3 }));
    knot.position.set(x, CURB_H + 8.4, z); knot.castShadow = true;
    scene.add(knot);
    this.knot = knot;
  }

  buildFountain(scene, x, z, mat) {
    const gb = new GeoBuilder();
    gb.add(new THREE.TorusGeometry(5.2, 0.5, 8, 30), M(0, 0.45, 0, Math.PI / 2), 0xb9b4a8, 0.7, 0);
    gb.cyl(5.2, 5.2, 0.3, 30, 0, 0.3, 0, 0x2b6f86, 0.08, 0.6);
    gb.cyl(0.7, 1.0, 1.7, 14, 0, 1.0, 0, 0xb9b4a8, 0.7, 0);
    gb.cyl(1.9, 0.5, 0.3, 18, 0, 1.95, 0, 0xb9b4a8, 0.7, 0);
    const m = new THREE.Mesh(gb.build(), mat);
    m.position.set(x, CURB_H + 0.03, z); m.castShadow = m.receiveShadow = true;
    scene.add(m);
  }

  /** Knock out props inside an explosion. */
  clear(x, z, r, fxOn) {
    const fx = this.game.fx, r2 = r * r;
    for (const set of this.sets) {
      for (let i = 0; i < set.items.length; i++) {
        const it = set.items[i];
        if (!it.alive) continue;
        const dx = it.x - x, dz = it.z - z;
        if (dx * dx + dz * dz > r2) continue;
        set.hide(i);
        if (set === this.trunks) this.fronds.hide(i);
        if (set === this.lamps) this.pools.hide(i);
        if (fxOn && fx) fx.shards(it.x, it.y + 1.5, it.z, 3, 12, 0.35, 0.2, 0.2, 0.2);
      }
    }
  }
  clearBuried(b) {
    const des = this.game.destruction;
    for (const set of this.sets) {
      for (let i = 0; i < set.items.length; i++) {
        const it = set.items[i];
        if (!it.alive || it.x < b.x0 - 40 || it.x > b.x1 + 40 || it.z < b.z0 - 40 || it.z > b.z1 + 40) continue;
        if (des.pile(it.x, it.z) > 0.9) {
          set.hide(i);
          if (set === this.trunks) this.fronds.hide(i);
          if (set === this.lamps) this.pools.hide(i);
        }
      }
    }
  }

  /** Bullets vs hydrants. */
  raycast(ox, oy, oz, dx, dy, dz, maxT, tMin) {
    let best = maxT, hit = -1;
    const items = this.hydrants.items;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (!it.alive || it.busy) continue;
      const cx = it.x - ox, cy = it.y + 0.4 - oy, cz = it.z - oz;
      const t = cx * dx + cy * dy + cz * dz;
      if (t < tMin || t > best) continue;
      const d2 = cx * cx + cy * cy + cz * cz - t * t;
      if (d2 < 0.2) { best = t; hit = i; }
    }
    if (hit < 0) return null;
    _hit.t = best; _hit.index = hit; _hit.kind = 'hydrant';
    return _hit;
  }
  hit(h) {
    const it = this.hydrants.items[h.index];
    if (!it || it.busy) return;
    it.busy = true;
    this.hydrants.hide(h.index);
    const game = this.game;
    game.fx.geyser(it.x, it.y + 0.3, it.z, 16);
    game.fx.shards(it.x, it.y + 0.5, it.z, 6, 10, 0.2, 0.6, 0.1, 0.08);
    game.audio?.play('splash', { x: it.x, y: it.y, z: it.z });
    game.audio?.play('bullet_metal', { x: it.x, y: it.y, z: it.z });
    game.events.emit('carDestroyed', null);
  }

  update(dt) {
    const game = this.game;
    this.poolMat.opacity = GU.uLamp.value * 0.5;
    this.pools.mesh.visible = this.poolMat.opacity > 0.01;
    if (this.knot) { this.knot.rotation.y += dt * 0.25; this.knot.rotation.x = Math.sin(game.time * 0.3) * 0.2; }
    // fountains
    const p = game.player ? game.player.pos : null;
    for (const f of this.fountains) {
      if (p && Math.hypot(f.x - p.x, f.z - p.z) > 160) continue;
      game.fx.water(f.x, CURB_H + 2.1, f.z, dt * 0.45);
    }
    // traffic light bulbs
    this.sigT -= dt;
    if (this.sigT <= 0 && game.vehicles) {
      this.sigT = 0.25;
      let changed = false;
      for (let n = 0; n < this.signalLamps.length; n++) {
        const L = this.signalLamps[n];
        const st = game.vehicles.lightState(L.axis, L.i, L.j);
        if (st === L.state) continue;
        L.state = st; changed = true;
        this.bulbs.setColorAt(n * 3, st === 0 ? _c.setRGB(9, 0.4, 0.2) : _c.setRGB(0.05, 0.01, 0.01));
        this.bulbs.setColorAt(n * 3 + 1, st === 1 ? _c.setRGB(8, 4.5, 0.3) : _c.setRGB(0.05, 0.035, 0.01));
        this.bulbs.setColorAt(n * 3 + 2, st === 2 ? _c.setRGB(0.3, 8, 1.6) : _c.setRGB(0.01, 0.05, 0.02));
      }
      if (changed) this.bulbs.instanceColor.needsUpdate = true;
    }
  }
}
