// Shared shader plumbing: global uniforms, atmospheric height-fog patch, vertex-PBR material, geometry builder.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/** Uniforms shared (by reference) with every material in the game. */
export const GU = {
  uTime: { value: 0 },
  uSunDir: { value: new THREE.Vector3(0, 1, 0) },
  uSunColor: { value: new THREE.Color(1, 0.8, 0.6) },
  uFogSunColor: { value: new THREE.Color(1, 0.6, 0.3) },
  uFogParams: { value: new THREE.Vector4(0.01, 0, 6, 0.97) }, // height falloff, base height, sun lobe power, max opacity
  uNight: { value: 0.4 }, // window lights
  uLamp: { value: 0.5 }, // street lamps / headlights
  uWind: { value: new THREE.Vector3(1, 0, 0.35) },
};

export function applyGlobals(shader) {
  for (const k in GU) shader.uniforms[k] = GU[k];
}

/** Install once, before the first render. */
export function installShaderPatches() {
  THREE.ShaderChunk.fog_pars_vertex = /* glsl */ `
#ifdef USE_FOG
  varying vec3 vFogRel;
#endif`;
  THREE.ShaderChunk.fog_vertex = /* glsl */ `
#ifdef USE_FOG
  vFogRel = mvPosition.xyz * mat3( viewMatrix );
#endif`;
  THREE.ShaderChunk.fog_pars_fragment = /* glsl */ `
#ifdef USE_FOG
  uniform vec3 fogColor;
  varying vec3 vFogRel;
  #ifdef FOG_EXP2
    uniform float fogDensity;
  #else
    uniform float fogNear;
    uniform float fogFar;
  #endif
  uniform vec3 uSunDir;
  uniform vec3 uFogSunColor;
  uniform vec4 uFogParams;
  vec4 mcFog( vec3 rel ) {
    float dist = length( rel );
    vec3 dir = rel / max( dist, 1e-4 );
    #ifdef FOG_EXP2
      float dens = fogDensity;
    #else
      float dens = 1.0 / max( fogFar, 1.0 );
    #endif
    float t = uFogParams.x * dir.y * dist;
    float integ = abs( t ) > 1e-3 ? ( 1.0 - exp( -t ) ) / t : 1.0;
    float od = dens * dist * exp( -uFogParams.x * ( cameraPosition.y - uFogParams.y ) ) * integ;
    float f = min( 1.0 - exp( -od ), uFogParams.w );
    float sunAmt = pow( max( dot( dir, uSunDir ), 0.0 ), uFogParams.z );
    return vec4( mix( fogColor, uFogSunColor, sunAmt ), f );
  }
#endif`;
  THREE.ShaderChunk.fog_fragment = /* glsl */ `
#ifdef USE_FOG
  vec4 mcF = mcFog( vFogRel );
  gl_FragColor.rgb = mix( gl_FragColor.rgb, mcF.rgb, mcF.a );
#endif`;
  THREE.Material.prototype.onBeforeCompile = function (shader) {
    applyGlobals(shader);
  };
}

/** GLSL for custom ShaderMaterials that want the same fog (they must pass a `vFogRel` varying). */
export const FOG_GLSL = /* glsl */ `
uniform vec3 fogColor; uniform float fogDensity;
uniform vec3 uSunDir; uniform vec3 uFogSunColor; uniform vec4 uFogParams;
vec4 mcFog( vec3 rel ) {
  float dist = length( rel );
  vec3 dir = rel / max( dist, 1e-4 );
  float t = uFogParams.x * dir.y * dist;
  float integ = abs( t ) > 1e-3 ? ( 1.0 - exp( -t ) ) / t : 1.0;
  float od = fogDensity * dist * exp( -uFogParams.x * ( cameraPosition.y - uFogParams.y ) ) * integ;
  float f = min( 1.0 - exp( -od ), uFogParams.w );
  float sunAmt = pow( max( dot( dir, uSunDir ), 0.0 ), uFogParams.z );
  return vec4( mix( fogColor, uFogSunColor, sunAmt ), f );
}`;

/** Shared fog uniforms for custom ShaderMaterials (kept in sync by the Environment). */
export const FOG_U = {
  fogColor: { value: new THREE.Color(0.5, 0.5, 0.7) },
  fogDensity: { value: 0.0016 },
};

