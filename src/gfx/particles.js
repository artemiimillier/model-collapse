// Stateless GPU particle system: one instanced draw call, analytic motion in the vertex shader,
// manual soft depth test against the scene depth, premultiplied output (alpha + additive in one pass).
import * as THREE from 'three';
import { GU, FOG_GLSL, FOG_U } from './materials.js';
import { makeCanvas, canvasTex } from './textures.js';
import { RNG } from '../core/utils.js';

export const PT = {
  SMOKE_A: 0, SMOKE_B: 1, SMOKE_C: 2, FIRE: 3, SPARK: 4, FLARE: 5, SHARD: 6, RING: 7,
  GLYPH_A: 8, GLYPH_B: 9, GLYPH_C: 10, GLYPH_D: 11, STAR: 12, STREAK: 13, MUZZLE: 14, GLOW: 15,
};

function makeAtlas() {
  const C = 512, c = makeCanvas(C * 4, C * 4), g = c.getContext('2d');
  const rng = new RNG(424242);
  const cell = (i) => [(i % 4) * C, Math.floor(i / 4) * C];
  const blob = (x, y, r, a, col = '255,255,255') => {
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, `rgba(${col},${a})`); gr.addColorStop(0.55, `rgba(${col},${a * 0.5})`); gr.addColorStop(1, `rgba(${col},0)`);
    g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
  };
  const clipCell = (i, fn) => {
    const [x, y] = cell(i);
    g.save(); g.beginPath(); g.rect(x, y, C, C); g.clip(); g.translate(x, y); fn(); g.restore();
  };
  // billowy smoke puffs (R = shading, A = density)
  for (let s = 0; s < 3; s++) clipCell(s, () => {
    for (let i = 0; i < 70; i++) {
      const a = rng.range(0, Math.PI * 2), d = Math.pow(rng.next(), 0.7) * C * 0.27;
      blob(C / 2 + Math.cos(a) * d, C / 2 + Math.sin(a) * d, rng.range(C * 0.07, C * 0.2), rng.range(0.1, 0.24));
    }
    // dark crevices for a cauliflower look
    g.globalCompositeOperation = 'source-atop';
    for (let i = 0; i < 46; i++) {
      const a = rng.range(0, Math.PI * 2), d = rng.next() * C * 0.3;
      blob(C / 2 + Math.cos(a) * d, C / 2 + Math.sin(a) * d + C * 0.03, rng.range(C * 0.03, C * 0.09), rng.range(0.08, 0.2), '70,70,70');
    }
    for (let i = 0; i < 30; i++) {
      const a = rng.range(0, Math.PI * 2), d = rng.next() * C * 0.28;
      blob(C / 2 + Math.cos(a) * d, C / 2 + Math.sin(a) * d - C * 0.03, rng.range(C * 0.03, C * 0.08), rng.range(0.1, 0.22), '255,255,255');
    }
    g.globalCompositeOperation = 'source-over';
  });
  // fire blob
  clipCell(3, () => {
    for (let i = 0; i < 40; i++) {
      const a = rng.range(0, Math.PI * 2), d = Math.pow(rng.next(), 0.8) * C * 0.22;
      blob(C / 2 + Math.cos(a) * d, C / 2 + Math.sin(a) * d, rng.range(C * 0.06, C * 0.2), rng.range(0.14, 0.3));
    }
    blob(C / 2, C / 2, C * 0.26, 0.6);
  });
  // spark dot
  clipCell(4, () => { blob(C / 2, C / 2, C * 0.46, 1); blob(C / 2, C / 2, C * 0.2, 1); });
  // flare with rays
  clipCell(5, () => {
    blob(C / 2, C / 2, C * 0.48, 0.5); blob(C / 2, C / 2, C * 0.14, 1);
    g.translate(C / 2, C / 2);
    for (let i = 0; i < 6; i++) {
      g.rotate(Math.PI / 6 + rng.range(-0.1, 0.1));
      const gr = g.createLinearGradient(-C * 0.48, 0, C * 0.48, 0);
      gr.addColorStop(0, 'rgba(255,255,255,0)'); gr.addColorStop(0.5, 'rgba(255,255,255,0.8)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr; g.fillRect(-C * 0.48, -2.5, C * 0.96, 5);
    }
  });
  // shard (hard edged rubble piece)
  clipCell(6, () => {
    g.fillStyle = '#fff'; g.beginPath();
    const n = 6;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2, r = C * rng.range(0.22, 0.44);
      const x = C / 2 + Math.cos(a) * r, y = C / 2 + Math.sin(a) * r;
      if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
    }
    g.closePath(); g.fill();
    g.globalCompositeOperation = 'source-atop';
    for (let i = 0; i < 12; i++) blob(rng.range(C * 0.2, C * 0.8), rng.range(C * 0.2, C * 0.8), C * 0.12, 0.25, '90,90,90');
    g.globalCompositeOperation = 'source-over';
  });
  // ring
  clipCell(7, () => {
    const gr = g.createRadialGradient(C / 2, C / 2, C * 0.3, C / 2, C / 2, C * 0.49);
    gr.addColorStop(0, 'rgba(255,255,255,0)'); gr.addColorStop(0.72, 'rgba(255,255,255,0.95)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.fillRect(0, 0, C, C);
  });
  // code glyphs (Claude)
  const glyphs = ['{ }', '</>', ';', '>_'];
  for (let i = 0; i < 4; i++) clipCell(8 + i, () => {
    g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = `900 ${i === 2 ? 380 : 250}px Consolas, "Courier New", monospace`;
    g.fillText(glyphs[i], C / 2, C / 2 + (i === 2 ? -40 : 10));
  });
  // 4-point sparkle star (Gemini)
  clipCell(12, () => {
    g.fillStyle = '#fff'; g.beginPath();
    const R = C * 0.47, r = C * 0.07;
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 - Math.PI / 2, rad = i % 2 === 0 ? R : r;
      const x = C / 2 + Math.cos(a) * rad, y = C / 2 + Math.sin(a) * rad;
      if (i === 0) g.moveTo(x, y); else g.quadraticCurveTo(C / 2 + Math.cos(a - Math.PI / 8) * r * 0.6, C / 2 + Math.sin(a - Math.PI / 8) * r * 0.6, x, y);
    }
    g.closePath(); g.fill();
    blob(C / 2, C / 2, C * 0.3, 0.6);
  });
  // streak
  clipCell(13, () => {
    g.translate(C / 2, C / 2); g.scale(0.16, 1);
    blob(0, 0, C * 0.49, 1); blob(0, 0, C * 0.3, 1);
  });
  // muzzle flash
  clipCell(14, () => {
    g.translate(C / 2, C / 2);
    blob(0, 0, C * 0.3, 1);
    g.fillStyle = 'rgba(255,255,255,0.9)';
    for (let i = 0; i < 7; i++) {
      g.rotate(rng.range(0.6, 1.2));
      g.beginPath(); g.moveTo(-C * 0.035, 0); g.lineTo(0, -C * rng.range(0.25, 0.48)); g.lineTo(C * 0.035, 0); g.closePath(); g.fill();
    }
  });
  // soft glow
  clipCell(15, () => { blob(C / 2, C / 2, C * 0.5, 0.9); });
  const t = canvasTex(c, { srgb: false, aniso: 2 });
  return t;
}

