// Player: procedural character, third-person controller, over-the-shoulder camera and weapons.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { GeoBuilder, makeVPBR } from '../gfx/materials.js';
import { PT } from '../gfx/particles.js';
import { input } from '../core/input.js';
import { clamp, damp, dampAngle, rand, lerp, TAU } from '../core/utils.js';

export const WEAPONS = [
  { id: 'rifle', name: 'ИМПУЛЬСНАЯ ВИНТОВКА', interval: 0.082, mag: 60, reload: 1.1, spread: 0.0035 },
  { id: 'rocket', name: 'РАКЕТНИЦА', interval: 0.62, mag: 6, reload: 1.5, spread: 0 },
];

const C = { jacket: 0x1f2227, accent: 0xff7a3c, pants: 0x2c2f36, boot: 0x0e0f11, glove: 0x121316, helmet: 0xe8e4dc, visor: 0x07090c, metal: 0x2a2d33, gun: 0x191b1f };
const M = GeoBuilder.mat;

function buildPlayerModel(mat) {
  const mesh = (gb) => { const m = new THREE.Mesh(gb.build(), mat); m.castShadow = true; m.receiveShadow = true; return m; };
  const root = new THREE.Group();
  const hips = new THREE.Group(); hips.position.y = 0.98; root.add(hips);
  const J = { root, hips };

  // legs
  const leg = (side) => {
    const g = new THREE.Group(); g.position.set(0.105 * side, 0, 0); hips.add(g);
    const gb = new GeoBuilder();
    gb.add(new THREE.CapsuleGeometry(0.085, 0.3, 4, 10), M(0, -0.22, 0), C.pants, 0.7, 0);
    gb.add(new THREE.BoxGeometry(0.16, 0.13, 0.06), M(0, -0.2, 0.085), C.metal, 0.45, 0.4); // thigh plate
    g.add(mesh(gb));
    const knee = new THREE.Group(); knee.position.y = -0.44; g.add(knee);
    const gs = new GeoBuilder();
    gs.add(new THREE.CapsuleGeometry(0.07, 0.28, 4, 10), M(0, -0.2, 0), C.pants, 0.7, 0);
    gs.add(new THREE.SphereGeometry(0.075, 10, 8), M(0, 0, 0.03), C.metal, 0.4, 0.5); // knee pad
    gs.add(new RoundedBoxGeometry(0.115, 0.13, 0.29, 2, 0.04), M(0, -0.47, 0.055), C.boot, 0.6, 0.1);
    gs.add(new THREE.BoxGeometry(0.12, 0.035, 0.3), M(0, -0.535, 0.055), 0x050505, 0.9, 0);
    knee.add(mesh(gs));
    return { g, knee };
  };
  J.legL = leg(1); J.legR = leg(-1);

  // torso
  const torso = new THREE.Group(); torso.position.y = 0.02; hips.add(torso); J.torso = torso;
  const gt = new GeoBuilder();
  gt.add(new RoundedBoxGeometry(0.36, 0.22, 0.22, 3, 0.07), M(0, 0.04, 0), C.pants, 0.7, 0);
  gt.add(new THREE.BoxGeometry(0.38, 0.05, 0.24), M(0, 0.13, 0), 0x0c0c0d, 0.5, 0.3); // belt
  gt.add(new THREE.BoxGeometry(0.07, 0.07, 0.03), M(0, 0.13, 0.125), C.accent, 0.4, 0.6, 0.6);
  torso.add(mesh(gt));
  const upper = new THREE.Group(); upper.position.y = 0.2; torso.add(upper); J.upper = upper;
  const gc = new GeoBuilder();
  gc.add(new RoundedBoxGeometry(0.46, 0.46, 0.27, 4, 0.1), M(0, 0.2, 0), C.jacket, 0.55, 0.05);
  gc.add(new RoundedBoxGeometry(0.34, 0.3, 0.06, 2, 0.02), M(0, 0.24, 0.135), C.metal, 0.4, 0.5); // chest rig
  gc.add(new THREE.BoxGeometry(0.1, 0.07, 0.05), M(-0.1, 0.12, 0.17), 0x0d0e10, 0.6, 0.2);
  gc.add(new THREE.BoxGeometry(0.1, 0.07, 0.05), M(0.02, 0.12, 0.17), 0x0d0e10, 0.6, 0.2);
  gc.add(new RoundedBoxGeometry(0.3, 0.36, 0.13, 2, 0.04), M(0, 0.2, -0.19), 0x15171a, 0.6, 0.2); // backpack
  gc.add(new THREE.BoxGeometry(0.2, 0.03, 0.02), M(0, 0.3, -0.262), C.accent, 0.35, 0.3, 2.2); // glowing strip
  gc.add(new THREE.BoxGeometry(0.2, 0.03, 0.02), M(0, 0.24, -0.262), C.accent, 0.35, 0.3, 2.2);
  gc.add(new THREE.SphereGeometry(0.115, 12, 10), M(0.25, 0.37, 0), C.jacket, 0.5, 0.1, 0, );
  gc.add(new THREE.SphereGeometry(0.115, 12, 10), M(-0.25, 0.37, 0), C.jacket, 0.5, 0.1);
  gc.add(new THREE.BoxGeometry(0.1, 0.02, 0.16), M(0.25, 0.475, 0), C.accent, 0.4, 0.3, 1.2);
  gc.add(new THREE.BoxGeometry(0.1, 0.02, 0.16), M(-0.25, 0.475, 0), C.accent, 0.4, 0.3, 1.2);
  gc.add(new THREE.CylinderGeometry(0.06, 0.075, 0.1, 10), M(0, 0.47, 0), 0x101113, 0.6, 0.1); // neck
  upper.add(mesh(gc));

  // head: helmet with visor
  const head = new THREE.Group(); head.position.y = 0.62; upper.add(head); J.head = head;
  const gh = new GeoBuilder();
  gh.add(new THREE.SphereGeometry(0.135, 20, 16), M(0, 0, 0, 0, 0, 0, 1, 1.06, 1.12), C.helmet, 0.22, 0.05);
  gh.add(new THREE.SphereGeometry(0.128, 20, 12, 0, TAU, 1.0, 0.75), M(0, 0.012, 0.03, -1.45, 0, 0, 1.02, 1.0, 0.9), C.visor, 0.06, 0.7); // visor band
  gh.add(new THREE.BoxGeometry(0.2, 0.012, 0.02), M(0, -0.045, 0.142), C.accent, 0.3, 0.2, 3.5);
  gh.add(new THREE.BoxGeometry(0.03, 0.09, 0.2), M(0, 0.1, -0.02), C.accent, 0.4, 0.3, 0.8); // crest stripe
  gh.add(new THREE.BoxGeometry(0.05, 0.08, 0.1), M(0.135, -0.03, 0), 0x1a1c20, 0.5, 0.3);
  gh.add(new THREE.BoxGeometry(0.05, 0.08, 0.1), M(-0.135, -0.03, 0), 0x1a1c20, 0.5, 0.3);
  head.add(mesh(gh));

  // arms
  const arm = (side) => {
    const g = new THREE.Group(); g.position.set(0.25 * side, 0.36, 0); upper.add(g);
    const ga = new GeoBuilder();
    ga.add(new THREE.CapsuleGeometry(0.062, 0.2, 4, 10), M(0, -0.15, 0), C.jacket, 0.55, 0.05);
    g.add(mesh(ga));
    const elbow = new THREE.Group(); elbow.position.y = -0.29; g.add(elbow);
    const gf = new GeoBuilder();
    gf.add(new THREE.CapsuleGeometry(0.052, 0.19, 4, 10), M(0, -0.13, 0), C.jacket, 0.55, 0.05);
    gf.add(new THREE.CylinderGeometry(0.06, 0.056, 0.09, 10), M(0, -0.2, 0), C.metal, 0.4, 0.5); // bracer
    gf.add(new RoundedBoxGeometry(0.085, 0.1, 0.07, 2, 0.025), M(0, -0.3, 0), C.glove, 0.6, 0.1);
    elbow.add(mesh(gf));
    return { g, elbow };
  };
  J.armL = arm(1); J.armR = arm(-1);

  // weapon rig (both guns live here; one is visible)
  const gun = new THREE.Group(); gun.position.set(-0.15, 0.2, 0.3); upper.add(gun); J.gun = gun;
  const rifle = new GeoBuilder();
  rifle.add(new RoundedBoxGeometry(0.06, 0.1, 0.5, 2, 0.015), M(0, 0, 0.05), C.gun, 0.4, 0.6);
  rifle.add(new THREE.CylinderGeometry(0.017, 0.017, 0.36, 10), M(0, 0.012, 0.46, Math.PI / 2), 0x0b0b0c, 0.3, 0.8);
  rifle.add(new THREE.CylinderGeometry(0.03, 0.03, 0.09, 10), M(0, 0.012, 0.62, Math.PI / 2), 0x050505, 0.35, 0.8); // muzzle brake
  rifle.add(new THREE.BoxGeometry(0.05, 0.16, 0.07), M(0, -0.12, 0.02, 0.25), C.gun, 0.5, 0.4); // magazine
  rifle.add(new THREE.BoxGeometry(0.045, 0.11, 0.05), M(0, -0.09, -0.13, -0.3), 0x0c0c0d, 0.6, 0.2); // grip
  rifle.add(new RoundedBoxGeometry(0.05, 0.085, 0.22, 2, 0.015), M(0, -0.012, -0.3), 0x0e0f11, 0.5, 0.3); // stock
  rifle.add(new THREE.BoxGeometry(0.03, 0.03, 0.16), M(0, 0.075, 0.02), 0x0a0a0b, 0.4, 0.6); // rail
  rifle.add(new THREE.CylinderGeometry(0.02, 0.02, 0.1, 10), M(0, 0.105, 0.02, Math.PI / 2), 0x0a0a0b, 0.3, 0.7); // optic
  rifle.add(new THREE.BoxGeometry(0.064, 0.012, 0.3), M(0, 0.02, 0.12), C.accent, 0.3, 0.3, 4); // energy strip
  const rifleMesh = mesh(rifle); gun.add(rifleMesh); J.rifle = rifleMesh;
  const rpg = new GeoBuilder();
  rpg.add(new THREE.CylinderGeometry(0.06, 0.06, 0.95, 14), M(0, 0.03, 0.12, Math.PI / 2), 0x2b3a2e, 0.55, 0.3);
  rpg.add(new THREE.CylinderGeometry(0.085, 0.06, 0.16, 14), M(0, 0.03, 0.66, Math.PI / 2), 0x1b241d, 0.5, 0.4);
  rpg.add(new THREE.CylinderGeometry(0.06, 0.1, 0.14, 14), M(0, 0.03, -0.42, Math.PI / 2), 0x1b241d, 0.5, 0.4);
  rpg.add(new THREE.BoxGeometry(0.045, 0.12, 0.05), M(0, -0.07, 0.05, -0.2), 0x0c0c0d, 0.6, 0.2);
  rpg.add(new THREE.BoxGeometry(0.045, 0.11, 0.05), M(0, -0.07, 0.32, -0.1), 0x0c0c0d, 0.6, 0.2);
  rpg.add(new THREE.BoxGeometry(0.03, 0.07, 0.12), M(0.06, 0.1, 0.1), 0x0a0a0b, 0.4, 0.6);
  rpg.add(new THREE.BoxGeometry(0.124, 0.014, 0.2), M(0, 0.03, 0.3), 0xff3b2f, 0.3, 0.3, 3);
  const rpgMesh = mesh(rpg); gun.add(rpgMesh); rpgMesh.visible = false; J.rpg = rpgMesh;
  const muzzle = new THREE.Object3D(); muzzle.position.set(0, 0.012, 0.7); gun.add(muzzle); J.muzzle = muzzle;
  return J;
}