/** Attach a custom shader hook + cache key to a built-in material. */
export function patchMaterial(mat, key, fn) {
  mat.onBeforeCompile = (shader, renderer) => {
    applyGlobals(shader);
    fn(shader, renderer);
  };
  mat.customProgramCacheKey = () => key;
  return mat;
}

/**
 * Standard PBR material driven entirely by vertex attributes:
 *   color  -> albedo
 *   aPBR   -> (roughness, metalness, emissive)   emissive < 0 = "lamp" (scaled by uLamp), > 0 always on
 * Lets one draw call hold many "materials".
 */
export function makeVPBR(params = {}, key = '') {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, ...params });
  return patchMaterial(m, 'vpbr' + key, (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 aPBR;\nvarying vec3 vPBR;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvPBR = aPBR;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vPBR;\nuniform float uLamp;')
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = clamp( vPBR.x, 0.03, 1.0 );')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = clamp( vPBR.y, 0.0, 1.0 );')
      .replace(
        '#include <emissivemap_fragment>',
        '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * ( vPBR.z >= 0.0 ? vPBR.z : -vPBR.z * uLamp );'
      );
  });
}

const _c = new THREE.Color();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();

/** Paint a geometry with a flat colour + PBR triple (adds `color` and `aPBR` attributes). */
export function paintGeo(geo, color, rough = 0.8, metal = 0, emis = 0) {
  const n = geo.attributes.position.count;
  const col = new Float32Array(n * 3);
  const pbr = new Float32Array(n * 3);
  _c.set(color);
  for (let i = 0; i < n; i++) {
    col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b;
    pbr[i * 3] = rough; pbr[i * 3 + 1] = metal; pbr[i * 3 + 2] = emis;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('aPBR', new THREE.BufferAttribute(pbr, 3));
  return geo;
}

/** Collects painted primitives and merges them into a single non-indexed geometry. */
export class GeoBuilder {
  constructor() {
    this.parts = [];
  }
  /** Add an arbitrary geometry (it is cloned/consumed). `m` is an optional Matrix4. */
  add(geo, m, color = 0xffffff, rough = 0.8, metal = 0, emis = 0) {
    let g = geo.index ? geo.toNonIndexed() : geo.clone();
    if (m) g.applyMatrix4(m);
    if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    if (!g.attributes.normal) g.computeVertexNormals();
    for (const name of Object.keys(g.attributes)) {
      if (name !== 'position' && name !== 'normal' && name !== 'uv') g.deleteAttribute(name);
    }
    paintGeo(g, color, rough, metal, emis);
    this.parts.push(g);
    return this;
  }
  static mat(x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
    _e.set(rx, ry, rz);
    _q.setFromEuler(_e);
    return new THREE.Matrix4().compose(_p.set(x, y, z), _q, _s.set(sx, sy, sz));
  }
  box(w, h, d, x, y, z, color, rough, metal, emis, ry = 0, rx = 0, rz = 0) {
    return this.add(new THREE.BoxGeometry(w, h, d), GeoBuilder.mat(x, y, z, rx, ry, rz), color, rough, metal, emis);
  }
  cyl(rt, rb, h, seg, x, y, z, color, rough, metal, emis, rx = 0, ry = 0, rz = 0) {
    return this.add(new THREE.CylinderGeometry(rt, rb, h, seg), GeoBuilder.mat(x, y, z, rx, ry, rz), color, rough, metal, emis);
  }
  sphere(r, ws, hs, x, y, z, color, rough, metal, emis, sx = 1, sy = 1, sz = 1) {
    return this.add(new THREE.SphereGeometry(r, ws, hs), GeoBuilder.mat(x, y, z, 0, 0, 0, sx, sy, sz), color, rough, metal, emis);
  }
  build() {
    if (!this.parts.length) return new THREE.BufferGeometry();
    const g = mergeGeometries(this.parts, false);
    for (const p of this.parts) p.dispose();
    this.parts.length = 0;
    return g;
  }
}

/** Set an instance matrix from position / yaw / scale without allocations. */
export function setInstance(mesh, i, x, y, z, ry = 0, sx = 1, sy = 1, sz = 1) {
  _e.set(0, ry, 0);
  _q.setFromEuler(_e);
  _m.compose(_p.set(x, y, z), _q, _s.set(sx, sy, sz));
  mesh.setMatrixAt(i, _m);
}