const VERT = /* glsl */ `
attribute vec2 corner;
attribute vec4 aP0T; attribute vec4 aV0L; attribute vec4 aAcc; attribute vec4 aSz; attribute vec4 aC0; attribute vec4 aC1; attribute vec4 aMisc;
uniform float uTime;
varying vec2 vUv; varying vec4 vColor; varying vec4 vInfo; varying vec3 vFogRel; varying vec2 vQuad;
void main() {
  float age = uTime - aP0T.w;
  float life = aV0L.w;
  if (age < 0.0 || age >= life || life <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float k = age / life;
  float drag = max(aAcc.w, 0.02);
  float ex = exp(-drag * age);
  vec3 vt = aAcc.xyz;
  vec3 pos = aP0T.xyz + (aV0L.xyz - vt) * ((1.0 - ex) / drag) + vt * age;
  float size = mix(aSz.x, aSz.y, 1.0 - (1.0 - k) * (1.0 - k));
  vec4 mv = viewMatrix * vec4(pos, 1.0);
  float stretch = aMisc.z;
  vec2 offs;
  if (stretch > 0.0) {
    vec3 vel = (aV0L.xyz - vt) * ex + vt;
    vec3 vv = (viewMatrix * vec4(vel, 0.0)).xyz;
    float sp = length(vv.xy);
    vec2 dir = sp > 1e-4 ? vv.xy / sp : vec2(0.0, 1.0);
    float len = size + stretch * length(vel);
    offs = dir * corner.y * len + vec2(-dir.y, dir.x) * corner.x * size;
  } else {
    float rot = aSz.z + aSz.w * age;
    float cs = cos(rot), sn = sin(rot);
    offs = vec2(corner.x * cs - corner.y * sn, corner.x * sn + corner.y * cs) * size;
  }
  mv.xy += offs;
  gl_Position = projectionMatrix * mv;
  float type = floor(aC1.w + 0.5);
  vec2 cell = vec2(mod(type, 4.0), floor(type / 4.0));
  vUv = vec2((cell.x + corner.x + 0.5) / 4.0, 1.0 - (cell.y + 0.5 - corner.y) / 4.0);
  vQuad = corner * 2.0;
  float fin = aMisc.w;
  float a = aC0.a * smoothstep(0.0, max(fin, 0.0005), k) * (1.0 - smoothstep(0.6, 1.0, k));
  vColor = vec4(mix(aC0.rgb, aC1.rgb, k), a);
  vInfo = vec4(aMisc.x, aMisc.y, k, -mv.z);
  vFogRel = mv.xyz * mat3(viewMatrix);
}`;

