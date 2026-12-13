// Destruction engine: rigid-box debris simulation, blasts, structural support checks, pancake / topple collapses,
// domino chain reactions, impact fragmentation and a rubble height-field that everything else walks on.
import { ST, KIND, FRAG_CAP } from './buildings.js';
import { rand, clamp, TAU } from '../core/utils.js';

const G = -17;
const CELL = 2;
const PACK = 0.3;

export class Destruction {
  constructor(game) {
    this.game = game;
    this.B = game.buildings;
    this.S = this.B.S;
    const T = this.B.T;
    this.active = new Int32Array(T);
    this.inActive = new Uint8Array(T);
    this.nActive = 0;
    this.groups = [];
    this.timers = [];
    this.resting = [];
    this.checkQueue = new Set();
    const ext = game.city.beachEnd + 40;
    this.hx0 = -ext;
    this.hn = Math.ceil((ext * 2) / CELL);
    this.hf = new Float32Array(this.hn * this.hn);
    this.stats = { destroyed: 0, value: 0, chunksReleased: 0 };
    this.fragBudget = 0;
    this.sndBudget = 0;
    this.frame = 0;
    this.half = game.city.outer;
  }

  // ------------------------------------------------------------------ height field
  pile(x, z) {
    const n = this.hn, hf = this.hf;
    const fx = (x - this.hx0) / CELL - 0.5, fz = (z - this.hx0) / CELL - 0.5;
    const ix = Math.floor(fx), iz = Math.floor(fz);
    if (ix < 0 || iz < 0 || ix >= n - 1 || iz >= n - 1) return 0;
    const tx = fx - ix, tz = fz - iz, i = ix + iz * n;
    return (hf[i] * (1 - tx) + hf[i + 1] * tx) * (1 - tz) + (hf[i + n] * (1 - tx) + hf[i + n + 1] * tx) * tz;
  }
  cellIndex(x, z) {
    const ix = Math.floor((x - this.hx0) / CELL), iz = Math.floor((z - this.hx0) / CELL);
    if (ix < 0 || iz < 0 || ix >= this.hn || iz >= this.hn) return -1;
    return ix + iz * this.hn;
  }
  /** Walkable ground height for actors (terrain + rubble). */
  groundAt(x, z) {
    return this.game.city.groundY(x, z) + this.pile(x, z);
  }
  base(x, z) {
    const h = this.half;
    if (x > -h && x < h && z > -h && z < h) return 0;
    return this.game.city.groundY(x, z);
  }
  deposit(c, x, z) {
    const S = this.S, p = c * 3, n = this.hn;
    const hx = S.hsz[p], hy = S.hsz[p + 1], hz = S.hsz[p + 2];
    const ci = this.cellIndex(x, z);
    if (ci < 0) return;
    const vol = 8 * hx * hy * hz * (S.kind[c] === KIND.FRAG ? 0.42 : PACK);
    const a = Math.max(hx * hy, hy * hz, hx * hz) * 4;
    const r = a > 30 ? 2 : a > 8 ? 1 : 0;
    const cx = ci % n, cz = (ci / n) | 0;
    const dh = vol / ((2 * r + 1) * (2 * r + 1) * CELL * CELL);
    for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
      const xx = cx + dx, zz = cz + dz;
      if (xx < 0 || zz < 0 || xx >= n || zz >= n) continue;
      this.hf[xx + zz * n] += dh;
    }
    S.depCell[c] = ci; S.depH[c] = dh; S.flags[c] = (S.flags[c] & ~3) | r;
  }
  undeposit(c) {
    const S = this.S, ci = S.depCell[c];
    if (ci < 0) return;
    const n = this.hn, r = S.flags[c] & 3, dh = S.depH[c];
    const cx = ci % n, cz = (ci / n) | 0;
    for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
      const xx = cx + dx, zz = cz + dz;
      if (xx < 0 || zz < 0 || xx >= n || zz >= n) continue;
      const i = xx + zz * n;
      this.hf[i] = Math.max(0, this.hf[i] - dh);
    }
    S.depCell[c] = -1;
  }

  pushActive(c) {
    if (this.inActive[c]) return;
    this.inActive[c] = 1;
    this.active[this.nActive++] = c;
  }

  /** Remove a static chunk from its building's solid grid. */
  detach(c) {
    const S = this.S, b = this.B.list[S.bld[c]];
    if (!b) return null;
    const vi = S.vol[c];
    if (vi >= 0) {
      const V = b.vols[vi], cell = S.cell[c];
      if (cell >= 0) V.grid[cell] = -1;
      else if (cell === -2 && V.coreRange) {
        const iy = S.level[c] - V.levelBase, cr = V.coreRange;
        for (let iz = cr[2]; iz <= cr[3]; iz++) for (let ix = cr[0]; ix <= cr[1]; ix++) V.grid[ix + V.nx * (iz + V.nz * iy)] = -1;
      }
    }
    b.staticCount--;
    return b;
  }

  /** Turn a static chunk into flying debris. */
  release(c, vx, vy, vz, delay = 0, spin = 1.5) {
    const S = this.S;
    if (S.state[c] !== ST.STATIC) return false;
    this.detach(c);
    const p = c * 3;
    S.state[c] = delay > 0 ? ST.PENDING : ST.DYNAMIC;
    S.timer[c] = delay; S.rest[c] = 0; S.contact[c] = 0;
    S.vel[p] = vx; S.vel[p + 1] = vy; S.vel[p + 2] = vz;
    S.ang[p] = rand(-spin, spin); S.ang[p + 1] = rand(-spin, spin) * 0.6; S.ang[p + 2] = rand(-spin, spin);
    if (delay <= 0) this.B.setPower(c, false);
    this.pushActive(c);
    this.stats.chunksReleased++;
    return true;
  }

  wake(c, vx, vy, vz) {
    const S = this.S;
    if (S.state[c] !== ST.SETTLED) return;
    this.undeposit(c);
    S.state[c] = ST.DYNAMIC; S.rest[c] = 0; S.contact[c] = 0;
    const p = c * 3;
    S.vel[p] = vx; S.vel[p + 1] = vy; S.vel[p + 2] = vz;
    S.ang[p] = rand(-3, 3); S.ang[p + 1] = rand(-2, 2); S.ang[p + 2] = rand(-3, 3);
    this.pushActive(c);
  }

  // ------------------------------------------------------------------ damage API
  /**
   * Spherical blast. Releases static chunks, throws loose rubble, then runs structural checks.
   * opts: { dx, dz (extra directional push), collapse (force full collapse of touched buildings), mode, scorch, noCheck }
   */
  blast(x, y, z, radius, power, opts = {}) {
    const B = this.B, S = this.S;
    let total = 0;
    const affected = [];
    B.forNear(x, z, radius + 8, (b) => {
      let rel = 0;
      for (let c = b.c0; c < b.c1; c++) {
        const st = S.state[c];
        if (st !== ST.STATIC && st !== ST.SETTLED) continue;
        const p = c * 3;
        const dx = S.pos[p] - x, dy = S.pos[p + 1] - y, dz = S.pos[p + 2] - z;
        const hm = Math.max(S.hsz[p], S.hsz[p + 2]);
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (d - hm * 0.6 > radius) continue;
        const k = clamp(1 - d / (radius + hm), 0.15, 1);
        const inv = 1 / Math.max(d, 0.6);
        const sp = power * k * rand(0.6, 1.3);
        const vx = dx * inv * sp + (opts.dx || 0) * power * 0.45, vy = dy * inv * sp * 0.7 + power * 0.28 * rand(0.2, 1), vz = dz * inv * sp + (opts.dz || 0) * power * 0.45;
        if (st === ST.STATIC) {
          this.release(c, vx, vy, vz, d / 240, 2.5);
          if (opts.scorch !== false) B.scorch(c, 0.5 + 0.4 * (d / radius));
          rel++;
        } else this.wake(c, vx, vy + 2, vz);
      }
      if (rel) { total += rel; b.damaged = true; b.hitX = x; b.hitZ = z; affected.push(b); }
    });
    // loose debris
    const act = this.active, r2 = radius * radius;
    for (let k = 0; k < this.nActive; k++) {
      const c = act[k];
      if (S.state[c] !== ST.DYNAMIC) continue;
      const p = c * 3;
      const dx = S.pos[p] - x, dy = S.pos[p + 1] - y, dz = S.pos[p + 2] - z, d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > r2) continue;
      const d = Math.sqrt(d2), inv = 1 / Math.max(d, 0.6), sp = power * (1 - d / radius) * 0.8;
      S.vel[p] += dx * inv * sp; S.vel[p + 1] += dy * inv * sp * 0.6 + sp * 0.35; S.vel[p + 2] += dz * inv * sp;
    }
    for (let c = B.N; c < B.T; c++) {
      if (S.state[c] !== ST.SETTLED) continue;
      const p = c * 3;
      const dx = S.pos[p] - x, dy = S.pos[p + 1] - y, dz = S.pos[p + 2] - z, d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > r2) continue;
      const d = Math.sqrt(d2), inv = 1 / Math.max(d, 0.6), sp = power * (1 - d / radius);
      this.wake(c, dx * inv * sp, dy * inv * sp * 0.6 + sp * 0.4 + 2, dz * inv * sp);
    }
    for (const b of affected) {
      if (b.collapsing) continue;
      const lost = 1 - b.staticCount / b.total;
      if (opts.collapse || lost > 0.5) {
        let dx = b.cx - x, dz = b.cz - z;
        const l = Math.hypot(dx, dz) || 1;
        this.collapse(b, opts.mode || 'auto', { dx: dx / l, dz: dz / l });
      } else if (!opts.noCheck) this.checkQueue.add(b);
    }
    return total;
  }

  /** Capsule-shaped damage along a segment (something punching through a building). */
  punch(x0, y0, z0, x1, y1, z1, radius, power) {
    const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0, len = Math.hypot(dx, dy, dz);
    const n = Math.max(1, Math.ceil(len / (radius * 0.8)));
    const hl = Math.hypot(dx, dz) || 1;
    let total = 0;
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      total += this.blast(x0 + dx * t, y0 + dy * t, z0 + dz * t, radius, power, { dx: dx / hl, dz: dz / hl, scorch: false });
    }
    return total;
  }

  /** A bullet chipping at a chunk; knocks it out after a few hits. Returns true if the chunk broke off. */
  bulletHit(c, dx, dy, dz, dmg = 1) {
    const S = this.S;
    if (S.state[c] !== ST.STATIC) return false;
    const hp = S.hp[c] + dmg;
    const need = S.kind[c] === KIND.WALL ? 6 : 3;
    if (hp < need) { S.hp[c] = hp; return false; }
    const b = this.B.list[S.bld[c]];
    this.release(c, dx * 5 + rand(-1, 1), 1.5, dz * 5 + rand(-1, 1), 0, 3);
    if (b && !b.collapsing) this.checkQueue.add(b);
    return true;
  }

  markDestroyed(b) {
    if (b.destroyed) return;
    b.destroyed = true;
    this.stats.destroyed++;
    this.stats.value += b.value;
    this.game.events.emit('buildingDestroyed', b);
  }

  /** Full collapse. mode: 'pancake' | 'topple' | 'auto'. o: { dx, dz, fromLevel } */
  collapse(b, mode = 'auto', o = {}) {
    const S = this.S, game = this.game;
    if (b.collapsing) return;
    if (b.staticCount <= 0) { this.markDestroyed(b); return; }
    b.collapsing = true;
    this.markDestroyed(b);
    let dx = o.dx || 0, dz = o.dz || 0;
    if (mode === 'auto') mode = b.height > 36 && Math.random() < 0.6 ? 'topple' : 'pancake';
    if (!(dx || dz)) { const a = rand(TAU); dx = Math.cos(a); dz = Math.sin(a); }
    const fromLevel = o.fromLevel || 0;
    if (mode === 'topple') this.startTopple(b, fromLevel, dx, dz);
    for (let c = b.c0; c < b.c1; c++) {
      if (S.state[c] !== ST.STATIC) continue;
      const p = c * 3;
      let ox = S.pos[p] - b.cx, oz = S.pos[p + 2] - b.cz;
      const l = Math.hypot(ox, oz) || 1;
      ox /= l; oz /= l;
      const lvl = Math.min(S.level[c], b.levels);
      const sp = rand(1.2, 4.5) + (lvl - fromLevel < 2 ? 4 : 0);
      this.release(c, ox * sp + dx * 1.5, rand(-2, 0.5), oz * sp + dz * 1.5, Math.max(0, lvl - fromLevel) * 0.035 + rand(0, 0.22), 1.6);
    }
    const dur = 2.6 + b.height / 22;
    if (game.fx) {
      game.fx.collapseDust(b, dur + 2.5);
      game.fx.shakeAt(b.cx, 0, b.cz, 0.5 + Math.min(0.5, b.height / 200), 160 + b.height);
    }
    if (game.audio) {
      game.audio.play('collapse', { x: b.cx, y: 10, z: b.cz, volume: clamp(0.55 + b.height / 150, 0.5, 1.4) });
      if (b.style === 0) game.audio.play('glass', { x: b.cx, y: 10, z: b.cz, delay: 0.3 });
    }
    this.timers.push({ t: dur, fn: () => this.aftermath(b) });
  }

  aftermath(b) {
    const fx = this.game.fx;
    if (!fx) return;
    const W = b.x1 - b.x0, D = b.z1 - b.z0;
    fx.decal(b.cx + rand(-4, 4), b.cz + rand(-4, 4), Math.max(W, D) * 2.4, false);
    if (Math.random() < 0.45 && fx.emitters.length < 26) {
      const x = b.cx + rand(-0.3, 0.3) * W, z = b.cz + rand(-0.3, 0.3) * D;
      fx.fire(x, this.groundAt(x, z) + 0.5, z, rand(25, 55), rand(2, 3.5));
    }
  }

  startTopple(b, fromLevel, dx, dz) {
    const S = this.S, list = [];
    let ymin = 1e9;
    for (let c = b.c0; c < b.c1; c++) {
      if (S.state[c] !== ST.STATIC || S.level[c] < fromLevel) continue;
      this.detach(c);
      S.state[c] = ST.GROUP;
      list.push(c);
      const y = S.orig[c * 3 + 1] - S.hsz[c * 3 + 1];
      if (y < ymin) ymin = y;
    }
    if (!list.length) return;
    const ex = (b.x1 - b.x0) / 2, ez = (b.z1 - b.z0) / 2;
    const reach = Math.abs(dx) * ex + Math.abs(dz) * ez;
    this.groups.push({
      b, chunks: Int32Array.from(list), n: list.length,
      px: b.cx + dx * reach * 0.85, py: ymin, pz: b.cz + dz * reach * 0.85,
      ax: dz, az: -dx, dx, dz, theta: 0, omega: rand(0.07, 0.13), L: Math.max(20, b.height - ymin),
      release: rand(0.6, 0.95), t: 0,
    });
  }

  groupRelease(g, c, wx, wz, w) {
    const S = this.S, p = c * 3;
    if (S.state[c] !== ST.GROUP) return;
    const rx = S.pos[p] - g.px, ry = S.pos[p + 1] - g.py, rz = S.pos[p + 2] - g.pz;
    S.state[c] = ST.DYNAMIC; S.rest[c] = 0; S.contact[c] = 0;
    S.vel[p] = -wz * ry + rand(-1.2, 1.2); S.vel[p + 1] = wz * rx - wx * rz + rand(-1.2, 1.2); S.vel[p + 2] = wx * ry + rand(-1.2, 1.2);
    S.ang[p] = wx + rand(-0.6, 0.6); S.ang[p + 1] = rand(-0.4, 0.4); S.ang[p + 2] = wz + rand(-0.6, 0.6);
    this.B.setPower(c, false);
    this.pushActive(c);
    this.stats.chunksReleased++;
  }

  updateGroup(g, h) {
    const S = this.S, B = this.B;
    g.t += h;
    g.omega += ((2.6 * 16) / g.L) * Math.sin(g.theta + 0.05) * h;
    g.theta += g.omega * h;
    const half = g.theta * 0.5, s = Math.sin(half), qw = Math.cos(half);
    const qx = g.ax * s, qz = g.az * s; // qy = 0
    // rotation matrix for (qx, 0, qz, qw)
    const x2 = qx + qx, z2 = qz + qz;
    const xx = qx * x2, xz = qx * z2, zz = qz * z2, wx_ = qw * x2, wz_ = qw * z2;
    const m00 = 1 - zz, m01 = -wz_, m02 = xz;
    const m10 = wz_, m11 = 1 - (xx + zz), m12 = -wx_;
    const m20 = xz, m21 = wx_, m22 = 1 - xx;
    const wx = g.ax * g.omega, wz = g.az * g.omega;
    let hitB = null, hx = 0, hy = 0, hz = 0, alive = 0;
    const fr = this.frame;
    for (let i = 0; i < g.n; i++) {
      const c = g.chunks[i];
      if (S.state[c] !== ST.GROUP) continue;
      alive++;
      const p = c * 3, q = c * 4;
      const rx = S.orig[p] - g.px, ry = S.orig[p + 1] - g.py, rz = S.orig[p + 2] - g.pz;
      const x = g.px + m00 * rx + m01 * ry + m02 * rz, y = g.py + m10 * rx + m11 * ry + m12 * rz, z = g.pz + m20 * rx + m21 * ry + m22 * rz;
      S.pos[p] = x; S.pos[p + 1] = y; S.pos[p + 2] = z;
      S.quat[q] = qx; S.quat[q + 1] = 0; S.quat[q + 2] = qz; S.quat[q + 3] = qw;
      B.writeMatrix(c);
      if (y - S.hsz[p + 1] * 0.7 < this.base(x, z) + this.pile(x, z)) { this.groupRelease(g, c, wx, wz); continue; }
      if (g.theta > 0.16 && Math.random() < h * 0.2) { this.groupRelease(g, c, wx, wz); continue; }
      if ((i + fr) % 5 === 0 && y > 5 && !hitB) {
        const sc = B.pointSolid(x, y, z);
        if (sc >= 0 && S.bld[sc] !== g.b.id) { hitB = B.list[S.bld[sc]]; hx = x; hy = y; hz = z; }
      }
    }
    if (hitB) {
      this.blast(hx, hy, hz, 13, 13, { dx: g.dx, dz: g.dz, scorch: false, noCheck: true });
      if (!hitB.collapsing && Math.random() < 0.85) {
        const dx = g.dx, dz = g.dz, tb = hitB;
        this.timers.push({ t: 0.3, fn: () => this.collapse(tb, tb.height > 36 ? 'topple' : 'pancake', { dx, dz }) });
      }
      if (this.game.fx) { this.game.fx.dustBurst(hx, hy, hz, 9, 10, 14, 6); this.game.fx.shakeAt(hx, hy, hz, 0.6, 220); }
      if (this.game.audio) this.game.audio.play('impact_heavy', { x: hx, y: hy, z: hz, volume: 1.4 });
      this.game.events.emit('domino', g.b, hitB);
    }
    if (g.theta >= g.release || hitB || alive === 0) {
      for (let i = 0; i < g.n; i++) this.groupRelease(g, g.chunks[i], wx, wz);
      return false;
    }
    return true;
  }

  /** Structural support check after partial damage: unsupported chunks fall; a gutted floor brings the building down. */
  checkStructure(b) {
    if (b.collapsing || b.staticCount <= 0) return;
    const S = this.S;
    const toRelease = [];
    let failLevel = -1, failV = null, tierOK = true;
    for (let vi = 0; vi < b.vols.length && failLevel < 0; vi++) {
      const V = b.vols[vi], nx = V.nx, nz = V.nz;
      if (!tierOK) { failLevel = V.levelBase; failV = V; break; }
      let prev = null, lastRing = 0;
      for (let iy = 0; iy < V.ny; iy++) {
        const cur = new Uint8Array(nx * nz);
        const off = nx * nz * iy;
        let supported = 0;
        for (let iz = 0; iz < nz; iz++) for (let ix = 0; ix < nx; ix++) {
          if (!(ix === 0 || ix === nx - 1 || iz === 0 || iz === nz - 1)) continue;
          const i = ix + nx * iz;
          if (V.grid[off + i] < 0) continue;
          if (iy === 0 || prev[i]) { cur[i] = 1; supported++; }
        }
        // short cantilevers along the perimeter (2 cells)
        for (let pass = 1; pass <= 2; pass++) {
          for (let iz = 0; iz < nz; iz++) for (let ix = 0; ix < nx; ix++) {
            if (!(ix === 0 || ix === nx - 1 || iz === 0 || iz === nz - 1)) continue;
            const i = ix + nx * iz;
            if (cur[i] || V.grid[off + i] < 0) continue;
            if ((ix > 0 && cur[i - 1] === pass) || (ix < nx - 1 && cur[i + 1] === pass) || (iz > 0 && cur[i - nx] === pass) || (iz < nz - 1 && cur[i + nx] === pass)) {
              cur[i] = pass + 1; supported++;
            }
          }
        }
        if (supported < V.ring * 0.5) { failLevel = V.levelBase + iy; failV = V; break; }
        for (let iz = 0; iz < nz; iz++) for (let ix = 0; ix < nx; ix++) {
          if (!(ix === 0 || ix === nx - 1 || iz === 0 || iz === nz - 1)) continue;
          const i = ix + nx * iz, c = V.grid[off + i];
          if (c >= 0 && !cur[i]) toRelease.push(c);
          if (cur[i]) cur[i] = 1;
        }
        // floor plates need a mostly intact ring
        if (supported < V.ring * 0.7) for (const c of V.slabs[iy]) if (S.state[c] === ST.STATIC) toRelease.push(c);
        // core: needs the core below
        const core = V.cores[iy];
        if (core >= 0 && S.state[core] === ST.STATIC && iy > 0 && S.state[V.cores[iy - 1]] !== ST.STATIC) toRelease.push(core);
        if (iy === V.ny - 1 && V.roof && supported < V.ring * 0.7) for (const c of V.roof) if (S.state[c] === ST.STATIC) toRelease.push(c);
        prev = cur; lastRing = supported;
      }
      tierOK = lastRing >= V.ring * 0.5;
    }
    if (failLevel >= 0) {
      // lean towards the side where the hole is
      let dx = b.cx - (b.hitX ?? b.cx), dz = b.cz - (b.hitZ ?? b.cz);
      const l = Math.hypot(dx, dz);
      if (l > 0.5) { dx = -dx / l; dz = -dz / l; } else { dx = 0; dz = 0; }
      const remaining = b.height - (failV ? failV.y0 + (failLevel - failV.levelBase) * failV.ch : 0);
      const mode = remaining > 34 && Math.random() < 0.7 ? 'topple' : 'pancake';
      this.collapse(b, mode, { dx, dz, fromLevel: Math.max(0, failLevel - 1) });
      return;
    }
    for (const c of toRelease) {
      const lvl = Math.min(S.level[c], b.levels);
      this.release(c, rand(-1.5, 1.5), rand(-1, 0), rand(-1.5, 1.5), 0.05 + rand(0, 0.25) + lvl * 0.01, 1.5);
    }
    // signs / rooftop gear lose their anchor
    for (const c of b.attached) {
      if (S.state[c] === ST.STATIC && S.state[S.attach[c]] !== ST.STATIC) this.release(c, rand(-2, 2), 1, rand(-2, 2), rand(0, 0.2), 3);
    }
    if (toRelease.length) this.checkQueue.add(b); // releasing may un-support more
    if (!b.destroyed && b.staticCount < b.total * 0.45) this.markDestroyed(b);
  }

  /** Break a big block into smaller pieces that keep the facade pattern. */
  fragment(c) {
    const S = this.S, B = this.B, p = c * 3, q = c * 4;
    const hx = S.hsz[p], hy = S.hsz[p + 1], hz = S.hsz[p + 2];
    const mn = Math.min(hx, hy, hz) * 2;
    // split counts per axis
    let sx = hx * 2 > 3.2 ? 2 : 1, sy = hy * 2 > 3.2 ? 2 : 1, sz = hz * 2 > 3.2 ? 2 : 1;
    if (sx * sy * sz === 1) return false;
    if (mn < 0.9 && sx * sy * sz > 4) { if (hy <= hx && hy <= hz) sy = 1; else if (hx <= hz) sx = 1; else sz = 1; }
    const src = B.meshes[S.mesh[c]], sa = src.geometry.attributes, ss = S.slot[c];
    const fm = B.fragMesh, fa = fm.geometry.attributes;
    const style = [sa.aStyle.array[ss * 4], sa.aStyle.array[ss * 4 + 1], sa.aStyle.array[ss * 4 + 2], sa.aStyle.array[ss * 4 + 3]];
    const mask = Math.round(style[2]);
    const ox = sa.aOrigin.array[ss * 3], oy = sa.aOrigin.array[ss * 3 + 1], oz = sa.aOrigin.array[ss * 3 + 2];
    // rotation matrix of the parent
    const x = S.quat[q], y = S.quat[q + 1], z = S.quat[q + 2], w = S.quat[q + 3];
    const x2 = x + x, y2 = y + y, z2 = z + z;
    const xx = x * x2, xy = x * y2, xz = x * z2, yy = y * y2, yz = y * z2, zz = z * z2, wx = w * x2, wy = w * y2, wz = w * z2;
    const m00 = 1 - (yy + zz), m01 = xy - wz, m02 = xz + wy, m10 = xy + wz, m11 = 1 - (xx + zz), m12 = yz - wx, m20 = xz - wy, m21 = yz + wx, m22 = 1 - (xx + yy);
    const fhx = hx / sx, fhy = hy / sy, fhz = hz / sz;
    const total = sx * sy * sz;
    for (let i = 0; i < sx; i++) for (let j = 0; j < sy; j++) for (let k = 0; k < sz; k++) {
      if (total >= 8 && Math.random() < 0.22) continue; // pulverised
      let f = B.N + B.fragNext;
      B.fragNext = (B.fragNext + 1) % FRAG_CAP;
      if (f === c) { f = B.N + B.fragNext; B.fragNext = (B.fragNext + 1) % FRAG_CAP; }
      if (S.state[f] === ST.SETTLED) this.undeposit(f);
      const lx = (i + 0.5) * 2 * fhx - hx, ly = (j + 0.5) * 2 * fhy - hy, lz = (k + 0.5) * 2 * fhz - hz;
      const fp = f * 3, fq = f * 4, fs = S.slot[f];
      S.pos[fp] = S.pos[p] + m00 * lx + m01 * ly + m02 * lz;
      S.pos[fp + 1] = S.pos[p + 1] + m10 * lx + m11 * ly + m12 * lz;
      S.pos[fp + 2] = S.pos[p + 2] + m20 * lx + m21 * ly + m22 * lz;
      S.quat[fq] = x; S.quat[fq + 1] = y; S.quat[fq + 2] = z; S.quat[fq + 3] = w;
      S.hsz[fp] = fhx; S.hsz[fp + 1] = fhy; S.hsz[fp + 2] = fhz;
      S.vel[fp] = S.vel[p] + rand(-3, 3); S.vel[fp + 1] = Math.abs(S.vel[p + 1]) * 0.25 + rand(0.5, 4); S.vel[fp + 2] = S.vel[p + 2] + rand(-3, 3);
      S.ang[fp] = S.ang[p] + rand(-3, 3); S.ang[fp + 1] = rand(-2, 2); S.ang[fp + 2] = S.ang[p + 2] + rand(-3, 3);
      S.state[f] = ST.DYNAMIC; S.kind[f] = KIND.FRAG; S.bld[f] = S.bld[c]; S.rest[f] = 0; S.contact[f] = 1; S.depCell[f] = -1; S.flags[f] = 0;
      let m = 0;
      if ((mask & 1) && i === 0) m |= 1;
      if ((mask & 2) && i === sx - 1) m |= 2;
      if ((mask & 4) && k === 0) m |= 4;
      if ((mask & 8) && k === sz - 1) m |= 8;
      if ((mask & 16) && j === sy - 1) m |= 16;
      m |= mask & 96;
      fa.aOrigin.array.set([ox + lx, oy + ly, oz + lz], fs * 3);
      fa.aSize.array.set([fhx * 2, fhy * 2, fhz * 2], fs * 3);
      fa.aStyle.array.set([style[0], -Math.abs(style[1]), m, style[3]], fs * 4);
      fa.aTint.array.set([sa.aTint.array[ss * 3], sa.aTint.array[ss * 3 + 1], sa.aTint.array[ss * 3 + 2]], fs * 3);
      fa.aBase.array.set([sa.aBase.array[ss * 3], sa.aBase.array[ss * 3 + 1], sa.aBase.array[ss * 3 + 2]], fs * 3);
      fa.aBay.array.set([sa.aBay.array[ss * 3], sa.aBay.array[ss * 3 + 1], sa.aBay.array[ss * 3 + 2]], fs * 3);
      this.pushActive(f);
    }
    fm.userData.allDirty = true;
    // parent disappears
    S.state[c] = ST.DEAD;
    B.hideChunk(c);
    return true;
  }

  // ------------------------------------------------------------------ simulation
  update(dt) {
    if (dt <= 0) return;
    this.frame++;
    const h = Math.min(dt, 1 / 30);
    const S = this.S, B = this.B, game = this.game, fx = game.fx, audio = game.audio;
    this.fragBudget = 14; this.sndBudget = 3;

    for (let i = this.timers.length - 1; i >= 0; i--) {
      const t = this.timers[i];
      t.t -= dt;
      if (t.t <= 0) { this.timers.splice(i, 1); t.fn(); }
    }
    if (this.checkQueue.size) {
      const list = [...this.checkQueue];
      this.checkQueue.clear();
      for (const b of list) this.checkStructure(b);
    }
    for (let i = this.groups.length - 1; i >= 0; i--) {
      if (!this.updateGroup(this.groups[i], h)) this.groups.splice(i, 1);
    }

    const act = this.active, pos = S.pos, vel = S.vel, ang = S.ang, quat = S.quat, hsz = S.hsz, state = S.state;
    const overload = this.nActive > 5500; // safety valve: in total mayhem rubble comes to rest sooner
    const cam = game.camera.position;
    for (let k = 0; k < this.nActive; k++) {
      const c = act[k];
      let st = state[c];
      if (st === ST.PENDING) {
        S.timer[c] -= h;
        if (S.timer[c] > 0) continue;
        state[c] = st = ST.DYNAMIC;
        B.setPower(c, false);
      } else if (st !== ST.DYNAMIC) {
        this.inActive[c] = 0; act[k] = act[--this.nActive]; k--; continue;
      }
      const p = c * 3, q = c * 4;
      let vx = vel[p], vy = vel[p + 1] + G * h, vz = vel[p + 2];
      const ox = pos[p], oz = pos[p + 2];
      let px = ox + vx * h, py = pos[p + 1] + vy * h, pz = oz + vz * h;
      let wx = ang[p], wy = ang[p + 1], wz = ang[p + 2];
      let qx = quat[q], qy = quat[q + 1], qz = quat[q + 2], qw = quat[q + 3];
      const hh = 0.5 * h;
      let nx_ = qx + hh * (wx * qw + wy * qz - wz * qy), ny_ = qy + hh * (wy * qw + wz * qx - wx * qz), nz_ = qz + hh * (wz * qw + wx * qy - wy * qx), nw_ = qw + hh * (-wx * qx - wy * qy - wz * qz);
      const il = 1 / Math.sqrt(nx_ * nx_ + ny_ * ny_ + nz_ * nz_ + nw_ * nw_);
      qx = nx_ * il; qy = ny_ * il; qz = nz_ * il; qw = nw_ * il;
      const r10 = 2 * (qx * qy + qw * qz), r11 = 1 - 2 * (qx * qx + qz * qz), r12 = 2 * (qy * qz - qw * qx);
      const ex = hsz[p], ey = hsz[p + 1], ez = hsz[p + 2];
      const sup = Math.abs(r10) * ex + Math.abs(r11) * ey + Math.abs(r12) * ez;

      // ground = terrain + rubble pile (minus this chunk's own contribution)
      let gy = this.base(px, pz) + this.pile(px, pz);
      const dc = S.depCell[c];
      if (dc >= 0) {
        const ci = this.cellIndex(px, pz), nn = this.hn, r = S.flags[c] & 3;
        if (ci >= 0 && Math.abs((ci % nn) - (dc % nn)) <= r && Math.abs(((ci / nn) | 0) - ((dc / nn) | 0)) <= r) gy = Math.max(this.base(px, pz), gy - S.depH[c]);
      }
      let onStatic = false;
      if (vy < 0 && py - sup > gy + 0.4) {
        const top = B.solidTop(px, py - sup, pz);
        if (top > gy) { gy = top; onStatic = true; }
      }
      // sideways into a standing wall
      if (vx * vx + vz * vz > 0.6 && B.pointSolid(px, py, pz) >= 0 && B.pointSolid(ox, py, oz) < 0) {
        px = ox; pz = oz; vx *= -0.28; vz *= -0.28;
        wx *= 0.6; wz *= 0.6;
      }

      const bottom = py - sup;
      if (bottom < gy) {
        py += gy - bottom;
        const impact = -vy;
        const first = S.contact[c] === 0;
        if (S.contact[c] < 250) S.contact[c]++;
        if (vy < 0) vy = impact > 2.2 ? impact * 0.2 : 0;
        // slope of the pile -> slide downhill
        let gxs = 0, gzs = 0;
        if (!onStatic) {
          gxs = (this.pile(px + CELL, pz) - this.pile(px - CELL, pz)) / (2 * CELL);
          gzs = (this.pile(px, pz + CELL) - this.pile(px, pz - CELL)) / (2 * CELL);
        }
        const slope = Math.hypot(gxs, gzs);
        const fr = impact > 2.2 ? 0.55 : Math.max(0, 1 - 7 * h);
        vx *= fr; vz *= fr;
        if (slope > 0.62 && S.contact[c] < 60) {
          vx -= (gxs / slope) * 9 * h * Math.min(2, slope); vz -= (gzs / slope) * 9 * h * Math.min(2, slope);
        }
        // tumble from tangential motion + settle flat on a face
        const vol = 8 * ex * ey * ez;
        if (impact > 2.2) {
          const ir = 1 / Math.max(0.6, sup);
          wx = wx * 0.5 + vz * ir * 0.5 + rand(-1, 1) * Math.min(2, impact * 0.15);
          wz = wz * 0.5 - vx * ir * 0.5 + rand(-1, 1) * Math.min(2, impact * 0.15);
          wy *= 0.5;
        }
        {
          // local axis most aligned with "up"
          const a0 = Math.abs(r10), a1 = Math.abs(r11), a2 = Math.abs(r12);
          let dxw, dyw, dzw;
          if (a0 >= a1 && a0 >= a2) { const s = r10 < 0 ? -1 : 1; dxw = s * (1 - 2 * (qy * qy + qz * qz)); dyw = s * r10; dzw = s * 2 * (qx * qz - qw * qy); }
          else if (a1 >= a2) { const s = r11 < 0 ? -1 : 1; dxw = s * 2 * (qx * qy - qw * qz); dyw = s * r11; dzw = s * 2 * (qy * qz + qw * qx); }
          else { const s = r12 < 0 ? -1 : 1; dxw = s * 2 * (qx * qz + qw * qy); dyw = s * r12; dzw = s * (1 - 2 * (qx * qx + qy * qy)); }
          // target normal: pile slope (clamped)
          const tnx = -clamp(gxs, -0.5, 0.5), tnz = -clamp(gzs, -0.5, 0.5);
          // torque = d x n   (n ~ (tnx, 1, tnz))
          const tx = dyw * tnz - dzw, tz = dxw - dyw * tnx;
          const K = 34 * h;
          wx += tx * K; wz += tz * K;
          const dmp = Math.max(0, 1 - 6.5 * h);
          wx *= dmp; wy *= dmp; wz *= dmp;
        }
        // impact events
        if (impact > 5) {
          const d2 = (px - cam.x) * (px - cam.x) + (pz - cam.z) * (pz - cam.z);
          if (fx && d2 < 320 * 320) {
            fx.impactDust(px, gy, pz, Math.min(7, Math.cbrt(vol) * 1.1), impact);
            if (vol > 40) fx.shakeAt(px, gy, pz, Math.min(0.22, vol * impact * 0.00009), 110);
          }
          if (audio && this.sndBudget > 0 && impact > 7 && d2 < 260 * 260) {
            this.sndBudget--;
            audio.play(vol > 30 ? 'impact_heavy' : 'impact_small', { x: px, y: gy, z: pz, volume: clamp(vol / 120 + impact / 40, 0.25, 1.3) });
          }
          if (impact > 9 && vol > 10 && this.fragBudget > 0 && S.kind[c] !== KIND.SIGN && Math.random() < 0.8) {
            pos[p] = px; pos[p + 1] = py; pos[p + 2] = pz; vel[p] = vx; vel[p + 1] = vy; vel[p + 2] = vz;
            quat[q] = qx; quat[q + 1] = qy; quat[q + 2] = qz; quat[q + 3] = qw; ang[p] = wx; ang[p + 1] = wy; ang[p + 2] = wz;
            if (this.fragment(c)) {
              this.fragBudget--;
              if (dc >= 0) this.undeposit(c);
              this.inActive[c] = 0; act[k] = act[--this.nActive]; k--;
              continue;
            }
          }
        }
        if (first && !onStatic && py < -0.9 && fx) { fx.sparks(px, -1.3, pz, 10, 12, 1.6, 1.9, 2.2, 14, 0.2, 0.9); if (audio && this.sndBudget-- > 0) audio.play('splash', { x: px, y: 0, z: pz }); }
        // contribute to the pile once it has roughly found its place
        if (dc < 0 && !onStatic && (slope < 0.7 || S.contact[c] > 8)) this.deposit(c, px, pz);
        // sleeping
        const sp2 = vx * vx + vy * vy + vz * vz, w2 = wx * wx + wy * wy + wz * wz;
        if ((sp2 < 0.5 && w2 < 1.4) || S.contact[c] > 200) S.rest[c] += h; else S.rest[c] = Math.max(0, S.rest[c] - h);
        if (S.rest[c] > (overload ? 0.1 : 0.4) || S.contact[c] > (overload ? 45 : 230)) {
          pos[p] = px; pos[p + 1] = py; pos[p + 2] = pz; quat[q] = qx; quat[q + 1] = qy; quat[q + 2] = qz; quat[q + 3] = qw;
          vel[p] = vel[p + 1] = vel[p + 2] = 0; ang[p] = ang[p + 1] = ang[p + 2] = 0;
          state[c] = ST.SETTLED;
          if (!onStatic) {
            if (S.depCell[c] < 0) this.deposit(c, px, pz);
            else if (S.depCell[c] !== this.cellIndex(px, pz)) { this.undeposit(c); this.deposit(c, px, pz); }
          } else this.resting.push(c);
          B.writeMatrix(c);
          this.inActive[c] = 0; act[k] = act[--this.nActive]; k--;
          continue;
        }
      }
      pos[p] = px; pos[p + 1] = py; pos[p + 2] = pz;
      vel[p] = vx; vel[p + 1] = vy; vel[p + 2] = vz;
      ang[p] = wx; ang[p + 1] = wy; ang[p + 2] = wz;
      quat[q] = qx; quat[q + 1] = qy; quat[q + 2] = qz; quat[q + 3] = qw;
      B.writeMatrix(c);
    }

    // rubble resting on walls that have since disappeared
    if (this.resting.length && (this.frame & 7) === 0) {
      for (let i = this.resting.length - 1; i >= 0; i--) {
        const c = this.resting[i];
        if (state[c] !== ST.SETTLED) { this.resting.splice(i, 1); continue; }
        const p = c * 3;
        if (B.pointSolid(pos[p], pos[p + 1] - hsz[p + 1] - 0.6, pos[p + 2]) < 0 && pos[p + 1] - hsz[p + 1] > this.pile(pos[p], pos[p + 2]) + 1) {
          this.resting.splice(i, 1);
          state[c] = ST.DYNAMIC; S.rest[c] = 0; S.contact[c] = 0;
          this.pushActive(c);
        }
      }
    }
    B.flush();
  }

  /** How much of the city (by value) is gone, 0..1 */
  get progress() {
    return this.stats.value / Math.max(1, this.B.totalValue);
  }
}
