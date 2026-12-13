// HDR render pipeline: MSAA scene -> depth-tested particles -> composite -> god rays -> bloom -> filmic grade.
import * as THREE from 'three';

export const QUALITY = {
  low: { shadowEvery: 3, label: 'Низкое', maxPixels: 1.4e6, canvasMaxPixels: 2.2e6, msaa: 0, shadow: 2048, shadowSize: 95, partScale: 0.5, godrays: false, particleMul: 0.55, bloomMips: 5 },
  medium: { shadowEvery: 2, label: 'Среднее', maxPixels: 2.4e6, canvasMaxPixels: 4.2e6, msaa: 2, shadow: 4096, shadowSize: 110, partScale: 0.5, godrays: true, particleMul: 0.8, bloomMips: 6 },
  high: { shadowEvery: 1, label: 'Высокое', maxPixels: 4.4e6, canvasMaxPixels: 9.0e6, msaa: 4, shadow: 4096, shadowSize: 125, partScale: 0.5, godrays: true, particleMul: 1.0, bloomMips: 6 },
  ultra: { shadowEvery: 1, label: 'Ультра', maxPixels: 8.6e6, canvasMaxPixels: 12.0e6, msaa: 4, shadow: 4096, shadowSize: 140, partScale: 0.7, godrays: true, particleMul: 1.4, bloomMips: 7 },
};

const FS_VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

function makePass(fragmentShader, uniforms, extra = {}) {
  return new THREE.ShaderMaterial({
    uniforms,
    vertexShader: FS_VERT,
    fragmentShader,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    ...extra,
  });
}

const COMPOSITE_FRAG = /* glsl */ `
uniform sampler2D tScene; uniform sampler2D tPart;
varying vec2 vUv;
void main() {
  vec3 s = texture2D(tScene, vUv).rgb;
  vec4 p = texture2D(tPart, vUv);
  gl_FragColor = vec4(min(s * (1.0 - clamp(p.a, 0.0, 1.0)) + p.rgb, vec3(4000.0)), 1.0);
}`;

const BLOOM_DOWN_FRAG = /* glsl */ `
uniform sampler2D tSrc; uniform vec2 uTexel; uniform float uPrefilter; uniform float uThreshold; uniform float uKnee;
varying vec2 vUv;
vec3 S(float x, float y) { return texture2D(tSrc, vUv + vec2(x, y) * uTexel).rgb; }
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
void main() {
  vec3 a = S(-2.0, 2.0), b = S(0.0, 2.0), c = S(2.0, 2.0);
  vec3 d = S(-2.0, 0.0), e = S(0.0, 0.0), f = S(2.0, 0.0);
  vec3 g = S(-2.0, -2.0), h = S(0.0, -2.0), i = S(2.0, -2.0);
  vec3 j = S(-1.0, 1.0), k = S(1.0, 1.0), l = S(-1.0, -1.0), m = S(1.0, -1.0);
  vec3 col;
  if (uPrefilter > 0.5) {
    vec3 g0 = (a + b + d + e) * 0.25, g1 = (b + c + e + f) * 0.25, g2 = (d + e + g + h) * 0.25, g3 = (e + f + h + i) * 0.25, g4 = (j + k + l + m) * 0.25;
    float w0 = 0.125 / (1.0 + luma(g0)), w1 = 0.125 / (1.0 + luma(g1)), w2 = 0.125 / (1.0 + luma(g2)), w3 = 0.125 / (1.0 + luma(g3)), w4 = 0.5 / (1.0 + luma(g4));
    col = (g0 * w0 + g1 * w1 + g2 * w2 + g3 * w3 + g4 * w4) / (w0 + w1 + w2 + w3 + w4);
    float br = max(col.r, max(col.g, col.b));
    float soft = clamp(br - uThreshold + uKnee, 0.0, 2.0 * uKnee);
    soft = soft * soft / (4.0 * uKnee + 1e-4);
    float contrib = max(soft, br - uThreshold) / max(br, 1e-4);
    col *= contrib;
  } else {
    col = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;
  }
  gl_FragColor = vec4(clamp(col, 0.0, 600.0), 1.0);
}`;