const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _f = new THREE.Vector3(), _r = new THREE.Vector3(), _o = { x: 0, z: 0 };
const _hit = { t: 0, chunk: -1, nx: 0, ny: 0, nz: 0, building: null };

export class Player {
  constructor(game) {
    this.game = game;
    const sp = game.city.spawn;
    this.pos = new THREE.Vector3(sp.x, 0.2, sp.z);
    this.vel = new THREE.Vector3();
    this.yaw = sp.yaw; this.camYaw = sp.yaw; this.camPitch = 0.06;
    this.onGround = true; this.airTime = 0;
    this.phase = 0; this.moveAmt = 0; this.localF = 0; this.localR = 0;
    this.side = 1; // camera shoulder
    this.aim = 0; this.sprint = 0;
    this.fov = 62;
    this.recoilP = 0; this.recoilY = 0; this.kick = 0;
    this.spread = 0;
    this.weapon = 0;
    this.ammo = WEAPONS.map((w) => w.mag);
    this.cool = 0; this.reloading = 0; this.switching = 0;
    this.stepAcc = 0;
    this.knock = new THREE.Vector3();
    this.shots = 0;
    this.enabled = true;
    this.mat = makeVPBR({ envMapIntensity: 1 }, 'char');
    this.J = buildPlayerModel(this.mat);
    game.scene.add(this.J.root);
    this.camPos = new THREE.Vector3(); this.aimPoint = new THREE.Vector3(); this.aimDir = new THREE.Vector3(0, 0, 1);
    this.camDist = 3.4;
    // rockets
    this.rockets = [];
    const rg = new GeoBuilder();
    rg.add(new THREE.CylinderGeometry(0.07, 0.07, 0.6, 10), M(0, 0, 0, Math.PI / 2), 0x3a3f45, 0.4, 0.6);
    rg.add(new THREE.ConeGeometry(0.07, 0.22, 10), M(0, 0, 0.41, Math.PI / 2), 0xff3b2f, 0.4, 0.3, 1.5);
    rg.add(new THREE.BoxGeometry(0.3, 0.02, 0.14), M(0, 0, -0.25), 0x22262b, 0.5, 0.5);
    rg.add(new THREE.BoxGeometry(0.02, 0.3, 0.14), M(0, 0, -0.25), 0x22262b, 0.5, 0.5);
    this.rocketGeo = rg.build();
    for (let i = 0; i < 8; i++) {
      const m = new THREE.Mesh(this.rocketGeo, this.mat);
      m.visible = false; m.castShadow = true;
      game.scene.add(m);
      this.rockets.push({ mesh: m, active: false, pos: new THREE.Vector3(), vel: new THREE.Vector3(), life: 0 });
    }
    this.snap();
  }

