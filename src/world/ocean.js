// Ocean around the island + far backdrop (mountains, mainland skyline, bridge).
import * as THREE from 'three';
import { GU, FOG_GLSL, FOG_U, GeoBuilder, makeVPBR } from '../gfx/materials.js';
import { RNG, TAU } from '../core/utils.js';

const VERT = /* glsl */ `
varying vec3 vWorld; varying vec3 vFogRel;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorld = wp.xyz;
  vec4 mv = viewMatrix * wp;
  vFogRel = mv.xyz * mat3(viewMatrix);
  gl_Position = projectionMatrix * mv;
}`;
const FRAG = /* glsl */ `
uniform float uTime; uniform vec3 uSunCol; uniform vec3 uHorSun; uniform vec3 uHorAway; uniform vec3 uZenith; uniform vec3 uDeep; uniform vec3 uShallow;
uniform float uOuter; uniform float uBeach;
varying vec3 vWorld; varying vec3 vFogRel;
${FOG_GLSL}
float h21(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float vn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), f.x), mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), f.x), f.y); }
void wave(vec2 p, vec2 d, float k, float w, float a, inout vec2 g) { g += d * (a * k * cos(dot(d, p) * k + uTime * w)); }
void main() {
  vec2 p = vWorld.xz;
  float dist = length(vFogRel);
  vec2 g = vec2(0.0);
  wave(p, normalize(vec2(0.3, 1.0)), 0.045, 0.55, 0.9, g);
  wave(p, normalize(vec2(-0.5, 0.85)), 0.09, 0.8, 0.42, g);
  wave(p, normalize(vec2(0.8, 0.4)), 0.21, 1.2, 0.17, g);
  wave(p, normalize(vec2(-0.2, -1.0)), 0.47, 1.7, 0.07, g);
  wave(p, normalize(vec2(1.0, -0.3)), 1.1, 2.6, 0.028, g);
  float e = 0.35;
  float n0 = vn(p * 0.9 + uTime * vec2(0.35, 0.22)), nx = vn(p * 0.9 + vec2(e, 0.0) + uTime * vec2(0.35, 0.22)), nz = vn(p * 0.9 + vec2(0.0, e) + uTime * vec2(0.35, 0.22));
  g += vec2(nx - n0, nz - n0) * 0.55;
  g *= mix(1.0, 0.12, smoothstep(60.0, 1400.0, dist));
  vec3 n = normalize(vec3(-g.x, 1.0, -g.y));
  vec3 V = normalize(cameraPosition - vWorld);
  vec3 R = reflect(-V, n);
  R.y = abs(R.y);
  float fres = 0.02 + 0.98 * pow(1.0 - max(dot(n, V), 0.0), 5.0);
  float sa = pow(max(dot(normalize(R.xz + 1e-5), normalize(uSunDir.xz + 1e-5)), 0.0), 3.0);
  vec3 sky = mix(mix(uHorAway, uHorSun, sa), uZenith, pow(max(R.y, 0.0), 0.55));
  float sd = max(dot(R, uSunDir), 0.0);
  vec3 glit = uSunCol * (pow(sd, 1100.0) * 26.0 + pow(sd, 120.0) * 0.5);
  // shallow water hugging the island and the beach
  float dIsl = max(max(abs(vWorld.x) - uOuter, -vWorld.z - uOuter), vWorld.z - uBeach);
  float shallow = 1.0 - smoothstep(0.0, 70.0, dIsl);
  vec3 body = mix(uDeep, uShallow, shallow * 0.8);
  vec3 col = mix(body, sky, fres) + glit;
  // foam at the beach
  float fz = vWorld.z - uBeach;
  float foam = smoothstep(9.0, 0.0, fz + sin(uTime * 0.6 + vWorld.x * 0.05) * 2.5) * step(abs(vWorld.x), uOuter + 60.0);
  foam *= 0.55 + 0.45 * vn(p * 1.6 + uTime * 0.4);
  col = mix(col, vec3(0.85, 0.88, 0.9) * (uHorAway * 0.6 + uSunCol * 0.06 + 0.25), clamp(foam, 0.0, 1.0) * 0.8);
  vec4 fg = mcFog(vFogRel);
  col = mix(col, fg.rgb, fg.a);
  gl_FragColor = vec4(col, 1.0);
}`;

