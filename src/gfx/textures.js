// Procedural textures (no image assets anywhere in the game).
import * as THREE from 'three';
import { RNG, lerp, smoothstep } from '../core/utils.js';

/** Periodic (tileable) value noise. */
export function tileNoise(size, cells, rng) {
  const lat = new Float32Array(cells * cells);
  for (let i = 0; i < lat.length; i++) lat[i] = rng.next();
  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const fy = (y / size) * cells;
    const y0 = Math.floor(fy);
    let ty = fy - y0; ty = ty * ty * (3 - 2 * ty);
    const ya = (y0 % cells) * cells, yb = ((y0 + 1) % cells) * cells;
    for (let x = 0; x < size; x++) {
      const fx = (x / size) * cells;
      const x0 = Math.floor(fx);
      let tx = fx - x0; tx = tx * tx * (3 - 2 * tx);
      const xa = x0 % cells, xb = (x0 + 1) % cells;
      out[y * size + x] = lerp(lerp(lat[ya + xa], lat[ya + xb], tx), lerp(lat[yb + xa], lat[yb + xb], tx), ty);
    }
  }
  return out;
}

export function fbmTile(size, cells, octaves, rng, gain = 0.5) {
  const out = new Float32Array(size * size);
  let amp = 1, total = 0;
  for (let o = 0; o < octaves; o++) {
    const n = tileNoise(size, cells << o, rng);
    for (let i = 0; i < out.length; i++) out[i] += n[i] * amp;
    total += amp; amp *= gain;
  }
  for (let i = 0; i < out.length; i++) out[i] /= total;
  return out;
}

function dataTex(data, size, srgb, aniso = 8) {
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.anisotropy = aniso;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

/** Tangent-space normal map from a tileable height field. */
export function heightToNormal(h, size, strength) {
  const out = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const yu = ((y + size - 1) % size) * size, yd = ((y + 1) % size) * size, yc = y * size;
    for (let x = 0; x < size; x++) {
      const xl = (x + size - 1) % size, xr = (x + 1) % size;
      const dx = (h[yc + xr] - h[yc + xl]) * strength;
      const dy = (h[yd + x] - h[yu + x]) * strength;
      const inv = 1 / Math.hypot(dx, dy, 1);
      const i = (yc + x) * 4;
      out[i] = (-dx * inv * 0.5 + 0.5) * 255;
      out[i + 1] = (-dy * inv * 0.5 + 0.5) * 255;
      out[i + 2] = (inv * 0.5 + 0.5) * 255;
      out[i + 3] = 255;
    }
  }
  return out;
}

export function makeAsphalt(aniso) {
  const S = 1024, rng = new RNG(1337);
  const n1 = fbmTile(S, 4, 5, rng), n2 = fbmTile(S, 64, 3, rng), n3 = fbmTile(S, 10, 4, rng);
  const v = new Float32Array(S * S), height = new Float32Array(S * S), rough = new Float32Array(S * S);
  for (let i = 0; i < S * S; i++) {
    const g = rng.next();
    let c = 0.185 + 0.085 * n1[i] + 0.07 * (n2[i] - 0.5) + 0.05 * (g - 0.5);
    let hh = n2[i] * 0.55 + g * 0.45;
    if (g > 0.987) { c += 0.16; hh += 0.5; } else if (g < 0.014) { c -= 0.05; hh -= 0.4; }
    v[i] = c; height[i] = hh;
    rough[i] = 0.9 - 0.17 * smoothstep(0.5, 0.72, n3[i]) - 0.05 * (g - 0.5);
  }
  // hairline cracks (random walks, wrapped)
  for (let k = 0; k < 26; k++) {
    let x = rng.range(0, S), y = rng.range(0, S), a = rng.range(0, Math.PI * 2);
    const len = rng.int(120, 520);
    for (let s = 0; s < len; s++) {
      a += (rng.next() - 0.5) * 0.55;
      x += Math.cos(a); y += Math.sin(a);
      const xi = ((Math.round(x) % S) + S) % S, yi = ((Math.round(y) % S) + S) % S;
      const i = yi * S + xi;
      v[i] -= 0.075; height[i] -= 0.9; rough[i] = 0.97;
      if (rng.next() < 0.35) { const j = yi * S + ((xi + 1) % S); v[j] -= 0.05; height[j] -= 0.6; }
    }
  }
  const alb = new Uint8Array(S * S * 4), orm = new Uint8Array(S * S * 4);
  for (let i = 0; i < S * S; i++) {
    const c = Math.max(0.03, Math.min(1, v[i])) * 255;
    alb[i * 4] = c; alb[i * 4 + 1] = c * 0.99; alb[i * 4 + 2] = c * 1.03; alb[i * 4 + 3] = 255;
    orm[i * 4] = 255; orm[i * 4 + 1] = Math.max(0.2, Math.min(1, rough[i])) * 255; orm[i * 4 + 2] = 0; orm[i * 4 + 3] = 255;
  }
  return {
    map: dataTex(alb, S, true, aniso),
    roughnessMap: dataTex(orm, S, false, aniso),
    normalMap: dataTex(heightToNormal(height, S, 2.2), S, false, aniso),
  };
}