  snap() {
    this.pos.y = this.game.destruction.groundAt(this.pos.x, this.pos.z);
    this.updateCamera(0.016, 0.016, true);
  }

  get weaponDef() { return WEAPONS[this.weapon]; }

  /** Shove from an explosion. */
  blast(x, y, z, radius, power) {
    const dx = this.pos.x - x, dy = this.pos.y + 1 - y, dz = this.pos.z - z;
    const d = Math.hypot(dx, dy, dz);
    if (d > radius * 1.6) return;
    const k = clamp(1 - d / (radius * 1.6), 0, 1), inv = 1 / Math.max(d, 1);
    this.knock.x += dx * inv * power * k * 0.9; this.knock.z += dz * inv * power * k * 0.9;
    this.vel.y = Math.max(this.vel.y, power * k * 0.35);
    if (k > 0.2) this.onGround = false;
  }

  update(dt, realDt) {
    const game = this.game, des = game.destruction;
    const locked = input.locked && this.enabled;
    // ---- look (always real-time, even in slow motion)
    if (locked) {
      const sens = 0.0021 * (game.settings?.sens ?? 1) * lerp(1, 0.6, this.aim);
      this.camYaw -= input.dx * sens;
      this.camPitch = clamp(this.camPitch - input.dy * sens, -1.2, 1.35);
    }
    // ---- intent
    let mf = 0, mr = 0;
    if (locked) {
      if (input.down('KeyW') || input.down('ArrowUp')) mf += 1;
      if (input.down('KeyS') || input.down('ArrowDown')) mf -= 1;
      if (input.down('KeyD') || input.down('ArrowRight')) mr += 1;
      if (input.down('KeyA') || input.down('ArrowLeft')) mr -= 1;
    }
    const ml = Math.hypot(mf, mr);
    if (ml > 1) { mf /= ml; mr /= ml; }
    const wantAim = locked && input.mouse[2];
    const wantSprint = locked && input.down('ShiftLeft') && mf > 0.2 && !wantAim;
    this.aim = damp(this.aim, wantAim ? 1 : 0, 12, realDt);
    this.sprint = damp(this.sprint, wantSprint ? 1 : 0, 6, dt);
    const speed = lerp(lerp(5.6, 9.6, this.sprint), 3.0, this.aim);
    const sy = Math.sin(this.camYaw), cy = Math.cos(this.camYaw);
    // forward (sy,0,cy), right (-cy,0,sy)
    const tx = (sy * mf - cy * mr) * speed, tz = (cy * mf + sy * mr) * speed;
    const acc = this.onGround ? 13 : 3;
    this.vel.x = damp(this.vel.x, tx, acc, dt);
    this.vel.z = damp(this.vel.z, tz, acc, dt);
    // jump / gravity
    if (locked && input.hit('Space') && this.onGround) {
      this.vel.y = 7.4; this.onGround = false;
      game.audio?.play('jump', { volume: 0.5 });
    }
    this.vel.y -= 22 * dt;
    // knockback decays
    this.knock.multiplyScalar(Math.max(0, 1 - 3.5 * dt));

    // ---- integrate + collide
    const px = this.pos.x, pz = this.pos.z;
    _o.x = px + (this.vel.x + this.knock.x) * dt; _o.z = pz + (this.vel.z + this.knock.z) * dt;
    game.buildings.collideCircle(_o, 0.42, this.pos.y + 0.9);
    if (game.vehicles) game.vehicles.collideCircle(_o, 0.42, this.pos.y);
    const city = game.city, lim = city.outer - 0.7;
    _o.x = clamp(_o.x, -lim, lim); _o.z = clamp(_o.z, -lim, city.beachEnd - 10);
    this.pos.x = _o.x; this.pos.z = _o.z;
    this.pos.y += this.vel.y * dt;
    const ground = des.groundAt(this.pos.x, this.pos.z);
    if (this.pos.y <= ground) {
      if (!this.onGround && this.vel.y < -7) { game.audio?.play('land', { volume: clamp(-this.vel.y / 16, 0.3, 1) }); this.kick += 0.02; }
      this.pos.y = ground; this.vel.y = 0; this.onGround = true; this.airTime = 0;
    } else if (this.onGround && ground > this.pos.y - 0.9 && this.vel.y <= 0) {
      this.pos.y = ground; this.vel.y = 0; // stick to slopes / curbs
    } else { this.airTime += dt; if (this.airTime > 0.12) this.onGround = false; }

    // ---- animation state
    const hv = Math.hypot(this.vel.x, this.vel.z);
    this.moveAmt = damp(this.moveAmt, clamp(hv / 5.6, 0, 1.7), 10, dt);
    this.yaw = dampAngle(this.yaw, this.camYaw, 16, realDt);
    const bs = Math.sin(this.yaw), bc = Math.cos(this.yaw);
    this.localF = damp(this.localF, hv > 0.2 ? (this.vel.x * bs + this.vel.z * bc) / hv : 0, 10, dt);
    this.localR = damp(this.localR, hv > 0.2 ? (-this.vel.x * bc + this.vel.z * bs) / hv : 0, 10, dt);
    this.phase += dt * (4.2 + hv * 1.05) * (hv > 0.3 ? 1 : 0);
    if (this.onGround && hv > 1) {
      this.stepAcc += dt * (4.2 + hv * 1.05);
      if (this.stepAcc > Math.PI) { this.stepAcc -= Math.PI; game.audio?.play('footstep', { volume: 0.35 + 0.25 * this.sprint }); }
    }
    this.animate(dt);

    // ---- weapons
    this.cool -= dt;
    if (this.switching > 0) this.switching -= dt;
    if (locked) {
      let sw = -1;
      if (input.hit('Digit1')) sw = 0; else if (input.hit('Digit2')) sw = 1;
      else if (input.hit('KeyQ') || input.wheel !== 0) sw = (this.weapon + 1) % WEAPONS.length;
      if (sw >= 0 && sw !== this.weapon) this.switchWeapon(sw);
      if (input.hit('KeyR') && this.ammo[this.weapon] < this.weaponDef.mag && this.reloading <= 0) this.startReload();
      if (input.hit('KeyV')) this.side = -this.side;
    }
    if (this.reloading > 0) {
      this.reloading -= dt;
      if (this.reloading <= 0) { this.ammo[this.weapon] = this.weaponDef.mag; game.events.emit('ammo'); }
    }
    this.spread = damp(this.spread, 0, 7, dt);
    this.recoilP = damp(this.recoilP, 0, 9, realDt); this.recoilY = damp(this.recoilY, 0, 9, realDt); this.kick = damp(this.kick, 0, 10, realDt);
    this.updateCamera(dt, realDt, false);
    if (locked && input.mouse[0] && this.cool <= 0 && this.reloading <= 0 && this.switching <= 0) {
      if (this.ammo[this.weapon] > 0) this.fire(); else this.startReload();
    }
    this.updateRockets(dt);
  }

