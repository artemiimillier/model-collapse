// Sky, sun/moon light, clouds, image-based lighting, atmospheric fog and time-of-day presets.
import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { GU, FOG_U } from './materials.js';
import { DEG, lerp } from '../core/utils.js';

// All numeric / array fields are interpolated during time-of-day transitions.
export const TOD = {
  sunset: {
    label: 'Золотой час',
    elev: 9.5, azim: -5, skyElev: 9.5,
    turbidity: 5.2, rayleigh: 2.3, mie: 0.0055, mieG: 0.86,
    sunColor: [1.0, 0.58, 0.32], sunInt: 5.2,
    hemiSky: [0.52, 0.60, 0.98], hemiGround: [0.62, 0.44, 0.32], hemiInt: 1.0, envInt: 1.55,
    fogDensity: 0.0010, fogFall: 0.011, fogSunPow: 7.0, fogSunMul: 0.5, fogAwayMul: 0.7,
    exposure: 0.74, bloom: 0.5, god: 0.7, godColor: [1.0, 0.6, 0.3],
    night: 0.55, lamp: 0.75, stars: 0.0, nightSky: 0.0,
    cloudLit: [1.5, 0.74, 0.42], cloudDark: [0.36, 0.28, 0.42], cloudCover: 0.40, cloudGlow: [1.6, 0.7, 0.3],
    ground: [0.2, 0.15, 0.13],
    shadowTint: [-0.004, 0.004, 0.016], highTint: [0.018, 0.006, -0.014], saturation: 1.1, contrast: 1.07,
  },
  day: {
    label: 'День',
    elev: 52, azim: -28, skyElev: 52,
    turbidity: 2.6, rayleigh: 0.9, mie: 0.004, mieG: 0.8,
    sunColor: [1.0, 0.95, 0.86], sunInt: 4.6,
    hemiSky: [0.55, 0.72, 1.0], hemiGround: [0.5, 0.46, 0.4], hemiInt: 0.55, envInt: 1.0,
    fogDensity: 0.00075, fogFall: 0.008, fogSunPow: 8.0, fogSunMul: 0.9, fogAwayMul: 0.9,
    exposure: 0.62, bloom: 0.32, god: 0.25, godColor: [1.0, 0.95, 0.85],
    night: 0.0, lamp: 0.0, stars: 0.0, nightSky: 0.0,
    cloudLit: [1.25, 1.22, 1.2], cloudDark: [0.52, 0.56, 0.66], cloudCover: 0.46, cloudGlow: [0.6, 0.55, 0.5],
    ground: [0.3, 0.29, 0.27],
    shadowTint: [0.0, 0.004, 0.01], highTint: [0.01, 0.006, -0.004], saturation: 1.12, contrast: 1.05,
  },
  night: {
    label: 'Ночь',
    elev: 38, azim: -34, skyElev: -14,
    turbidity: 4.0, rayleigh: 1.2, mie: 0.004, mieG: 0.8,
    sunColor: [0.52, 0.66, 1.0], sunInt: 0.85,
    hemiSky: [0.24, 0.33, 0.66], hemiGround: [0.3, 0.22, 0.22], hemiInt: 0.95, envInt: 0.8,
    fogDensity: 0.0011, fogFall: 0.011, fogSunPow: 6.0, fogSunMul: 1.0, fogAwayMul: 1.0,
    exposure: 1.55, bloom: 0.8, god: 0.12, godColor: [0.55, 0.7, 1.0],
    night: 1.0, lamp: 1.0, stars: 1.0, nightSky: 1.0,
    cloudLit: [0.16, 0.2, 0.34], cloudDark: [0.03, 0.04, 0.08], cloudCover: 0.5, cloudGlow: [0.25, 0.32, 0.5],
    ground: [0.05, 0.045, 0.06],
    shadowTint: [-0.006, 0.0, 0.024], highTint: [0.012, 0.004, -0.004], saturation: 1.15, contrast: 1.1,
  },
};