const BLOOM_UP_FRAG = /* glsl */ `
uniform sampler2D tSrc; uniform vec2 uTexel; uniform float uWeight;
varying vec2 vUv;
void main() {
  vec2 d = uTexel;
  vec3 c = texture2D(tSrc, vUv).rgb * 4.0;
  c += (texture2D(tSrc, vUv + vec2(-d.x, 0.0)).rgb + texture2D(tSrc, vUv + vec2(d.x, 0.0)).rgb + texture2D(tSrc, vUv + vec2(0.0, d.y)).rgb + texture2D(tSrc, vUv + vec2(0.0, -d.y)).rgb) * 2.0;
  c += texture2D(tSrc, vUv + vec2(-d.x, d.y)).rgb + texture2D(tSrc, vUv + vec2(d.x, d.y)).rgb + texture2D(tSrc, vUv + vec2(-d.x, -d.y)).rgb + texture2D(tSrc, vUv + vec2(d.x, -d.y)).rgb;
  gl_FragColor = vec4(c * (uWeight / 16.0), 1.0);
}`;

const GOD_MASK_FRAG = /* glsl */ `
uniform sampler2D tDepth; uniform sampler2D tPart; uniform vec2 uSunUV; uniform float uAspect;
varying vec2 vUv;
void main() {
  float d = texture2D(tDepth, vUv).r;
  float sky = step(0.999995, d);
  vec2 dv = vUv - uSunUV; dv.x *= uAspect;
  float r = length(dv);
  float glow = exp(-r * 5.5) * 0.9 + smoothstep(0.075, 0.0, r) * 3.5;
  float pa = clamp(texture2D(tPart, vUv).a, 0.0, 1.0);
  gl_FragColor = vec4(vec3(sky * glow * (1.0 - pa * 0.85)), 1.0);
}`;

const GOD_BLUR_FRAG = /* glsl */ `
uniform sampler2D tSrc; uniform vec2 uSunUV; uniform float uStep; uniform float uDecay; uniform float uJitter;
varying vec2 vUv;
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  vec2 delta = (uSunUV - vUv) * uStep;
  vec2 uv = vUv + delta * hash(gl_FragCoord.xy) * uJitter;
  float sum = 0.0, w = 1.0, tw = 0.0;
  for (int i = 0; i < 14; i++) {
    sum += texture2D(tSrc, uv).r * w; tw += w; w *= uDecay; uv += delta;
  }
  gl_FragColor = vec4(vec3(sum / tw), 1.0);
}`;