  switchWeapon(i) {
    this.weapon = i; this.switching = 0.28; this.reloading = 0;
    this.J.rifle.visible = i === 0; this.J.rpg.visible = i === 1;
    this.game.audio?.play('weapon_switch', { volume: 0.6 });
    this.game.events.emit('weapon', i);
  }
  startReload() {
    if (this.reloading > 0) return;
    this.reloading = this.weaponDef.reload;
    this.game.audio?.play('reload', { volume: 0.7 });
    this.game.events.emit('reload', this.weaponDef.reload);
  }

  animate(dt) {
    const J = this.J, a = this.moveAmt, ph = this.phase;
    J.root.position.copy(this.pos);
    J.root.rotation.y = this.yaw;
    const air = this.onGround ? 0 : 1;
    const s = Math.sin(ph), c = Math.cos(ph);
    const stride = 0.62 * Math.min(1.25, a) * (1 - air * 0.6), f = this.localF, r = this.localR;
    J.hips.position.y = 0.98 - 0.03 * a + Math.abs(c) * 0.045 * a - this.kick * 0.5;
    // legs: swing along the movement direction
    const lx = -s * stride * f, lz = s * stride * r * 0.7;
    J.legL.g.rotation.set(lx - 0.12 * a * f + air * -0.5, 0, lz);
    J.legR.g.rotation.set(-lx - 0.12 * a * f + air * 0.25, 0, -lz);
    J.legL.knee.rotation.x = Math.max(0, -c) * 1.1 * a + 0.12 + air * 0.9;
    J.legR.knee.rotation.x = Math.max(0, c) * 1.1 * a + 0.12 + air * 0.5;
    // torso
    J.torso.rotation.x = 0.07 + 0.13 * a * f + 0.1 * this.sprint;
    J.torso.rotation.z = -0.08 * a * r + s * 0.03 * a;
    J.torso.rotation.y = s * 0.09 * a;
    const pitch = clamp(this.camPitch, -0.9, 1.0);
    J.upper.rotation.x = -pitch * 0.82 - J.torso.rotation.x - this.kick * 0.6 + this.sprint * 0.25 * (1 - this.aim);
    J.upper.rotation.y = -s * 0.07 * a;
    J.head.rotation.x = -pitch * 0.12;
    // arms holding the weapon
    const rel = this.reloading > 0 ? Math.sin(Math.min(1, this.reloading / this.weaponDef.reload) * Math.PI) : 0;
    const sw = this.switching > 0 ? this.switching / 0.28 : 0;
    const bob = c * 0.012 * a;
    J.gun.position.set(-0.15, 0.2 + bob - sw * 0.25 - rel * 0.1, 0.3 - this.kick * 1.2);
    J.gun.rotation.set(-this.kick * 2.2 + sw * 0.9 + rel * 0.5, 0.06, rel * 0.4);
    J.armR.g.rotation.set(-0.72 + this.kick * 1.5 + sw * 0.5, 0, 0.14);
    J.armR.elbow.rotation.set(-1.35 - this.kick * 1.5, 0, 0);
    J.armL.g.rotation.set(-1.18 - rel * 0.5, 0, -0.62 + rel * 0.5);
    J.armL.elbow.rotation.set(-0.72 - rel * 0.8, 0, 0);
  }

