// City layout: street grid, ground meshes (asphalt, markings, sidewalks, beach) and building placement.
import * as THREE from 'three';
import { RNG } from '../core/utils.js';
import { patchMaterial } from '../gfx/materials.js';
import { makeAsphalt, makeSidewalk, makePaint, makeNoiseTex, makeCanvas, canvasTex, fbmTile } from '../gfx/textures.js';
import { STYLE } from './buildings.js';

export const NB = 8;
export const BLOCK = 72;
export const SIDEWALK = 5;
export const CURB_H = 0.2;
export const PROM = 9; // promenade ring outside the outer roads
const ROADS = [14, 16, 16, 16, 26, 16, 16, 16, 14];

// block types:  L low-rise, M mid-rise, T tower, X super-tall, D pastel beach hotels, K park, P parking lot, Z plaza
const MAP = [
  'LLMMMMLL',
  'LPMTTMKL',
  'MMTTTTMM',
  'MTTXXTTM',
  'MTTXXTZM',
  'MMTTTTMM',
  'LMMKMMPL',
  'DDDDDDDD',
];

class Quads {
  constructor() { this.p = []; this.n = []; this.u = []; this.c = []; this.i = []; }
  _v(x, y, z, nx, ny, nz, u, v, r, g, b) { this.p.push(x, y, z); this.n.push(nx, ny, nz); this.u.push(u, v); this.c.push(r, g, b); return this.p.length / 3 - 1; }
  /** horizontal quad facing up */
  flat(x0, z0, x1, z1, y, uv = 1, col = [1, 1, 1], y2 = y) {
    const a = this._v(x0, y, z0, 0, 1, 0, x0 * uv, z0 * uv, ...col), b = this._v(x1, y, z0, 0, 1, 0, x1 * uv, z0 * uv, ...col);
    const c = this._v(x1, y2, z1, 0, 1, 0, x1 * uv, z1 * uv, ...col), d = this._v(x0, y2, z1, 0, 1, 0, x0 * uv, z1 * uv, ...col);
    this.i.push(a, d, c, a, c, b);
  }
  /** vertical quad from (xa,za) to (xb,zb), outward normal = right-hand side of that direction rotated... given explicitly */
  wall(xa, za, xb, zb, y0, y1, nx, nz, uv = 1, col = [1, 1, 1]) {
    const len = Math.hypot(xb - xa, zb - za);
    const a = this._v(xa, y0, za, nx, 0, nz, 0, y0 * uv, ...col), b = this._v(xb, y0, zb, nx, 0, nz, len * uv, y0 * uv, ...col);
    const c = this._v(xb, y1, zb, nx, 0, nz, len * uv, y1 * uv, ...col), d = this._v(xa, y1, za, nx, 0, nz, 0, y1 * uv, ...col);
    // choose winding so the face points along (nx,nz)
    const ex = xb - xa, ez = zb - za;
    const crossY = ez * nx - ex * nz; // (edge x up) . n  sign
    if (crossY > 0) this.i.push(a, b, c, a, c, d); else this.i.push(a, c, b, a, d, c);
  }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.u, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setIndex(this.i);
    return g;
  }
}