const FRAG = /* glsl */ `
uniform sampler2D tAtlas; uniform sampler2D tDepth; uniform vec2 uDepthRes; uniform vec2 uNearFar;
uniform vec3 uSunDirView; uniform vec3 uSunCol; uniform vec3 uAmbCol;
varying vec2 vUv; varying vec4 vColor; varying vec4 vInfo; varying vec3 vFogRel; varying vec2 vQuad;
${FOG_GLSL}
void main() {
  vec4 tex = texture2D(tAtlas, vUv);
  float additive = vInfo.x, lit = vInfo.y, k = vInfo.z;
  float a = tex.a;
  float er = k * k * 0.7 * lit;
  a = smoothstep(er, er + 0.32, a) * vColor.a;
  float d = texture2D(tDepth, gl_FragCoord.xy / uDepthRes).r;
  float sceneZ = (uNearFar.x * uNearFar.y) / (uNearFar.y - d * (uNearFar.y - uNearFar.x));
  float diff = sceneZ - vInfo.w;
  if (diff <= 0.0) discard;
  a *= clamp(diff / (0.25 + 1.5 * lit), 0.0, 1.0);
  a *= smoothstep(0.4, 2.2 + 3.0 * lit, vInfo.w);
  if (a < 0.004) discard;
  vec3 col = vColor.rgb;
  if (lit > 0.01) {
    vec3 n = normalize(vec3(vQuad, 0.8));
    float ndl = dot(n, uSunDirView) * 0.5 + 0.5;
    vec3 light = uAmbCol + uSunCol * (0.12 + 0.88 * ndl * ndl);
    col = mix(col, col * light * (0.55 + 0.45 * tex.r), lit);
  } else {
    col *= 0.6 + 0.4 * tex.r;
  }
  vec4 fg = mcFog(vFogRel);
  col = mix(col, mix(fg.rgb, vec3(0.0), additive), fg.a);
  gl_FragColor = vec4(col * a, a * (1.0 - additive));
}`;

const _v = new THREE.Vector3();