  updateCamera(dt, realDt, instant) {
    const game = this.game, cam = game.camera, fx = game.fx;
    const yaw = this.camYaw + this.recoilY, pitch = clamp(this.camPitch + this.recoilP, -1.3, 1.4);
    const cp = Math.cos(pitch);
    _f.set(Math.sin(yaw) * cp, Math.sin(pitch), Math.cos(yaw) * cp);
    _r.set(-Math.cos(yaw), 0, Math.sin(yaw));
    const distT = lerp(lerp(3.5, 4.4, this.sprint), 1.75, this.aim);
    const sideT = lerp(0.62, 0.5, this.aim) * this.side;
    // pivot above the shoulders
    const pv = _v.set(this.pos.x, this.pos.y + 1.62, this.pos.z).addScaledVector(_r, sideT);
    // keep the pivot itself out of walls
    let dist = distT;
    const B = game.buildings;
    if (B.raycast(pv.x, pv.y, pv.z, -_f.x, -_f.y, -_f.z, distT + 0.4, _hit)) dist = Math.max(0.5, _hit.t - 0.35);
    this.camDist = instant ? dist : (dist < this.camDist ? dist : damp(this.camDist, dist, 5, realDt));
    this.camPos.copy(pv).addScaledVector(_f, -this.camDist);
    this.camPos.y += 0.12;
    const g = game.destruction.groundAt(this.camPos.x, this.camPos.z) + 0.3;
    if (this.camPos.y < g) this.camPos.y = g;
    cam.position.copy(this.camPos);
    cam.lookAt(this.camPos.x + _f.x, this.camPos.y + _f.y, this.camPos.z + _f.z);
    // shake
    const tr = fx ? fx.trauma : 0;
    if (tr > 0.001) {
      const t = game.realTime * 34, k = tr * tr;
      cam.rotation.x += (Math.sin(t * 1.3) + Math.sin(t * 2.9 + 1)) * 0.012 * k;
      cam.rotation.y += (Math.sin(t * 1.7 + 2) + Math.sin(t * 3.3)) * 0.012 * k;
      cam.rotation.z += (Math.sin(t * 1.1 + 4) + Math.sin(t * 2.3 + 3)) * 0.018 * k;
      cam.position.x += Math.sin(t * 2.1) * 0.12 * k; cam.position.y += Math.sin(t * 2.7 + 1) * 0.12 * k;
    }
    const fovT = lerp(lerp(62, 70, this.sprint), 44, this.aim) + (game.timeScale < 0.9 ? -3 : 0);
    this.fov = instant ? fovT : damp(this.fov, fovT, 9, realDt);
    if (Math.abs(cam.fov - this.fov) > 0.01) { cam.fov = this.fov; cam.updateProjectionMatrix(); }
    cam.updateMatrixWorld();
    this.aimDir.copy(_f);
  }