const FINAL_FRAG = /* glsl */ `
uniform sampler2D tComp; uniform sampler2D tBloom; uniform sampler2D tGod;
uniform float uAspect; uniform float uTime;
uniform float uExposure; uniform float uBloom; uniform float uGod; uniform vec3 uGodColor;
uniform float uVignette; uniform float uGrain; uniform float uCA; uniform float uSaturation; uniform float uContrast;
uniform float uFlash; uniform vec3 uFlashColor; uniform float uRadial; uniform float uDesat; uniform float uFade;
uniform vec3 uShadowTint; uniform vec3 uHighTint; uniform float uLetterbox;
uniform vec4 uWave[4];
varying vec2 vUv;

float hash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }

vec3 RRTAndODTFit(vec3 v) { vec3 a = v * (v + 0.0245786) - 0.000090537; vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081; return a / b; }
vec3 ACESFilmic(vec3 color) {
  const mat3 inM = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);
  const mat3 outM = mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);
  color = inM * color; color = RRTAndODTFit(color); color = outM * color;
  return clamp(color, 0.0, 1.0);
}

vec2 distort(vec2 uv) {
  for (int i = 0; i < 4; i++) {
    vec4 w = uWave[i];
    if (w.w > 0.00005) {
      vec2 d = uv - w.xy; d.x *= uAspect;
      float r = length(d);
      float th = 0.03 + w.z * 0.16;
      float x = (r - w.z) / th;
      float amt = exp(-x * x) * w.w;
      vec2 dir = d / max(r, 1e-4); dir.x /= uAspect;
      uv -= dir * amt;
    }
  }
  return uv;
}

void main() {
  vec2 uv = distort(vUv);
  vec2 c = uv - 0.5;
  float r2 = dot(c, c);
  vec2 ca = c * r2 * uCA;
  vec3 col;
  if (uRadial > 0.002) {
    vec3 acc = vec3(0.0);
    for (int i = 0; i < 8; i++) {
      float t = float(i) / 7.0;
      vec2 suv = uv - c * (uRadial * t * 0.14);
      acc += vec3(texture2D(tComp, suv + ca).r, texture2D(tComp, suv).g, texture2D(tComp, suv - ca).b);
    }
    col = acc * 0.125;
  } else {
    col = vec3(texture2D(tComp, uv + ca).r, texture2D(tComp, uv).g, texture2D(tComp, uv - ca).b);
  }
  col += texture2D(tBloom, uv).rgb * uBloom;
  col += texture2D(tGod, uv).r * uGodColor * uGod;
  col *= uExposure;
  col += uFlashColor * uFlash;
  col = ACESFilmic(col);

  float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = mix(vec3(l), col, uSaturation * (1.0 - uDesat));
  col = (col - 0.5) * uContrast + 0.5;
  col += uShadowTint * (1.0 - smoothstep(0.0, 0.5, l)) + uHighTint * smoothstep(0.5, 1.0, l);
  col = max(col, 0.0);

  float vig = 1.0 - uVignette * smoothstep(0.12, 1.05, r2 * 2.4);
  col *= vig;
  col = pow(col, vec3(1.0 / 2.2));
  float n = hash(gl_FragCoord.xy + fract(uTime * 7.31) * 913.0) - 0.5;
  col += n * uGrain * (1.0 - l * 0.6);
  // cinematic bars (photo / kill-cam)
  float bar = step(uLetterbox, vUv.y) * step(uLetterbox, 1.0 - vUv.y);
  col *= mix(1.0, bar, step(0.0001, uLetterbox));
  gl_FragColor = vec4(col * uFade, 1.0);
}`;

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();