export class Particles {
  constructor(game, capacity = 20000) {
    this.game = game;
    this.cap = capacity;
    this.next = 0;
    this.dirtyMin = 1e9; this.dirtyMax = -1; this.wrapped = false;
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), 3));
    g.setAttribute('corner', new THREE.BufferAttribute(new Float32Array([-0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5, 0.5]), 2));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    const mk = (name) => {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
      a.setUsage(THREE.DynamicDrawUsage);
      g.setAttribute(name, a);
      return a.array;
    };
    this.aP0T = mk('aP0T'); this.aV0L = mk('aV0L'); this.aAcc = mk('aAcc'); this.aSz = mk('aSz'); this.aC0 = mk('aC0'); this.aC1 = mk('aC1'); this.aMisc = mk('aMisc');
    g.instanceCount = capacity;
    this.geo = g;
    this.uniforms = {
      tAtlas: { value: makeAtlas() },
      uTime: GU.uTime,
      ...game.gfx.depthUniforms,
      uSunDirView: { value: new THREE.Vector3() }, uSunCol: { value: new THREE.Color() }, uAmbCol: { value: new THREE.Color() },
      fogColor: FOG_U.fogColor, fogDensity: FOG_U.fogDensity,
      uSunDir: GU.uSunDir, uFogSunColor: GU.uFogSunColor, uFogParams: GU.uFogParams,
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms, vertexShader: VERT, fragmentShader: FRAG,
      depthTest: false, depthWrite: false, transparent: true,
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    });
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.frustumCulled = false;
    game.particleScene.add(this.mesh);
    this.mul = game.gfx.q.particleMul;
    // reusable spawn descriptor
    this.o = {};
  }

  /**
   * Spawn one particle. All fields optional except position.
   * { x,y,z, vx,vy,vz, life, s0,s1, type, r,g,b,a, r1,g1,b1, add, lit, drag, tx,ty,tz, rot, rotv, stretch, fin }
   * (tx,ty,tz) is the terminal velocity the particle relaxes to (gravity / buoyancy / wind).
   */
  spawn(o) {
    const i = this.next;
    this.next = (i + 1) % this.cap;
    if (this.next === 0) this.wrapped = true;
    if (i < this.dirtyMin) this.dirtyMin = i;
    if (i > this.dirtyMax) this.dirtyMax = i;
    const j = i * 4, t = GU.uTime.value;
    this.aP0T[j] = o.x; this.aP0T[j + 1] = o.y; this.aP0T[j + 2] = o.z; this.aP0T[j + 3] = t + (o.delay || 0);
    this.aV0L[j] = o.vx || 0; this.aV0L[j + 1] = o.vy || 0; this.aV0L[j + 2] = o.vz || 0; this.aV0L[j + 3] = o.life || 1;
    this.aAcc[j] = o.tx || 0; this.aAcc[j + 1] = o.ty || 0; this.aAcc[j + 2] = o.tz || 0; this.aAcc[j + 3] = o.drag ?? 1;
    const s0 = o.s0 ?? 1;
    this.aSz[j] = s0; this.aSz[j + 1] = o.s1 ?? s0; this.aSz[j + 2] = o.rot ?? Math.random() * 6.283; this.aSz[j + 3] = o.rotv || 0;
    const r = o.r ?? 1, g = o.g ?? 1, b = o.b ?? 1;
    this.aC0[j] = r; this.aC0[j + 1] = g; this.aC0[j + 2] = b; this.aC0[j + 3] = o.a ?? 1;
    this.aC1[j] = o.r1 ?? r; this.aC1[j + 1] = o.g1 ?? g; this.aC1[j + 2] = o.b1 ?? b; this.aC1[j + 3] = o.type || 0;
    this.aMisc[j] = o.add || 0; this.aMisc[j + 1] = o.lit || 0; this.aMisc[j + 2] = o.stretch || 0; this.aMisc[j + 3] = o.fin ?? 0.04;
  }

  update(camera, env) {
    // upload what changed
    if (this.dirtyMax >= this.dirtyMin) {
      const a = this.geo.attributes;
      const full = this.wrapped;
      for (const n of ['aP0T', 'aV0L', 'aAcc', 'aSz', 'aC0', 'aC1', 'aMisc']) {
        const at = a[n];
        at.clearUpdateRanges();
        if (!full) at.addUpdateRange(this.dirtyMin * 4, (this.dirtyMax - this.dirtyMin + 1) * 4);
        at.needsUpdate = true;
      }
      this.dirtyMin = 1e9; this.dirtyMax = -1; this.wrapped = false;
    }
    const u = this.uniforms;
    u.uSunDirView.value.copy(GU.uSunDir.value).transformDirection(camera.matrixWorldInverse);
    const c = env.cur;
    u.uSunCol.value.setRGB(c.sunColor[0] * c.sunInt * 0.42, c.sunColor[1] * c.sunInt * 0.42, c.sunColor[2] * c.sunInt * 0.42);
    const ak = 0.42 * (0.5 + 0.5 * Math.min(1.2, c.hemiInt)) * (0.35 + 0.65 * (1 - c.nightSky));
    u.uAmbCol.value.setRGB((c.hemiSky[0] * 0.45 + c.hemiGround[0] * 0.55) * ak * 2, (c.hemiSky[1] * 0.45 + c.hemiGround[1] * 0.55) * ak * 2, (c.hemiSky[2] * 0.45 + c.hemiGround[2] * 0.55) * ak * 2);
  }
}