  /** What is under the crosshair? Returns the closest hit of everything shootable. */
  trace(ox, oy, oz, dx, dy, dz, maxT, tMin, out) {
    const game = this.game;
    let best = maxT; out.kind = 'none'; out.obj = null; out.nx = 0; out.ny = 1; out.nz = 0;
    if (game.buildings.raycast(ox, oy, oz, dx, dy, dz, best, _hit) && _hit.t > tMin) {
      best = _hit.t; out.kind = 'chunk'; out.obj = _hit.chunk; out.nx = _hit.nx; out.ny = _hit.ny; out.nz = _hit.nz;
    }
    // terrain + rubble (march)
    {
      const des = game.destruction;
      let t = Math.max(tMin, 0.5), prevT = t;
      const stepMax = Math.min(best, 400);
      while (t < stepMax) {
        const y = oy + dy * t, g = des.groundAt(ox + dx * t, oz + dz * t);
        if (y < g) {
          // refine
          let a = prevT, b = t;
          for (let i = 0; i < 5; i++) { const m = (a + b) / 2; if (oy + dy * m < des.groundAt(ox + dx * m, oz + dz * m)) b = m; else a = m; }
          if (b < best) { best = b; out.kind = 'ground'; out.obj = null; out.nx = 0; out.ny = 1; out.nz = 0; }
          break;
        }
        prevT = t;
        t += Math.max(0.6, (y - g) * 0.6);
      }
    }
    if (game.vehicles) {
      const r = game.vehicles.raycast(ox, oy, oz, dx, dy, dz, best, tMin);
      if (r) { best = r.t; out.kind = 'vehicle'; out.obj = r.v; out.nx = -dx; out.ny = 0.3; out.nz = -dz; }
    }
    if (game.bots) {
      const r = game.bots.raycast(ox, oy, oz, dx, dy, dz, best, tMin);
      if (r) { best = r.t; out.kind = 'bot'; out.obj = r.bot; }
    }
    if (game.props) {
      const r = game.props.raycast(ox, oy, oz, dx, dy, dz, best, tMin);
      if (r) { best = r.t; out.kind = 'prop'; out.obj = r; }
    }
    out.t = best;
    return out;
  }