export class Renderer {
  constructor(canvas, qualityName = 'high') {
    this.canvas = canvas;
    const r = (this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      alpha: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    }));
    r.setPixelRatio(1);
    r.autoClear = false;
    r.info.autoReset = false;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.toneMapping = THREE.NoToneMapping;
    r.outputColorSpace = THREE.LinearSRGBColorSpace; // the final pass encodes to sRGB itself

    const gl = r.getContext();
    this.gpuName = 'unknown';
    try {
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      if (dbg) this.gpuName = gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || 'unknown';
    } catch (e) { /* ignore */ }

    this.qualityName = qualityName;
    this.q = QUALITY[qualityName];
    this.renderScale = 1; // dynamic resolution factor
    this.width = 2; this.height = 2; // internal resolution

    // fullscreen triangle
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 2, 0, 0, 2]), 2));
    this.fsMesh = new THREE.Mesh(geo, null);
    this.fsMesh.frustumCulled = false;
    this.fsScene = new THREE.Scene();
    this.fsScene.add(this.fsMesh);
    this.fsCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    // uniforms the particle shader needs for its manual depth test
    this.depthUniforms = {
      tDepth: { value: null },
      uDepthRes: { value: new THREE.Vector2(1, 1) },
      uNearFar: { value: new THREE.Vector2(0.3, 6000) },
    };

    this.matComposite = makePass(COMPOSITE_FRAG, { tScene: { value: null }, tPart: { value: null } });
    this.matDown = makePass(BLOOM_DOWN_FRAG, {
      tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uPrefilter: { value: 0 }, uThreshold: { value: 1.0 }, uKnee: { value: 0.6 },
    });
    this.matUp = makePass(BLOOM_UP_FRAG, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uWeight: { value: 1 } }, {
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, transparent: true,
    });
    this.matGodMask = makePass(GOD_MASK_FRAG, { tDepth: { value: null }, tPart: { value: null }, uSunUV: { value: new THREE.Vector2() }, uAspect: { value: 1 } });
    this.matGodBlur = makePass(GOD_BLUR_FRAG, { tSrc: { value: null }, uSunUV: { value: new THREE.Vector2() }, uStep: { value: 0.06 }, uDecay: { value: 0.95 }, uJitter: { value: 1 } });
    this.final = {
      tComp: { value: null }, tBloom: { value: null }, tGod: { value: null },
      uAspect: { value: 1 }, uTime: { value: 0 },
      uExposure: { value: 1 }, uBloom: { value: 0.12 }, uGod: { value: 0.6 }, uGodColor: { value: new THREE.Color(1, 0.7, 0.4) },
      uVignette: { value: 0.32 }, uGrain: { value: 0.035 }, uCA: { value: 0.012 }, uSaturation: { value: 1.08 }, uContrast: { value: 1.06 },
      uFlash: { value: 0 }, uFlashColor: { value: new THREE.Color(1, 0.95, 0.85) }, uRadial: { value: 0 }, uDesat: { value: 0 }, uFade: { value: 1 },
      uShadowTint: { value: new THREE.Vector3(-0.004, 0.004, 0.014) }, uHighTint: { value: new THREE.Vector3(0.016, 0.006, -0.012) },
      uLetterbox: { value: 0 },
      uWave: { value: [new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4()] },
    };
    this.matFinal = makePass(FINAL_FRAG, this.final);

    this.waves = []; // { pos, t, dur, maxR, strength }
    this.flash = 0; this.radial = 0; this.radialTarget = 0; this.desat = 0; this.letterbox = 0; this.letterboxTarget = 0;
    this.sunUV = new THREE.Vector2(0.5, 0.5);
    this.sunVis = 0;
    this.godStrength = 0.6;
    this.bloomStrength = 0.12;
    this.exposure = 1;
    this.targets = null;
    this.resize();
  }

  setQuality(name) {
    if (!QUALITY[name]) return;
    this.qualityName = name;
    this.q = QUALITY[name];
    this.resize(true);
  }

  setRenderScale(s) {
    s = Math.max(0.5, Math.min(1, s));
    if (Math.abs(s - this.renderScale) < 0.01) return;
    this.renderScale = s;
    this.resize(true);
  }

  resize(force = false) {
    const cssW = Math.max(2, this.canvas.clientWidth || window.innerWidth);
    const cssH = Math.max(2, this.canvas.clientHeight || window.innerHeight);
    const dpr = window.devicePixelRatio || 1;
    // canvas backbuffer
    let cw = cssW * dpr, ch = cssH * dpr;
    const cpx = cw * ch;
    if (cpx > this.q.canvasMaxPixels) { const k = Math.sqrt(this.q.canvasMaxPixels / cpx); cw *= k; ch *= k; }
    cw = Math.max(2, Math.round(cw)); ch = Math.max(2, Math.round(ch));
    // internal HDR resolution
    let w = cw * this.renderScale, h = ch * this.renderScale;
    const px = w * h;
    if (px > this.q.maxPixels) { const k = Math.sqrt(this.q.maxPixels / px); w *= k; h *= k; }
    w = Math.max(2, Math.round(w / 2) * 2); h = Math.max(2, Math.round(h / 2) * 2);
    if (!force && cw === this.canvasW && ch === this.canvasH && w === this.width && h === this.height) return;
    this.canvasW = cw; this.canvasH = ch;
    this.width = w; this.height = h;
    this.aspect = cssW / cssH;
    this.renderer.setSize(cw, ch, false);
    this.allocTargets();
  }

  allocTargets() {
    if (this.targets) {
      for (const t of this.targets.all) t.dispose();
      if (this.targets.depth) this.targets.depth.dispose();
    }
    const w = this.width, h = this.height, q = this.q;
    const hdr = (ww, hh, opts = {}) => new THREE.WebGLRenderTarget(Math.max(1, ww), Math.max(1, hh), {
      type: THREE.HalfFloatType, format: THREE.RGBAFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
      generateMipmaps: false, depthBuffer: false, stencilBuffer: false, ...opts,
    });
    const depth = new THREE.DepthTexture(w, h);
    depth.type = THREE.UnsignedIntType;
    depth.minFilter = depth.magFilter = THREE.NearestFilter;
    const scene = hdr(w, h, { depthBuffer: true, depthTexture: depth, samples: q.msaa });
    const pw = Math.round(w * q.partScale), ph = Math.round(h * q.partScale);
    const part = hdr(pw, ph);
    const comp = hdr(w, h);
    const mips = [];
    let mw = w >> 1, mh = h >> 1;
    for (let i = 0; i < q.bloomMips && mw > 4 && mh > 4; i++) { mips.push(hdr(mw, mh)); mw >>= 1; mh >>= 1; }
    const gw = Math.round(w / 4), gh = Math.round(h / 4);
    const ldr = (ww, hh) => new THREE.WebGLRenderTarget(Math.max(1, ww), Math.max(1, hh), {
      type: THREE.UnsignedByteType, format: THREE.RGBAFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false, stencilBuffer: false,
    });
    const godA = ldr(gw, gh), godB = ldr(gw, gh);
    this.targets = { scene, part, comp, mips, godA, godB, depth, all: [scene, part, comp, ...mips, godA, godB] };
    this.depthUniforms.tDepth.value = depth;
    this.depthUniforms.uDepthRes.value.set(pw, ph);
  }

  blit(material, target) {
    this.fsMesh.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.fsScene, this.fsCam);
  }

  /** Screen-space refraction ring that follows a world-space explosion. */
  addShockwave(pos, maxR = 60, dur = 1.2, strength = 0.035) {
    if (this.waves.length >= 4) this.waves.shift();
    this.waves.push({ pos: pos.clone(), t: 0, dur, maxR, strength });
  }

  update(dt, realDt) {
    for (let i = this.waves.length - 1; i >= 0; i--) {
      const w = this.waves[i];
      w.t += dt;
      if (w.t >= w.dur) this.waves.splice(i, 1);
    }
    this.flash = Math.max(0, this.flash - realDt * 2.6 * Math.max(0.35, this.flash));
    this.radial += (this.radialTarget - this.radial) * Math.min(1, realDt * 6);
    this.radialTarget = Math.max(0, this.radialTarget - realDt * 1.6);
    this.letterbox += (this.letterboxTarget - this.letterbox) * Math.min(1, realDt * 5);
  }

  render(scene, particleScene, camera, time) {
    const r = this.renderer, T = this.targets, f = this.final;
    r.info.reset();
    this.depthUniforms.uNearFar.value.set(camera.near, camera.far);

    // 1. main scene (shadow maps render inside this call)
    r.setRenderTarget(T.scene);
    r.setClearColor(0x000000, 1);
    r.clear(true, true, false);
    r.render(scene, camera);

    // 2. particles, depth-tested in the shader against the resolved scene depth
    r.setRenderTarget(T.part);
    r.setClearColor(0x000000, 0);
    r.clear(true, false, false);
    if (particleScene) r.render(particleScene, camera);

    // 3. composite
    this.matComposite.uniforms.tScene.value = T.scene.texture;
    this.matComposite.uniforms.tPart.value = T.part.texture;
    this.blit(this.matComposite, T.comp);

    // 4. god rays
    let god = 0;
    if (this.q.godrays && this.godStrength > 0.001 && this.sunVis > 0.001) {
      const m = this.matGodMask.uniforms;
      m.tDepth.value = T.depth; m.tPart.value = T.part.texture; m.uSunUV.value.copy(this.sunUV); m.uAspect.value = this.aspect;
      this.blit(this.matGodMask, T.godA);
      const b = this.matGodBlur.uniforms;
      b.uSunUV.value.copy(this.sunUV);
      b.tSrc.value = T.godA.texture; b.uStep.value = 0.9 / 14; b.uDecay.value = 0.955; b.uJitter.value = 1;
      this.blit(this.matGodBlur, T.godB);
      b.tSrc.value = T.godB.texture; b.uStep.value = 0.9 / (14 * 14); b.uDecay.value = 1.0; b.uJitter.value = 1;
      this.blit(this.matGodBlur, T.godA);
      god = this.godStrength * this.sunVis;
    }

    // 5. bloom (13-tap downsample chain, tent upsample)
    const d = this.matDown.uniforms;
    let src = T.comp;
    for (let i = 0; i < T.mips.length; i++) {
      d.tSrc.value = src.texture; d.uTexel.value.set(1 / src.width, 1 / src.height); d.uPrefilter.value = i === 0 ? 1 : 0;
      this.blit(this.matDown, T.mips[i]);
      src = T.mips[i];
    }
    const u = this.matUp.uniforms;
    for (let i = T.mips.length - 1; i > 0; i--) {
      u.tSrc.value = T.mips[i].texture; u.uTexel.value.set(1 / T.mips[i].width, 1 / T.mips[i].height); u.uWeight.value = 1.0;
      this.blit(this.matUp, T.mips[i - 1]);
    }

    // 6. final grade to the screen
    f.tComp.value = T.comp.texture; f.tBloom.value = T.mips[0].texture; f.tGod.value = T.godA.texture;
    f.uAspect.value = this.aspect; f.uTime.value = time;
    f.uExposure.value = this.exposure; f.uBloom.value = this.bloomStrength / Math.max(1, T.mips.length * 0.5);
    f.uGod.value = god; f.uFlash.value = this.flash; f.uRadial.value = this.radial; f.uDesat.value = this.desat;
    f.uLetterbox.value = this.letterbox;
    const tanHalf = Math.tan((camera.fov * Math.PI) / 360);
    for (let i = 0; i < 4; i++) {
      const w = this.waves[i], v4 = f.uWave.value[i];
      if (!w) { v4.set(0, 0, 0, 0); continue; }
      _v.copy(w.pos).project(camera);
      const dist = _v2.copy(w.pos).sub(camera.position).length();
      const k = w.t / w.dur;
      const ek = 1 - Math.pow(1 - k, 2.2);
      const rad = (w.maxR * ek) / Math.max(1, 2 * dist * tanHalf);
      const behind = _v.z > 1 ? 0 : 1;
      v4.set(_v.x * 0.5 + 0.5, _v.y * 0.5 + 0.5, rad, w.strength * (1 - k) * (1 - k) * behind);
    }
    this.blit(this.matFinal, null);
  }

  /** Called by the environment each frame so god rays know where the sun is on screen. */
  setSun(camera, sunDir, strength) {
    _v.copy(camera.position).addScaledVector(sunDir, 1000).project(camera);
    camera.getWorldDirection(_v2);
    const facing = _v2.dot(sunDir);
    this.sunUV.set(_v.x * 0.5 + 0.5, _v.y * 0.5 + 0.5);
    const off = Math.max(Math.abs(_v.x), Math.abs(_v.y));
    this.sunVis = facing > 0 ? Math.max(0, Math.min(1, (facing - 0.05) * 3)) * Math.max(0, Math.min(1, 2.2 - off)) : 0;
    this.godStrength = strength;
  }
}