function makeGrassTex() {
  const S = 512, rng = new RNG(555);
  const n1 = fbmTile(S, 6, 5, rng), n2 = fbmTile(S, 64, 2, rng);
  const c = makeCanvas(S, S), g = c.getContext('2d'), img = g.createImageData(S, S), d = img.data;
  for (let i = 0; i < S * S; i++) {
    const v = n1[i] * 0.7 + n2[i] * 0.5 + (rng.next() - 0.5) * 0.25;
    d[i * 4] = 38 + 46 * v; d[i * 4 + 1] = 78 + 70 * v; d[i * 4 + 2] = 26 + 30 * v; d[i * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return canvasTex(c, { repeat: true });
}
function makeSandTex() {
  const S = 512, rng = new RNG(777);
  const n1 = fbmTile(S, 5, 5, rng), n2 = fbmTile(S, 80, 2, rng);
  const c = makeCanvas(S, S), g = c.getContext('2d'), img = g.createImageData(S, S), d = img.data;
  for (let i = 0; i < S * S; i++) {
    const v = n1[i] * 0.6 + n2[i] * 0.3 + (rng.next() - 0.5) * 0.2;
    d[i * 4] = 190 + 46 * v; d[i * 4 + 1] = 164 + 44 * v; d[i * 4 + 2] = 118 + 40 * v; d[i * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return canvasTex(c, { repeat: true });
}

export class City {
  constructor(game) {
    this.game = game;
    this.rng = new RNG(8675309);
    // ---- grid metrics
    this.roadC = []; this.roadHalf = []; this.blockMin = []; this.blockMax = [];
    const total = ROADS.reduce((a, b) => a + b, 0) + NB * BLOCK;
    this.half = total / 2;
    let x = -this.half;
    for (let i = 0; i <= NB; i++) {
      this.roadC.push(x + ROADS[i] / 2); this.roadHalf.push(ROADS[i] / 2);
      x += ROADS[i];
      if (i < NB) { this.blockMin.push(x); x += BLOCK; this.blockMax.push(x); }
    }
    this.outer = this.half + PROM;
    this.beachEnd = this.outer + 64;
    this.blocks = [];
    for (let i = 0; i < NB; i++) {
      this.blocks.push([]);
      for (let j = 0; j < NB; j++) {
        this.blocks[i].push({ i, j, x0: this.blockMin[i], x1: this.blockMax[i], z0: this.blockMin[j], z1: this.blockMax[j], type: MAP[j][i], buildings: [] });
      }
    }
    this.spawn = { x: 7.2, z: -34, yaw: 0 };
    this.lampSpots = []; this.palmSpots = []; this.treeSpots = []; this.parkSpots = []; this.propSpots = []; this.lotSpots = [];
  }

  /** lane centre offset from the road centre for road index i (first driving lane). */
  laneOffset(i) { return ROADS[i] > 20 ? 4.0 : 2.3; }
  parkOffset(i) { return ROADS[i] > 20 ? 11.8 : ROADS[i] / 2 - 1.25; }
  isBoulevard(i) { return ROADS[i] > 20; }

  blockIndex(v) {
    for (let i = 0; i < NB; i++) if (v >= this.blockMin[i] && v < this.blockMax[i]) return i;
    return -1;
  }
  /** nearest road index for a coordinate */
  roadIndex(v) {
    let best = 0, bd = 1e9;
    for (let i = 0; i <= NB; i++) { const d = Math.abs(v - this.roadC[i]); if (d < bd) { bd = d; best = i; } }
    return best;
  }
  blockAt(x, z) {
    const i = this.blockIndex(x), j = this.blockIndex(z);
    return i >= 0 && j >= 0 ? this.blocks[i][j] : null;
  }
  inIsland(x, z, m = 0) { return Math.abs(x) < this.outer - m && z > -this.outer + m && z < this.outer - m; }

  /** Base terrain height (without rubble). */
  groundY(x, z) {
    const o = this.outer;
    if (Math.abs(x) <= o && z >= -o && z <= o) {
      if (Math.abs(x) > this.half || Math.abs(z) > this.half) return CURB_H;
      return this.blockIndex(x) >= 0 && this.blockIndex(z) >= 0 ? CURB_H : 0;
    }
    if (z > o && z < this.beachEnd && Math.abs(x) <= o) {
      const k = (z - o) / (this.beachEnd - o);
      return CURB_H - 0.05 - k * 2.6;
    }
    return -3.2;
  }

  // ------------------------------------------------------------------ ground meshes
  buildGround() {
    const scene = this.game.scene, aniso = this.game.gfx.renderer.capabilities.getMaxAnisotropy();
    const half = this.half, o = this.outer;
    const noise = makeNoiseTex(256, 31);

    // --- asphalt
    const asph = makeAsphalt(aniso);
    const roadMat = new THREE.MeshStandardMaterial({ map: asph.map, roughnessMap: asph.roughnessMap, normalMap: asph.normalMap, roughness: 1, metalness: 0 });
    roadMat.normalScale.set(0.9, 0.9);
    patchMaterial(roadMat, 'road', (shader) => {
      shader.uniforms.tNoise = { value: noise };
      shader.fragmentShader = shader.fragmentShader
        .replace('void main() {', 'uniform sampler2D tNoise;\nfloat mcPuddle = 0.0;\nvoid main() {')
        .replace('#include <map_fragment>', `#include <map_fragment>
          vec3 mcN1 = texture2D( tNoise, vMapUv * 0.047 ).rgb;
          vec3 mcN2 = texture2D( tNoise, vMapUv * 0.0113 + 0.31 ).rgb;
          diffuseColor.rgb *= 0.78 + 0.26 * mcN1.r + 0.22 * mcN2.g;
          mcPuddle = smoothstep( 0.705, 0.76, mcN2.r * 0.62 + mcN1.b * 0.45 );
          diffuseColor.rgb *= 1.0 - 0.4 * mcPuddle;`)
        .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
          roughnessFactor *= 0.9 + 0.2 * mcN1.g;
          roughnessFactor = mix( roughnessFactor, 0.045, mcPuddle );`)
        .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
          normal = normalize( mix( normal, nonPerturbedNormal, mcPuddle ) );`);
    });
    const rq = new Quads();
    rq.flat(-o, -o, o, o, 0, 1 / 8);
    const road = new THREE.Mesh(rq.build(), roadMat);
    road.receiveShadow = true;
    scene.add(road);

    // --- sidewalks / blocks / medians / promenade
    const sw = makeSidewalk(aniso);
    const swMat = new THREE.MeshStandardMaterial({ map: sw.map, roughnessMap: sw.roughnessMap, normalMap: sw.normalMap, roughness: 1, metalness: 0, vertexColors: true });
    patchMaterial(swMat, 'sidewalk', (shader) => {
      shader.uniforms.tNoise = { value: noise };
      shader.fragmentShader = shader.fragmentShader
        .replace('void main() {', 'uniform sampler2D tNoise;\nvoid main() {')
        .replace('#include <map_fragment>', `#include <map_fragment>
          diffuseColor.rgb *= 0.74 + 0.5 * texture2D( tNoise, vMapUv * 0.06 ).r;`);
    });
    const q = new Quads();
    const UV = 1 / 4;
    const curbCol = [1.12, 1.12, 1.1];
    const slab = (x0, z0, x1, z1, h = CURB_H, col = [1, 1, 1]) => {
      q.flat(x0, z0, x1, z1, h, UV, col);
      q.wall(x0, z0, x1, z0, 0, h, 0, -1, UV, curbCol);
      q.wall(x0, z1, x1, z1, 0, h, 0, 1, UV, curbCol);
      q.wall(x0, z0, x0, z1, 0, h, -1, 0, UV, curbCol);
      q.wall(x1, z0, x1, z1, 0, h, 1, 0, UV, curbCol);
    };
    const grassRects = [], plazaRects = [];
    for (let i = 0; i < NB; i++) for (let j = 0; j < NB; j++) {
      const b = this.blocks[i][j];
      if (b.type === 'P') {
        // parking lot: only a sidewalk ring, asphalt inside
        const s = SIDEWALK;
        slab(b.x0, b.z0, b.x1, b.z0 + s); slab(b.x0, b.z1 - s, b.x1, b.z1);
        slab(b.x0, b.z0 + s, b.x0 + s, b.z0 + 26); slab(b.x0, b.z0 + 34, b.x0 + s, b.z1 - s);
        slab(b.x1 - s, b.z0 + s, b.x1, b.z0 + 38); slab(b.x1 - s, b.z0 + 46, b.x1, b.z1 - s);
      } else {
        slab(b.x0, b.z0, b.x1, b.z1, CURB_H, b.type === 'Z' ? [0.92, 0.9, 0.88] : [1, 1, 1]);
        if (b.type === 'K') grassRects.push([b.x0 + SIDEWALK, b.z0 + SIDEWALK, b.x1 - SIDEWALK, b.z1 - SIDEWALK]);
      }
    }
    // medians on the two boulevards
    const M = 1.7;
    for (let k = 0; k < NB; k++) {
      const a = this.blockMin[k] + 5.5, b2 = this.blockMax[k] - 5.5;
      slab(-M, a, M, b2, 0.24, [0.95, 0.95, 0.93]);
      slab(a, -M, b2, M, 0.24, [0.95, 0.95, 0.93]);
      grassRects.push([-M + 0.35, a + 0.35, M - 0.35, b2 - 0.35, 0.3]);
      grassRects.push([a + 0.35, -M + 0.35, b2 - 0.35, M - 0.35, 0.3]);
    }
    // promenade ring
    slab(-o, -o, o, -half); slab(-o, half, o, o);
    slab(-o, -half, -half, half); slab(half, -half, o, half);
    // sea wall
    q.wall(-o, -o, o, -o, -5, CURB_H, 0, -1, UV, [0.75, 0.75, 0.75]);
    q.wall(-o, -o, -o, o, -5, CURB_H, -1, 0, UV, [0.75, 0.75, 0.75]);
    q.wall(o, -o, o, o, -5, CURB_H, 1, 0, UV, [0.75, 0.75, 0.75]);
    const swMesh = new THREE.Mesh(q.build(), swMat);
    swMesh.receiveShadow = true; swMesh.castShadow = false;
    scene.add(swMesh);

    // --- grass
    const grassMat = new THREE.MeshStandardMaterial({ map: makeGrassTex(), roughness: 0.95, metalness: 0 });
    const gq = new Quads();
    for (const r of grassRects) gq.flat(r[0], r[1], r[2], r[3], r[4] ?? CURB_H + 0.03, 1 / 5);
    const grass = new THREE.Mesh(gq.build(), grassMat);
    grass.receiveShadow = true;
    scene.add(grass);

    // --- beach
    const sandMat = new THREE.MeshStandardMaterial({ map: makeSandTex(), roughness: 0.96, metalness: 0 });
    const bq = new Quads();
    const segs = 8;
    for (let s = 0; s < segs; s++) {
      const za = o + ((this.beachEnd - o) * s) / segs, zb = o + ((this.beachEnd - o) * (s + 1)) / segs;
      bq.flat(-o - 60, za, o + 60, zb, this.groundY(0, za + 0.01), 1 / 6, [1, 1, 1], this.groundY(0, zb - 0.01));
    }
    bq.flat(-o - 60, this.beachEnd, o + 60, this.beachEnd + 80, this.groundY(0, this.beachEnd - 0.01), 1 / 6, [0.8, 0.8, 0.8], -9);
    const sand = new THREE.Mesh(bq.build(), sandMat);
    sand.receiveShadow = true;
    scene.add(sand);

    // --- road markings
    const paint = makePaint(aniso);
    const markMat = new THREE.MeshStandardMaterial({
      map: paint, alphaTest: 0.42, vertexColors: true, roughness: 0.62, metalness: 0,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
    });
    const mq = new Quads();
    const Y = 0.012, MU = 1 / 3;
    const WHITE = [0.86, 0.86, 0.84], YELLOW = [0.92, 0.66, 0.08];
    // generic line helper: along axis 'x' or 'z'
    const line = (axis, c, a0, a1, w, col, dash = 0, gap = 0) => {
      if (!dash) { if (axis === 'z') mq.flat(c - w / 2, a0, c + w / 2, a1, Y, MU, col); else mq.flat(a0, c - w / 2, a1, c + w / 2, Y, MU, col); return; }
      for (let s = a0; s < a1; s += dash + gap) {
        const e = Math.min(a1, s + dash);
        if (axis === 'z') mq.flat(c - w / 2, s, c + w / 2, e, Y, MU, col); else mq.flat(s, c - w / 2, e, c + w / 2, Y, MU, col);
      }
    };
    for (let r = 0; r <= NB; r++) {
      const c = this.roadC[r], hw = this.roadHalf[r], blvd = this.isBoulevard(r), ring = r === 0 || r === NB;
      for (let k = 0; k < NB; k++) {
        const s0 = this.blockMin[k], s1 = this.blockMax[k];
        const a0 = s0 + 5.2, a1 = s1 - 5.2;
        for (const axis of ['z', 'x']) {
          if (blvd) {
            line(axis, c - 1.95, a0, a1, 0.14, YELLOW); line(axis, c + 1.95, a0, a1, 0.14, YELLOW);
            line(axis, c - 5.9, a0, a1, 0.14, WHITE, 3, 5); line(axis, c + 5.9, a0, a1, 0.14, WHITE, 3, 5);
            line(axis, c - 9.9, a0, a1, 0.12, WHITE); line(axis, c + 9.9, a0, a1, 0.12, WHITE);
          } else {
            line(axis, c - 0.14, a0, a1, 0.12, YELLOW); line(axis, c + 0.14, a0, a1, 0.12, YELLOW);
            if (!ring) { line(axis, c - 5.2, a0, a1, 0.1, WHITE); line(axis, c + 5.2, a0, a1, 0.1, WHITE); }
          }
          // crosswalks + stop lines at both ends of the segment
          for (const end of [0, 1]) {
            const e0 = end === 0 ? s0 + 0.9 : s1 - 3.9, e1 = e0 + 3.0;
            for (let t = -hw + 0.5; t < hw - 0.5; t += 1.0) {
              if (axis === 'z') mq.flat(c + t, e0, c + t + 0.5, e1, Y, MU, WHITE); else mq.flat(e0, c + t, e1, c + t + 0.5, Y, MU, WHITE);
            }
            const sl0 = end === 0 ? s0 + 4.5 : s1 - 4.9, sl1 = sl0 + 0.4;
            // approaching half: right-hand traffic
            const lo = blvd ? 2.0 : 0.3, hi = hw - 0.3;
            if (axis === 'z') {
              if (end === 1) mq.flat(c - hi, sl0, c - lo, sl1, Y, MU, WHITE); else mq.flat(c + lo, sl0, c + hi, sl1, Y, MU, WHITE);
            } else {
              if (end === 1) mq.flat(sl0, c + lo, sl1, c + hi, Y, MU, WHITE); else mq.flat(sl0, c - hi, sl1, c - lo, Y, MU, WHITE);
            }
          }
        }
      }
    }
    // parking lot stalls
    for (let i = 0; i < NB; i++) for (let j = 0; j < NB; j++) {
      const b = this.blocks[i][j];
      if (b.type !== 'P') continue;
      for (let row = 0; row < 4; row++) {
        const z = b.z0 + 11 + row * 16.6;
        line('x', z, b.x0 + 9, b.x1 - 9, 0.12, WHITE);
        for (let xx = b.x0 + 9; xx <= b.x1 - 9 + 0.01; xx += 2.7) mq.flat(xx - 0.06, z - 5, xx + 0.06, z + 5, Y, MU, WHITE);
        for (let xx = b.x0 + 9 + 1.35; xx < b.x1 - 9; xx += 2.7) {
          this.lotSpots.push({ x: xx, z: z - 2.6, yaw: 0 }, { x: xx, z: z + 2.6, yaw: Math.PI });
        }
      }
    }
    const marks = new THREE.Mesh(mq.build(), markMat);
    marks.receiveShadow = true;
    scene.add(marks);
    this.groundMeshes = [road, swMesh, grass, sand, marks];
  }

  // ------------------------------------------------------------------ buildings
  buildBuildings(B) {
    const rng = this.rng;
    const split = (a, b, n, minSize) => {
      const out = [a];
      for (let k = 1; k < n; k++) {
        const base = a + ((b - a) * k) / n;
        const j = ((b - a) / n) * 0.1;
        out.push(Math.round((base + rng.range(-j, j)) * 2) / 2);
      }
      out.push(b);
      return out;
    };
    for (let i = 0; i < NB; i++) for (let j = 0; j < NB; j++) {
      const blk = this.blocks[i][j], t = blk.type;
      const x0 = blk.x0 + SIDEWALK, x1 = blk.x1 - SIDEWALK, z0 = blk.z0 + SIDEWALK, z1 = blk.z1 - SIDEWALK;
      if (t === 'K' || t === 'Z') continue;
      if (t === 'P') {
        // small attendant building in a corner
        continue;
      }
      let nxl, nzl;
      if (t === 'X') { [nxl, nzl] = rng.pick([[2, 2], [2, 2], [1, 2], [2, 1]]); }
      else if (t === 'T') { [nxl, nzl] = rng.pick([[2, 2], [2, 3], [3, 2], [2, 2]]); }
      else if (t === 'M') { [nxl, nzl] = rng.pick([[3, 2], [2, 3], [3, 3], [3, 3]]); }
      else if (t === 'D') { [nxl, nzl] = rng.pick([[3, 2], [4, 2], [3, 2]]); }
      else { [nxl, nzl] = rng.pick([[3, 3], [4, 3], [3, 4]]); }
      const xs = split(x0, x1, nxl), zs = split(z0, z1, nzl);
      for (let a = 0; a < nxl; a++) for (let c = 0; c < nzl; c++) {
        const def = { x0: xs[a], x1: xs[a + 1], z0: zs[c], z1: zs[c + 1], blockI: i, blockJ: j };
        const W = def.x1 - def.x0, D = def.z1 - def.z0;
        const inner = nxl >= 3 && nzl >= 3 && a > 0 && a < nxl - 1 && c > 0 && c < nzl - 1;
        if (t === 'X') {
          def.style = rng.pick([STYLE.GLASS, STYLE.GLASS, STYLE.GLASS, STYLE.STONE, STYLE.CONCRETE]);
          const pod = rng.int(2, 3) * 2, body = rng.int(13, 21) * 2;
          def.tiers = [{ floors: pod, inset: [0, 0, 0, 0] }, { floors: body, inset: [1, 1, 1, 1] }];
          if (Math.min(W, D) > 28 && rng.chance(0.6)) def.tiers.push({ floors: rng.int(2, 5) * 2, inset: [1, 1, 1, 1] });
          def.spire = rng.chance(0.5); def.topSign = rng.chance(0.6);
        } else if (t === 'T') {
          def.style = rng.pick([STYLE.GLASS, STYLE.GLASS, STYLE.CONCRETE, STYLE.STONE, STYLE.GLASS, STYLE.BRICK]);
          const fl = rng.int(8, 16) * 2;
          if (Math.min(W, D) > 26 && rng.chance(0.5)) {
            const ins = rng.pick([[1, 1, 1, 1], [1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1], [1, 1, 0, 0], [0, 0, 1, 1]]);
            def.tiers = [{ floors: rng.int(2, 3) * 2, inset: [0, 0, 0, 0] }, { floors: fl, inset: ins }];
          } else def.floors = fl;
          def.spire = rng.chance(0.2); def.topSign = rng.chance(0.4);
        } else if (t === 'M') {
          def.style = rng.pick([STYLE.CONCRETE, STYLE.BRICK, STYLE.GLASS, STYLE.STONE, STYLE.DECO, STYLE.BRICK, STYLE.CONCRETE]);
          def.floors = inner ? rng.int(4, 8) : rng.int(6, 15);
          if (def.floors > 7 && def.floors % 2) def.floors++;
          def.billboard = rng.chance(0.16);
        } else if (t === 'D') {
          def.style = rng.chance(0.85) ? STYLE.DECO : STYLE.CONCRETE;
          def.floors = rng.int(3, 7);
          def.billboard = rng.chance(0.08);
        } else {
          def.style = rng.pick([STYLE.BRICK, STYLE.DECO, STYLE.CONCRETE, STYLE.BRICK, STYLE.DECO]);
          def.floors = rng.int(2, 6);
          def.billboard = rng.chance(0.12);
        }
        const b = B.addBuilding(def);
        blk.buildings.push(b);
      }
    }
  }
}