  fire() {
    const game = this.game, w = this.weaponDef, fx = game.fx;
    this.cool = w.interval;
    this.ammo[this.weapon]--;
    this.shots++;
    game.events.emit('ammo');
    this.J.root.updateMatrixWorld(true);
    const mz = this.J.muzzle.getWorldPosition(_v2);
    const cam = this.camPos, f = this.aimDir;
    const tr = (this._tr = this._tr || {});
    // spread grows with sustained fire, shrinks when aiming
    const sp = (w.spread + this.spread * 0.012) * lerp(1, 0.35, this.aim) * (1 + this.moveAmt * 0.5);
    let dx = f.x + rand(-sp, sp), dy = f.y + rand(-sp, sp), dz = f.z + rand(-sp, sp);
    const il = 1 / Math.hypot(dx, dy, dz); dx *= il; dy *= il; dz *= il;
    const tMin = this.camDist * 0.8;
    this.trace(cam.x, cam.y, cam.z, dx, dy, dz, 600, tMin, tr);
    const hx = cam.x + dx * tr.t, hy = cam.y + dy * tr.t, hz = cam.z + dz * tr.t;
    this.aimPoint.set(hx, hy, hz);
    if (this.weapon === 0) {
      this.spread = Math.min(1, this.spread + 0.16);
      this.recoilP += 0.0065 * rand(0.7, 1.3); this.recoilY += rand(-0.0035, 0.0035); this.kick = Math.min(0.06, this.kick + 0.022);
      fx.muzzle(mz.x, mz.y, mz.z, f.x, f.y, f.z, 1);
      fx.tracer(mz.x, mz.y, mz.z, hx, hy, hz, 7, 3.4, 1.2);
      fx.shake(0.035);
      game.audio?.play('rifle', { volume: 0.85 });
      // brass
      const r = _r;
      game.particles.spawn({ x: mz.x - f.x * 0.45, y: mz.y + 0.03, z: mz.z - f.z * 0.45, vx: r.x * rand(2, 3.5) + this.vel.x, vy: rand(2, 3.2), vz: r.z * rand(2, 3.5) + this.vel.z, life: 0.9, s0: 0.035, s1: 0.035, type: PT.SHARD, r: 1.6, g: 1.1, b: 0.35, a: 1, lit: 1, drag: 0.3, ty: -55, rotv: rand(-20, 20), fin: 0.01 });
      if (tr.kind !== 'none') this.bulletHit(tr, hx, hy, hz, dx, dy, dz);
    } else {
      // rocket
      let rk = this.rockets.find((q) => !q.active) || this.rockets[0];
      rk.active = true; rk.life = 5;
      rk.pos.copy(mz);
      let rx = hx - mz.x, ry = hy - mz.y, rz = hz - mz.z;
      const rl = Math.hypot(rx, ry, rz) || 1;
      rk.vel.set((rx / rl) * 70, (ry / rl) * 70, (rz / rl) * 70);
      rk.mesh.visible = true; rk.mesh.position.copy(mz);
      this.recoilP += 0.03; this.kick = 0.07;
      fx.muzzle(mz.x, mz.y, mz.z, f.x, f.y, f.z, 2.2);
      fx.dustBurst(mz.x - f.x * 1.2, mz.y, mz.z - f.z * 1.2, 1.4, 5, 6, 1.5);
      fx.shake(0.22);
      game.audio?.play('rocket_fire', { volume: 0.9 });
    }
  }