export class Ocean {
  constructor(game) {
    this.game = game;
    const scene = game.scene, city = game.city;
    this.u = {
      uTime: GU.uTime, uSunDir: GU.uSunDir, uFogSunColor: GU.uFogSunColor, uFogParams: GU.uFogParams, fogColor: FOG_U.fogColor, fogDensity: FOG_U.fogDensity,
      uSunCol: { value: new THREE.Color() }, uHorSun: { value: new THREE.Color() }, uHorAway: { value: new THREE.Color() }, uZenith: { value: new THREE.Color() },
      uDeep: { value: new THREE.Color(0.012, 0.045, 0.07) }, uShallow: { value: new THREE.Color(0.03, 0.2, 0.2) },
      uOuter: { value: city.outer }, uBeach: { value: city.beachEnd - 22 },
    };
    const mat = new THREE.ShaderMaterial({ uniforms: this.u, vertexShader: VERT, fragmentShader: FRAG });
    const water = new THREE.Mesh(new THREE.PlaneGeometry(14000, 14000, 1, 1).rotateX(-Math.PI / 2), mat);
    water.position.y = -1.35;
    water.renderOrder = -20;
    scene.add(water);
    this.water = water;
    this.buildBackdrop(scene, city);
  }

  buildBackdrop(scene, city) {
    const rng = new RNG(606);
    // mountains: two ridges, open towards the sunset (south, +z)
    const ridge = (radius, hMax, color, seed) => {
      const r2 = new RNG(seed), pos = [], idx = [];
      const N = 180;
      const ph = [r2.range(0, 6), r2.range(0, 6), r2.range(0, 6), r2.range(0, 6)];
      let v = 0;
      for (let i = 0; i <= N; i++) {
        const a = Math.PI * 0.26 + (i / N) * (TAU - Math.PI * 0.52); // skip +-47deg around +z
        const t = i / N;
        const edge = Math.min(1, Math.min(t, 1 - t) * 7);
        const h = hMax * edge * (0.35 + 0.3 * Math.sin(a * 3 + ph[0]) ** 2 + 0.22 * Math.abs(Math.sin(a * 7.3 + ph[1])) + 0.13 * Math.abs(Math.sin(a * 17.1 + ph[2])) + 0.06 * Math.sin(a * 41 + ph[3]));
        const x = Math.sin(a) * radius, z = Math.cos(a) * radius;
        pos.push(x, -6, z, x * 0.985, Math.max(4, h), z * 0.985);
        if (i < N) { idx.push(v, v + 2, v + 1, v + 1, v + 2, v + 3); }
        v += 2;
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setIndex(idx); g.computeVertexNormals();
      const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color, roughness: 1, metalness: 0, side: THREE.DoubleSide }));
      m.frustumCulled = false;
      scene.add(m);
    };
    ridge(3900, 760, 0x2c2f3d, 11);
    ridge(3000, 430, 0x343846, 23);

    // mainland to the north with a far skyline
    const land = new THREE.Mesh(new THREE.PlaneGeometry(7000, 2400).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x23262b, roughness: 1 }));
    land.position.set(0, 1.0, -city.outer - 760 - 1200);
    scene.add(land);
    const box = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
    const n = 230;
    const sky = new THREE.InstancedMesh(box, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.35, metalness: 0.55 }), n);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), c = new THREE.Color();
    for (let i = 0; i < n; i++) {
      const x = rng.range(-1700, 1700), z = -city.outer - 780 - rng.range(0, 620);
      const core = Math.exp(-((x / 700) ** 2));
      const h = rng.range(22, 80) + core * rng.range(40, 260) * (rng.chance(0.3) ? 1 : 0.5);
      const w = rng.range(24, 60), d = rng.range(24, 60);
      m.compose(new THREE.Vector3(x, 1, z), q, new THREE.Vector3(w, h, d));
      sky.setMatrixAt(i, m);
      const k = rng.range(0.16, 0.4);
      sky.setColorAt(i, c.setRGB(k * rng.range(0.85, 1.05), k, k * rng.range(1.0, 1.25)));
    }
    sky.frustumCulled = false;
    scene.add(sky);

    // cable-stayed bridge from the north shore to the mainland
    const gb = new GeoBuilder();
    const z0 = -city.outer, z1 = -city.outer - 770, len = z0 - z1, zc = (z0 + z1) / 2;
    gb.box(22, 1.6, len, 0, 5.2, zc, 0x55585e, 0.8, 0.1);
    gb.box(22.6, 0.5, len, 0, 6.2, zc, 0x3a3c41, 0.7, 0.2);
    gb.box(24, 6, 46, 0, 2.6, z0 - 20, 0x6a6c70, 0.9, 0); // ramp abutment
    for (const pz of [z0 - 210, z0 - 560]) {
      for (const s of [-1, 1]) {
        gb.box(3.2, 150, 4.2, s * 13.5, 68, pz, 0xb9bcc2, 0.5, 0.3);
        gb.box(4.4, 26, 6, s * 13.5, -6, pz, 0x8a8c90, 0.9, 0);
      }
      gb.box(30, 3, 4, 0, 138, pz, 0xb9bcc2, 0.5, 0.3);
      gb.box(30, 2.4, 4, 0, 96, pz, 0xb9bcc2, 0.5, 0.3);
      // cables
      for (const s of [-1, 1]) for (let k = 1; k <= 9; k++) for (const dir of [-1, 1]) {
        const dz = dir * k * 17, top = 140 - k * 4.5;
        const dy = top - 6.5, L = Math.hypot(dz, dy);
        gb.add(new THREE.CylinderGeometry(0.16, 0.16, L, 5), GeoBuilder.mat(s * 11.6, 6.5 + dy / 2, pz + dz / 2, Math.atan2(dz, dy), 0, 0), 0xe6e8ec, 0.4, 0.5);
      }
      gb.sphere(0.9, 8, 6, 13.5, 144.5, pz, 0xff2a1a, 0.4, 0, 6);
      gb.sphere(0.9, 8, 6, -13.5, 144.5, pz, 0xff2a1a, 0.4, 0, 6);
    }
    // road-closed barrier at the island end
    for (let i = -3; i <= 3; i++) gb.box(2.6, 1.0, 0.7, i * 3, 0.7, z0 + 1.2, i % 2 ? 0xe9e2d0 : 0xd4571c, 0.8, 0);
    const bridge = new THREE.Mesh(gb.build(), makeVPBR({}, 'char'));
    bridge.castShadow = false; bridge.receiveShadow = true; bridge.frustumCulled = false;
    scene.add(bridge);
  }

  update() {
    const env = this.game.env, c = env.cur, u = this.u;
    u.uSunCol.value.setRGB(c.sunColor[0] * c.sunInt, c.sunColor[1] * c.sunInt, c.sunColor[2] * c.sunInt);
    u.uHorSun.value.copy(env.skyHorizonSun).multiplyScalar(0.85);
    u.uHorAway.value.copy(env.skyHorizonAway);
    u.uZenith.value.copy(env.skyZenith);
    if (c.nightSky > 0.01) {
      u.uHorAway.value.lerp(new THREE.Color(0.03, 0.045, 0.09), c.nightSky * 0.9);
      u.uHorSun.value.lerp(new THREE.Color(0.05, 0.07, 0.13), c.nightSky * 0.9);
      u.uZenith.value.lerp(new THREE.Color(0.005, 0.01, 0.03), c.nightSky * 0.9);
    }
    const cam = this.game.camera.position;
    this.water.position.x = Math.round(cam.x / 50) * 50; this.water.position.z = Math.round(cam.z / 50) * 50;
  }
}