const CLOUD_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
}`;

const CLOUD_FRAG = /* glsl */ `
varying vec3 vDir;
uniform float uTime; uniform vec3 uSunDir; uniform vec3 uLit; uniform vec3 uDark; uniform vec3 uGlow;
uniform float uCover; uniform float uNightSky;
float hash21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x), mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x), f.y);
}
float fbm(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { s += a * vnoise(p); p = p * 2.03 + vec2(17.1, 3.7); a *= 0.5; } return s; }
float density(vec2 p) {
  float n = fbm(p);
  float n2 = fbm(p * 2.6 + vec2(5.2, 1.3) + n * 1.5);
  return smoothstep(uCover, uCover + 0.33, n * 0.72 + n2 * 0.38);
}
void main() {
  vec3 d = normalize(vDir);
  float up = max(d.y, 0.0);
  // night sky gradient lives here because the analytic sky goes black below the horizon
  vec3 night = mix(vec3(0.030, 0.042, 0.085), vec3(0.004, 0.008, 0.026), pow(up, 0.5)) * uNightSky;
  if (d.y < 0.012) { gl_FragColor = vec4(night, 0.0); return; }
  vec2 p = d.xz / (d.y + 0.11) * 1.35 + uTime * vec2(0.0045, 0.0016);
  float dens = density(p);
  vec2 sdir = normalize(uSunDir.xz + 1e-4) * 0.11;
  float densSun = density(p + sdir);
  float shade = clamp(1.0 - (densSun * 0.9 - dens * 0.25), 0.0, 1.0);
  float sunAmt = pow(max(dot(d, normalize(uSunDir)), 0.0), 5.0);
  vec3 col = mix(uDark, uLit, shade * (0.35 + 0.65 * (1.0 - dens * 0.6)));
  col += uGlow * sunAmt * (1.0 - dens * 0.55);
  float fade = smoothstep(0.012, 0.2, d.y);
  float a = dens * fade * 0.93;
  gl_FragColor = vec4(night * (1.0 - a) + col * a, a);
}`;

const _v = new THREE.Vector3();
const _x = new THREE.Vector3();
const _y = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

export class Environment {
  constructor(game) {
    this.game = game;
    const scene = (this.scene = game.scene);
    const r3 = (this.r3 = game.gfx.renderer);

    this.name = 'sunset';
    this.cur = structuredClone(TOD.sunset);
    this.from = null; this.to = null; this.tT = 1; this.tDur = 4;
    this.envDirty = true; this.envTimer = 0;
    this.sunDir = new THREE.Vector3(0, 1, 0);

    // analytic sky
    this.sky = new Sky();
    this.sky.scale.setScalar(5000);
    this.sky.renderOrder = -100;
    this.sky.frustumCulled = false;
    this.sky.material.fog = false;
    scene.add(this.sky);

    // clouds dome (+ night gradient)
    this.cloudU = {
      uTime: GU.uTime, uSunDir: { value: new THREE.Vector3() },
      uLit: { value: new THREE.Color() }, uDark: { value: new THREE.Color() }, uGlow: { value: new THREE.Color() },
      uCover: { value: 0.4 }, uNightSky: { value: 0 },
    };
    const domeMat = new THREE.ShaderMaterial({
      uniforms: this.cloudU, vertexShader: CLOUD_VERT, fragmentShader: CLOUD_FRAG,
      side: THREE.BackSide, transparent: true, depthWrite: false, depthTest: true, fog: false,
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    });
    const domeGeo = new THREE.SphereGeometry(1, 48, 24, 0, Math.PI * 2, 0, Math.PI * 0.52);
    this.dome = new THREE.Mesh(domeGeo, domeMat);
    this.dome.scale.setScalar(4400);
    this.dome.renderOrder = -50;
    this.dome.frustumCulled = false;
    scene.add(this.dome);

    // stars
    const sp = new Float32Array(1800 * 3);
    for (let i = 0; i < 1800; i++) {
      const u = Math.random() * Math.PI * 2, v = Math.acos(Math.random() * 0.98 + 0.02);
      sp[i * 3] = Math.sin(v) * Math.cos(u) * 4300; sp[i * 3 + 1] = Math.cos(v) * 4300; sp[i * 3 + 2] = Math.sin(v) * Math.sin(u) * 4300;
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(sp, 3));
    this.stars = new THREE.Points(sg, new THREE.PointsMaterial({ color: 0xffffff, size: 2.2, sizeAttenuation: false, transparent: true, opacity: 0, depthWrite: false, fog: false }));
    this.stars.material.color.setRGB(3, 3, 3.4);
    this.stars.frustumCulled = false;
    this.stars.renderOrder = -60;
    scene.add(this.stars);

    // lights
    this.sun = new THREE.DirectionalLight(0xffffff, 4);
    this.sun.castShadow = true;
    const q = game.gfx.q;
    this.sun.shadow.mapSize.set(q.shadow, q.shadow);
    this.shadowSize = q.shadowSize;
    const sc = this.sun.shadow.camera;
    sc.left = -this.shadowSize; sc.right = this.shadowSize; sc.top = this.shadowSize; sc.bottom = -this.shadowSize;
    sc.near = 10; sc.far = 1700;
    sc.updateProjectionMatrix();
    this.sun.shadow.bias = -0.00035;
    this.sun.shadow.normalBias = 0.07;
    this.sun.shadow.radius = 1.6;
    scene.add(this.sun);
    scene.add(this.sun.target);
    this.hemi = new THREE.HemisphereLight(0xffffff, 0xffffff, 0.4);
    scene.add(this.hemi);

    scene.fog = new THREE.FogExp2(0x8090b0, 0.0015);

    // image based lighting
    this.pmrem = new THREE.PMREMGenerator(r3);
    this.envScene = new THREE.Scene();
    this.envSky = new Sky();
    this.envSky.scale.setScalar(5000);
    this.envSky.material = this.envSky.material.clone();
    this.envSky.material.fragmentShader = this.envSky.material.fragmentShader.replace('L0 += ( vSunE * 19000.0 * Fex ) * sundisk;', '');
    this.envSky.material.fog = false;
    this.envScene.add(this.envSky);
    this.envDome = new THREE.Mesh(domeGeo, domeMat);
    this.envDome.scale.setScalar(4400);
    this.envScene.add(this.envDome);
    this.envGroundMat = new THREE.MeshBasicMaterial({ color: 0x332a26, fog: false });
    const eg = new THREE.Mesh(new THREE.CircleGeometry(4800, 24), this.envGroundMat);
    eg.rotation.x = -Math.PI / 2; eg.position.y = -12;
    this.envScene.add(eg);
    this.envRT = null;

    // sky probe (keeps fog + water colours consistent with the sky)
    this.probeRT = new THREE.WebGLRenderTarget(2, 2, { type: THREE.FloatType, format: THREE.RGBAFormat, depthBuffer: false });
    this.probeCam = new THREE.PerspectiveCamera(8, 1, 1, 10000);
    this.probeBuf = new Float32Array(16);
    this.skyHorizonSun = new THREE.Color(); this.skyHorizonAway = new THREE.Color(); this.skyZenith = new THREE.Color();

    this.apply();
    this.refreshEnv();
  }

  setQuality(q) {
    this.sun.shadow.mapSize.set(q.shadow, q.shadow);
    if (this.sun.shadow.map) { this.sun.shadow.map.dispose(); this.sun.shadow.map = null; }
    this.shadowSize = q.shadowSize;
    const sc = this.sun.shadow.camera;
    sc.left = -this.shadowSize; sc.right = this.shadowSize; sc.top = this.shadowSize; sc.bottom = -this.shadowSize;
    sc.updateProjectionMatrix();
  }

  /** Start a transition to another time of day. */
  setTime(name, instant = false) {
    if (!TOD[name]) return;
    this.name = name;
    if (instant) {
      this.cur = structuredClone(TOD[name]);
      this.tT = 1; this.to = null;
      this.apply(); this.refreshEnv();
      return;
    }
    this.from = structuredClone(this.cur);
    this.to = TOD[name];
    this.tT = 0;
  }

  nextTime() {
    const order = ['sunset', 'night', 'day'];
    const n = order[(order.indexOf(this.name) + 1) % order.length];
    this.setTime(n);
    return TOD[n].label;
  }

  apply() {
    const c = this.cur;
    const el = c.elev * DEG, az = c.azim * DEG;
    this.sunDir.set(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)).normalize();
    const sel = c.skyElev * DEG;
    _v.set(Math.sin(az) * Math.cos(sel), Math.sin(sel), Math.cos(az) * Math.cos(sel));
    for (const sky of [this.sky, this.envSky]) {
      const u = sky.material.uniforms;
      u.turbidity.value = c.turbidity; u.rayleigh.value = c.rayleigh; u.mieCoefficient.value = c.mie; u.mieDirectionalG.value = c.mieG;
      u.sunPosition.value.copy(_v);
    }
    this.sun.color.setRGB(c.sunColor[0], c.sunColor[1], c.sunColor[2]);
    this.sun.intensity = c.sunInt;
    this.hemi.color.setRGB(c.hemiSky[0], c.hemiSky[1], c.hemiSky[2]);
    this.hemi.groundColor.setRGB(c.hemiGround[0], c.hemiGround[1], c.hemiGround[2]);
    this.hemi.intensity = c.hemiInt;
    this.scene.environmentIntensity = c.envInt;
    const cu = this.cloudU;
    cu.uSunDir.value.copy(c.skyElev > -3 ? _v : this.sunDir);
    cu.uLit.value.setRGB(c.cloudLit[0], c.cloudLit[1], c.cloudLit[2]);
    cu.uDark.value.setRGB(c.cloudDark[0], c.cloudDark[1], c.cloudDark[2]);
    cu.uGlow.value.setRGB(c.cloudGlow[0], c.cloudGlow[1], c.cloudGlow[2]);
    cu.uCover.value = c.cloudCover; cu.uNightSky.value = c.nightSky;
    this.stars.material.opacity = c.stars;
    this.stars.visible = c.stars > 0.01;
    this.envGroundMat.color.setRGB(c.ground[0], c.ground[1], c.ground[2]);

    GU.uSunDir.value.copy(this.sunDir);
    GU.uSunColor.value.setRGB(c.sunColor[0] * c.sunInt, c.sunColor[1] * c.sunInt, c.sunColor[2] * c.sunInt);
    GU.uNight.value = c.night; GU.uLamp.value = c.lamp;
    GU.uFogParams.value.set(c.fogFall, 0, c.fogSunPow, 0.985);
    this.scene.fog.density = c.fogDensity;
    FOG_U.fogDensity.value = c.fogDensity;

    const g = this.game.gfx;
    g.exposure = c.exposure; g.bloomStrength = c.bloom;
    g.final.uGodColor.value.setRGB(c.godColor[0], c.godColor[1], c.godColor[2]);
    g.final.uShadowTint.value.set(c.shadowTint[0], c.shadowTint[1], c.shadowTint[2]);
    g.final.uHighTint.value.set(c.highTint[0], c.highTint[1], c.highTint[2]);
    g.final.uSaturation.value = c.saturation; g.final.uContrast.value = c.contrast;
    this.envDirty = true;
  }

  probe(dir, out) {
    const r3 = this.r3;
    this.probeCam.position.set(0, 0, 0);
    this.probeCam.lookAt(dir);
    this.probeCam.updateMatrixWorld();
    r3.setRenderTarget(this.probeRT);
    r3.setClearColor(0x000000, 1);
    r3.clear(true, false, false);
    r3.render(this.envScene, this.probeCam);
    r3.readRenderTargetPixels(this.probeRT, 0, 0, 2, 2, this.probeBuf);
    const b = this.probeBuf;
    out.setRGB((b[0] + b[4] + b[8] + b[12]) / 4, (b[1] + b[5] + b[9] + b[13]) / 4, (b[2] + b[6] + b[10] + b[14]) / 4);
    const m = Math.max(out.r, out.g, out.b);
    if (m > 6) out.multiplyScalar(6 / m);
    return out;
  }

  refreshEnv() {
    const c = this.cur, r3 = this.r3;
    const prev = r3.getRenderTarget();
    // fog colours sampled from the sky itself
    const s = this.sunDir;
    const hx = s.x, hz = s.z, hl = Math.hypot(hx, hz) || 1;
    this.probe(_v.set((hx / hl) * 0.985, 0.07, (hz / hl) * 0.985), this.skyHorizonSun);
    this.probe(_v.set((-hx / hl) * 0.995, 0.05, (-hz / hl) * 0.995), this.skyHorizonAway);
    this.probe(_v.set(0.05, 1, 0.05), this.skyZenith);
    const fa = this.scene.fog.color.copy(this.skyHorizonAway).multiplyScalar(c.fogAwayMul);
    if (c.nightSky > 0.01) fa.lerp(new THREE.Color(0.035, 0.045, 0.085), c.nightSky * 0.9);
    FOG_U.fogColor.value.copy(fa);
    GU.uFogSunColor.value.copy(this.skyHorizonSun).multiplyScalar(c.fogSunMul);
    if (c.nightSky > 0.01) GU.uFogSunColor.value.lerp(new THREE.Color(0.05, 0.065, 0.12), c.nightSky * 0.9);
    // prefiltered environment map
    const rt = this.pmrem.fromScene(this.envScene, 0, 1, 10000);
    if (this.envRT) this.envRT.dispose();
    this.envRT = rt;
    this.scene.environment = rt.texture;
    r3.setRenderTarget(prev);
    this.envDirty = false;
  }

  update(dt, realDt, focus, camera) {
    if (this.to) {
      this.tT = Math.min(1, this.tT + realDt / this.tDur);
      const k = this.tT * this.tT * (3 - 2 * this.tT);
      for (const key in this.to) {
        const a = this.from[key], b = this.to[key];
        if (typeof b === 'number') this.cur[key] = lerp(a, b, k);
        else if (Array.isArray(b)) for (let i = 0; i < b.length; i++) this.cur[key][i] = lerp(a[i], b[i], k);
      }
      this.apply();
      this.envTimer += realDt;
      if (this.tT >= 1) { this.to = null; this.refreshEnv(); }
      else if (this.envTimer > 0.3) { this.envTimer = 0; this.refreshEnv(); }
    }

    // sky follows the camera
    this.sky.position.copy(camera.position);
    this.dome.position.set(camera.position.x, -40, camera.position.z);
    this.stars.position.set(camera.position.x, 0, camera.position.z);

    // shadow camera: centred slightly ahead of the view, snapped to shadow texels
    const S = this.shadowSize;
    const texel = (2 * S) / this.sun.shadow.mapSize.x;
    const z = this.sunDir;
    _x.crossVectors(_up, z).normalize();
    _y.crossVectors(z, _x).normalize();
    _v.copy(focus);
    const fx = _v.dot(_x), fy = _v.dot(_y);
    _v.addScaledVector(_x, Math.round(fx / texel) * texel - fx).addScaledVector(_y, Math.round(fy / texel) * texel - fy);
    this.sun.target.position.copy(_v);
    this.sun.position.copy(_v).addScaledVector(z, 800);
    this.sun.target.updateMatrixWorld();

    this.game.gfx.setSun(camera, this.cur.skyElev > -3 ? this.sunDir : this.sunDir, this.cur.god);
  }
}