  bulletHit(tr, x, y, z, dx, dy, dz) {
    const game = this.game, fx = game.fx;
    if (tr.kind === 'chunk') {
      fx.bulletImpact(x, y, z, tr.nx, tr.ny, tr.nz, false);
      game.audio?.play('bullet_hit', { x, y, z, volume: 0.7 });
      if (game.destruction.bulletHit(tr.obj, dx, dy, dz)) {
        fx.dustBurst(x, y, z, 2.2, 4, 5, 2);
        game.audio?.play('impact_small', { x, y, z });
      }
    } else if (tr.kind === 'ground') {
      fx.bulletImpact(x, y, z, 0, 1, 0, false);
      if (Math.random() < 0.3) game.audio?.play('ricochet', { x, y, z, volume: 0.4 });
      else game.audio?.play('bullet_hit', { x, y, z, volume: 0.5 });
    } else if (tr.kind === 'vehicle') {
      fx.bulletImpact(x, y, z, tr.nx, tr.ny, tr.nz, true);
      game.audio?.play('bullet_metal', { x, y, z, volume: 0.8 });
      game.vehicles.damage(tr.obj, 9, x, y, z);
    } else if (tr.kind === 'bot') {
      game.bots.hit(tr.obj, x, y, z, dx, dy, dz, 'bullet');
    } else if (tr.kind === 'prop') {
      fx.bulletImpact(x, y, z, -dx, 0.3, -dz, true);
      game.props.hit(tr.obj, x, y, z);
    }
  }

  updateRockets(dt) {
    const game = this.game, fx = game.fx;
    const tr = (this._tr2 = this._tr2 || {});
    for (const rk of this.rockets) {
      if (!rk.active) continue;
      rk.life -= dt;
      const sp = rk.vel.length();
      // accelerate
      const ns = Math.min(150, sp + 190 * dt);
      rk.vel.multiplyScalar(ns / sp);
      const dx = rk.vel.x / ns, dy = rk.vel.y / ns, dz = rk.vel.z / ns, step = ns * dt;
      this.trace(rk.pos.x, rk.pos.y, rk.pos.z, dx, dy, dz, step + 0.5, 0, tr);
      if (tr.kind !== 'none' || rk.life <= 0) {
        const t = tr.kind !== 'none' ? tr.t : 0;
        const x = rk.pos.x + dx * t, y = rk.pos.y + dy * t, z = rk.pos.z + dz * t;
        rk.active = false; rk.mesh.visible = false;
        game.explode(x - dx * 0.5, Math.max(y - dy * 0.5, game.destruction.groundAt(x, z) + 0.4), z - dz * 0.5, 12, 18, 1.3, { byPlayer: true });
        continue;
      }
      rk.pos.addScaledVector(rk.vel, dt);
      rk.mesh.position.copy(rk.pos);
      rk.mesh.lookAt(rk.pos.x + dx, rk.pos.y + dy, rk.pos.z + dz);
      // trail
      const n = Math.max(1, Math.round(step / 1.6));
      for (let i = 0; i < n; i++) {
        const k = i / n;
        const x = rk.pos.x - dx * step * k, y = rk.pos.y - dy * step * k, z = rk.pos.z - dz * step * k;
        game.particles.spawn({ x, y, z, vx: rand(-0.6, 0.6), vy: rand(0.1, 1), vz: rand(-0.6, 0.6), life: rand(1.2, 2.4), s0: 0.35, s1: rand(1.6, 2.6), type: (Math.random() * 3) | 0, r: 0.75, g: 0.73, b: 0.7, a: 0.5, lit: 1, drag: 1.5, ty: 0.6, fin: 0.05 });
      }
      game.particles.spawn({ x: rk.pos.x - dx * 0.4, y: rk.pos.y - dy * 0.4, z: rk.pos.z - dz * 0.4, life: 0.09, s0: 1.3, s1: 0.6, type: PT.GLOW, r: 9, g: 5, b: 1.6, a: 1, add: 1, fin: 0.01 });
    }
  }
}