export function makeSidewalk(aniso) {
  const S = 512, rng = new RNG(4242);
  const n1 = fbmTile(S, 3, 5, rng), n2 = fbmTile(S, 40, 3, rng);
  const alb = new Uint8Array(S * S * 4), orm = new Uint8Array(S * S * 4), height = new Float32Array(S * S);
  const P = S / 2; // two pavers per tile each way
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = y * S + x, g = rng.next();
      const px = x % P, py = y % P;
      const joint = px < 3 || py < 3 ? 1 : 0;
      const paver = (Math.floor(x / P) * 7 + Math.floor(y / P) * 13) % 5;
      let c = 0.50 + 0.10 * (n1[i] - 0.5) + 0.07 * (n2[i] - 0.5) + 0.05 * (g - 0.5) + (paver - 2) * 0.012;
      let hh = n2[i] * 0.5 + g * 0.3;
      if (joint) { c -= 0.2; hh -= 1.6; }
      if (n1[i] > 0.66) c -= 0.07 * smoothstep(0.66, 0.8, n1[i]);
      height[i] = hh;
      const cc = Math.max(0.05, Math.min(1, c)) * 255;
      alb[i * 4] = cc * 1.01; alb[i * 4 + 1] = cc * 0.985; alb[i * 4 + 2] = cc * 0.95; alb[i * 4 + 3] = 255;
      orm[i * 4] = 255; orm[i * 4 + 1] = (0.86 - 0.12 * n1[i] + (joint ? 0.1 : 0)) * 255; orm[i * 4 + 2] = 0; orm[i * 4 + 3] = 255;
    }
  }
  return {
    map: dataTex(alb, S, true, aniso),
    roughnessMap: dataTex(orm, S, false, aniso),
    normalMap: dataTex(heightToNormal(height, S, 1.6), S, false, aniso),
  };
}

/** Worn road paint: white with alpha holes (used with alphaTest). */
export function makePaint(aniso) {
  const S = 256, rng = new RNG(99);
  const n = fbmTile(S, 8, 4, rng), n2 = fbmTile(S, 48, 2, rng);
  const d = new Uint8Array(S * S * 4);
  for (let i = 0; i < S * S; i++) {
    const a = smoothstep(0.3, 0.5, n[i] * 0.75 + n2[i] * 0.45);
    const c = 200 + 55 * n2[i];
    d[i * 4] = c; d[i * 4 + 1] = c; d[i * 4 + 2] = c; d[i * 4 + 3] = a * 255;
  }
  return dataTex(d, S, true, aniso);
}

/** Generic grayscale tileable noise texture (R,G,B = three different fbm fields). */
export function makeNoiseTex(size = 256, seed = 7) {
  const rng = new RNG(seed);
  const a = fbmTile(size, 4, 5, rng), b = fbmTile(size, 8, 4, rng), c = fbmTile(size, 16, 3, rng);
  const d = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    d[i * 4] = a[i] * 255; d[i * 4 + 1] = b[i] * 255; d[i * 4 + 2] = c[i] * 255; d[i * 4 + 3] = 255;
  }
  return dataTex(d, size, false, 4);
}

export function canvasTex(canvas, { srgb = true, aniso = 8, repeat = false, mips = true } = {}) {
  const t = new THREE.CanvasTexture(canvas);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = aniso;
  t.generateMipmaps = mips;
  t.minFilter = mips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.needsUpdate = true;
  return t;
}

export function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}
