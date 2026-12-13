// The robots: Claude Code (bursts and multiplies), ChatGPT (inflates and blows up the block),
// Gemini (turns into a star and pinballs through buildings), Grok (becomes a steel rocket and leaves the planet).
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { GeoBuilder, makeVPBR } from '../gfx/materials.js';
import { makeCanvas, canvasTex } from '../gfx/textures.js';
import { PT } from '../gfx/particles.js';
import { NB } from '../world/city.js';
import { clamp, damp, dampAngle, rand, randInt, pick, TAU, lerp, smoothstep } from '../core/utils.js';

export const BOT_TYPES = ['claude', 'gpt', 'gemini', 'grok'];
export const BOT_INFO = {
  claude: { label: 'Claude Code', color: '#D97757', cap: 96, weight: 0.36 },
  gpt: { label: 'ChatGPT', color: '#10A37F', cap: 40, weight: 0.24 },
  gemini: { label: 'Gemini', color: '#6C8CFF', cap: 40, weight: 0.2 },
  grok: { label: 'Grok', color: '#E8E8E8', cap: 40, weight: 0.2 },
};
const M = GeoBuilder.mat;
const ROW = 256 / 768;
const WHITE_UV = [0.5, 0.1];
const rectOf = (col, row) => [col * 0.25, 1 - (row + 1) * ROW, 0.25, ROW];

// ------------------------------------------------------------------ textures
function makeBotAtlas() {
  const c = makeCanvas(1024, 768), g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, 1024, 768);
  const S = 256;
  const cell = (col, row, fn) => { g.save(); g.beginPath(); g.rect(col * S, row * S, S, S); g.clip(); g.translate(col * S + S / 2, row * S + S / 2); fn(); g.restore(); };
  // --- emblems (row 0)
  cell(0, 0, () => { // Claude: warm sunburst
    g.fillStyle = '#F4F1EA'; g.fillRect(-S, -S, S * 2, S * 2);
    g.strokeStyle = '#D97757'; g.lineCap = 'round'; g.lineWidth = 17;
    const rays = [1.0, 0.72, 0.92, 0.66, 0.98, 0.7, 0.9, 0.64, 1.0, 0.74, 0.88, 0.68];
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * TAU + 0.13;
      g.beginPath(); g.moveTo(Math.cos(a) * 14, Math.sin(a) * 14); g.lineTo(Math.cos(a) * 100 * rays[i], Math.sin(a) * 100 * rays[i]); g.stroke();
    }
  });
  cell(1, 0, () => { // ChatGPT: interlaced six-petal knot
    g.fillStyle = '#10A37F'; g.fillRect(-S, -S, S * 2, S * 2);
    g.strokeStyle = '#ffffff'; g.lineWidth = 13; g.lineJoin = 'round';
    for (let i = 0; i < 6; i++) {
      g.save(); g.rotate((i / 6) * TAU);
      g.beginPath(); g.moveTo(-26, -86); g.lineTo(34, -86 + 34); g.lineTo(34, 16); g.lineTo(-26, -18); g.closePath(); g.stroke();
      g.restore();
    }
  });
  cell(2, 0, () => { // Gemini: four point sparkle with gradient
    g.fillStyle = '#ffffff'; g.fillRect(-S, -S, S * 2, S * 2);
    const gr = g.createLinearGradient(-100, 100, 100, -100);
    gr.addColorStop(0, '#4285F4'); gr.addColorStop(0.5, '#9B72CB'); gr.addColorStop(1, '#D96570');
    g.fillStyle = gr; g.beginPath();
    const R = 108;
    g.moveTo(0, -R); g.quadraticCurveTo(8, -8, R, 0); g.quadraticCurveTo(8, 8, 0, R); g.quadraticCurveTo(-8, 8, -R, 0); g.quadraticCurveTo(-8, -8, 0, -R);
    g.fill();
  });
  cell(3, 0, () => { // Grok: ring with a slash
    g.fillStyle = '#0a0a0a'; g.fillRect(-S, -S, S * 2, S * 2);
    g.strokeStyle = '#ffffff'; g.lineWidth = 17; g.lineCap = 'butt';
    g.beginPath(); g.arc(0, 0, 70, 0.9, 0.9 + TAU * 0.86); g.stroke();
    g.lineCap = 'round'; g.beginPath(); g.moveTo(-88, 88); g.lineTo(96, -96); g.stroke();
  });
  // --- faces (row 1)
  cell(0, 1, () => { // Claude: terminal face
    g.fillStyle = '#231a16'; g.fillRect(-S, -S, S * 2, S * 2);
    g.fillStyle = '#ffb38f';
    g.fillRect(-70, -52, 30, 78); g.fillRect(40, -52, 30, 78);
    g.fillRect(-26, 62, 52, 12);
    g.fillStyle = '#ff7a3c'; g.font = '700 30px Consolas, monospace'; g.textAlign = 'left'; g.fillText('>_', -112, -86);
  });
  cell(1, 1, () => { // ChatGPT: visor with round eyes
    g.fillStyle = '#0c0c0d'; g.fillRect(-S, -S, S * 2, S * 2);
    g.fillStyle = '#ffffff';
    g.beginPath(); g.arc(-52, -6, 26, 0, TAU); g.fill(); g.beginPath(); g.arc(52, -6, 26, 0, TAU); g.fill();
    g.strokeStyle = '#19c79a'; g.lineWidth = 9; g.lineCap = 'round'; g.beginPath(); g.arc(0, 28, 40, 0.25, Math.PI - 0.25); g.stroke();
  });
  cell(2, 1, () => { // Gemini: gradient visor with sparkle eyes
    const gr = g.createLinearGradient(-128, 0, 128, 0);
    gr.addColorStop(0, '#16307a'); gr.addColorStop(0.5, '#3a2a7a'); gr.addColorStop(1, '#6a2550');
    g.fillStyle = gr; g.fillRect(-S, -S, S * 2, S * 2);
    g.fillStyle = '#ffffff';
    for (const x of [-54, 54]) { g.beginPath(); const R = 34; g.moveTo(x, -R); g.quadraticCurveTo(x + 4, -4, x + R, 0); g.quadraticCurveTo(x + 4, 4, x, R); g.quadraticCurveTo(x - 4, 4, x - R, 0); g.quadraticCurveTo(x - 4, -4, x, -R); g.fill(); }
  });
  cell(3, 1, () => { // Grok: angry slits
    g.fillStyle = '#050505'; g.fillRect(-S, -S, S * 2, S * 2);
    g.fillStyle = '#ffffff';
    g.beginPath(); g.moveTo(-98, -34); g.lineTo(-22, -6); g.lineTo(-22, 14); g.lineTo(-98, 0); g.closePath(); g.fill();
    g.beginPath(); g.moveTo(98, -34); g.lineTo(22, -6); g.lineTo(22, 14); g.lineTo(98, 0); g.closePath(); g.fill();
    g.fillRect(-40, 56, 80, 8);
  });
  return canvasTex(c, { srgb: true, aniso: 8 });
}

function makeTagAtlas() {
  const c = makeCanvas(512, 256), g = c.getContext('2d');
  const tags = [
    { t: 'Claude Code', bg: '#D97757', fg: '#FFF6EC' },
    { t: 'ChatGPT', bg: '#F7F7F8', fg: '#0d0d0d', dot: '#10A37F' },
    { t: 'Gemini', bg: null, fg: '#ffffff' },
    { t: 'Grok', bg: '#0a0a0a', fg: '#ffffff', stroke: '#ffffff' },
  ];
  g.textAlign = 'center'; g.textBaseline = 'middle';
  for (let i = 0; i < 4; i++) {
    const tg = tags[i], y = i * 64;
    g.font = '800 38px Bahnschrift, "Segoe UI", Arial, sans-serif';
    const w = Math.min(480, g.measureText(tg.t).width + 70), x0 = 256 - w / 2;
    if (tg.bg) g.fillStyle = tg.bg; else { const gr = g.createLinearGradient(x0, 0, x0 + w, 0); gr.addColorStop(0, '#4285F4'); gr.addColorStop(0.55, '#9B72CB'); gr.addColorStop(1, '#D96570'); g.fillStyle = gr; }
    g.beginPath(); g.roundRect(x0, y + 6, w, 52, 26); g.fill();
    if (tg.stroke) { g.strokeStyle = tg.stroke; g.lineWidth = 3; g.stroke(); }
    g.fillStyle = tg.fg; g.fillText(tg.t, 256 + (tg.dot ? 12 : 0), y + 34);
    if (tg.dot) { g.fillStyle = tg.dot; g.beginPath(); g.arc(x0 + 30, y + 32, 10, 0, TAU); g.fill(); }
  }
  return canvasTex(c, { srgb: true, aniso: 4 });
}

/** Add a painted primitive; `rect` maps its UVs into the atlas, otherwise all UVs go to a white texel. */
function P(gb, geo, m, color, rough, metal, emis = 0, rect = null) {
  const uv = geo.attributes.uv;
  if (uv) {
    for (let i = 0; i < uv.count; i++) {
      if (rect) uv.setXY(i, rect[0] + uv.getX(i) * rect[2], rect[1] + uv.getY(i) * rect[3]);
      else uv.setXY(i, WHITE_UV[0], WHITE_UV[1]);
    }
  }
  gb.add(geo, m, color, rough, metal, emis);
}

// ------------------------------------------------------------------ models (feet at y = 0, facing +z)
function modelClaude() {
  const T = 0xd97757, CR = 0xf4f1ea, DK = 0x2b2420;
  const body = new GeoBuilder(), head = new GeoBuilder(), arm = new GeoBuilder(), leg = new GeoBuilder();
  P(body, new RoundedBoxGeometry(0.72, 0.7, 0.5, 3, 0.12), M(0, 1.08, 0), T, 0.5, 0.05);
  P(body, new RoundedBoxGeometry(0.5, 0.44, 0.06, 2, 0.02), M(0, 1.1, 0.24), CR, 0.6, 0);
  P(body, new THREE.PlaneGeometry(0.36, 0.36), M(0, 1.1, 0.274), 0xffffff, 0.5, 0, 0.25, rectOf(0, 0));
  P(body, new RoundedBoxGeometry(0.5, 0.16, 0.38, 2, 0.05), M(0, 0.7, 0), DK, 0.6, 0.2);
  P(body, new RoundedBoxGeometry(0.44, 0.4, 0.14, 2, 0.04), M(0, 1.12, -0.3), DK, 0.5, 0.3); // backpack "terminal"
  for (let i = 0; i < 4; i++) P(body, new THREE.BoxGeometry(0.3 - i * 0.05, 0.02, 0.01), M(-i * 0.025, 1.24 - i * 0.07, -0.375), 0xffb38f, 0.4, 0, 2.5);
  P(head, new RoundedBoxGeometry(0.84, 0.62, 0.6, 3, 0.13), M(0, 0.34, 0), T, 0.5, 0.05);
  P(head, new THREE.PlaneGeometry(0.62, 0.42), M(0, 0.33, 0.305), 0xffffff, 0.25, 0, 1.6, rectOf(0, 1));
  P(head, new RoundedBoxGeometry(0.66, 0.46, 0.02, 2, 0.008), M(0, 0.33, 0.296), DK, 0.3, 0.3);
  P(head, new THREE.BoxGeometry(0.12, 0.14, 0.12), M(-0.3, 0.7, 0), T, 0.5, 0.05);
  P(head, new THREE.BoxGeometry(0.12, 0.14, 0.12), M(0.3, 0.7, 0), T, 0.5, 0.05);
  P(head, new THREE.CylinderGeometry(0.1, 0.12, 0.08, 10), M(0, 0.0, 0), DK, 0.5, 0.3);
  P(arm, new RoundedBoxGeometry(0.19, 0.52, 0.19, 2, 0.06), M(0, -0.22, 0), T, 0.5, 0.05);
  P(arm, new RoundedBoxGeometry(0.21, 0.16, 0.21, 2, 0.06), M(0, -0.5, 0), CR, 0.5, 0);
  P(leg, new RoundedBoxGeometry(0.23, 0.56, 0.24, 2, 0.06), M(0, -0.3, 0), T, 0.5, 0.05);
  P(leg, new RoundedBoxGeometry(0.26, 0.16, 0.34, 2, 0.05), M(0, -0.7, 0.04), DK, 0.6, 0.2);
  return { body: body.build(), head: head.build(), arm: arm.build(), leg: leg.build(), hip: [0.18, 0.78], sh: [0.47, 1.32], headY: 1.44, r: 0.78, h: 2.05 };
}
function modelGPT() {
  const W = 0xf4f4f5, K = 0x121212, G = 0x10a37f;
  const body = new GeoBuilder(), head = new GeoBuilder(), arm = new GeoBuilder(), leg = new GeoBuilder();
  P(body, new THREE.SphereGeometry(0.45, 24, 18), M(0, 1.1, 0), W, 0.22, 0.02);
  P(body, new THREE.CircleGeometry(0.19, 24), M(0, 1.16, 0.4, -0.16), 0xffffff, 0.3, 0, 0.35, rectOf(1, 0));
  P(body, new THREE.TorusGeometry(0.33, 0.07, 10, 24), M(0, 0.78, 0, Math.PI / 2), K, 0.4, 0.3);
  P(body, new THREE.TorusGeometry(0.45, 0.022, 8, 28), M(0, 1.1, 0, Math.PI / 2), G, 0.35, 0.3, 1.2);
  P(head, new THREE.SphereGeometry(0.3, 22, 16), M(0, 0.3, 0), W, 0.22, 0.02);
  P(head, new THREE.PlaneGeometry(0.44, 0.3), M(0, 0.31, 0.275), 0xffffff, 0.2, 0, 1.7, rectOf(1, 1));
  P(head, new RoundedBoxGeometry(0.5, 0.34, 0.2, 2, 0.08), M(0, 0.31, 0.17), K, 0.15, 0.5);
  P(head, new THREE.CylinderGeometry(0.012, 0.012, 0.22, 6), M(0, 0.68, 0), K, 0.4, 0.5);
  P(head, new THREE.SphereGeometry(0.05, 10, 8), M(0, 0.8, 0), G, 0.3, 0.2, 3);
  P(head, new THREE.CylinderGeometry(0.1, 0.13, 0.1, 10), M(0, 0.0, 0), K, 0.5, 0.3);
  P(arm, new THREE.CapsuleGeometry(0.065, 0.36, 4, 10), M(0, -0.24, 0), K, 0.4, 0.3);
  P(arm, new THREE.SphereGeometry(0.105, 12, 10), M(0, -0.52, 0), W, 0.25, 0.02);
  P(leg, new THREE.CapsuleGeometry(0.075, 0.4, 4, 10), M(0, -0.3, 0), K, 0.4, 0.3);
  P(leg, new RoundedBoxGeometry(0.2, 0.16, 0.32, 2, 0.07), M(0, -0.7, 0.05), W, 0.25, 0.02);
  return { body: body.build(), head: head.build(), arm: arm.build(), leg: leg.build(), hip: [0.17, 0.78], sh: [0.5, 1.26], headY: 1.5, r: 0.8, h: 2.1 };
}
function modelGemini() {
  const W = 0xf2f3f8, B = 0x4285f4, PU = 0x9b72cb, PK = 0xd96570;
  const body = new GeoBuilder(), head = new GeoBuilder(), arm = new GeoBuilder(), leg = new GeoBuilder();
  P(body, new THREE.CylinderGeometry(0.3, 0.19, 0.74, 20), M(0, 1.1, 0), W, 0.18, 0.1);
  P(body, new THREE.SphereGeometry(0.3, 20, 10, 0, TAU, 0, Math.PI / 2), M(0, 1.47, 0), W, 0.18, 0.1);
  P(body, new THREE.CylinderGeometry(0.306, 0.27, 0.1, 20), M(0, 1.36, 0), B, 0.3, 0.3, 1.2);
  P(body, new THREE.CylinderGeometry(0.266, 0.236, 0.1, 20), M(0, 1.24, 0), PU, 0.3, 0.3, 1.2);
  P(body, new THREE.CylinderGeometry(0.232, 0.205, 0.1, 20), M(0, 1.12, 0), PK, 0.3, 0.3, 1.2);
  P(body, new THREE.PlaneGeometry(0.2, 0.2), M(0, 0.93, 0.212, -0.14), 0xffffff, 0.3, 0, 0.5, rectOf(2, 0));
  P(body, new THREE.SphereGeometry(0.2, 14, 10), M(0, 0.72, 0, 0, 0, 0, 1, 0.6, 1), 0x2a2f45, 0.4, 0.4);
  // head: a faceted crystal with a visor
  P(head, new THREE.OctahedronGeometry(0.34, 0), M(0, 0.42, 0, 0, Math.PI / 4, 0, 0.8, 1.25, 0.8), W, 0.12, 0.25);
  P(head, new THREE.PlaneGeometry(0.4, 0.2), M(0, 0.42, 0.262), 0xffffff, 0.15, 0, 1.8, rectOf(2, 1));
  P(head, new RoundedBoxGeometry(0.44, 0.24, 0.1, 2, 0.04), M(0, 0.42, 0.205), 0x1a1f3a, 0.12, 0.6);
  P(head, new THREE.OctahedronGeometry(0.07, 0), M(0, 0.98, 0), B, 0.2, 0.3, 4);
  P(arm, new THREE.CapsuleGeometry(0.048, 0.4, 4, 10), M(0, -0.25, 0), W, 0.18, 0.1);
  P(arm, new THREE.SphereGeometry(0.08, 10, 8), M(0, -0.53, 0), B, 0.25, 0.3, 1.5);
  P(leg, new THREE.CapsuleGeometry(0.055, 0.46, 4, 10), M(0, -0.32, 0), W, 0.18, 0.1);
  P(leg, new RoundedBoxGeometry(0.15, 0.13, 0.28, 2, 0.05), M(0, -0.7, 0.04), PU, 0.3, 0.3, 0.6);
  return { body: body.build(), head: head.build(), arm: arm.build(), leg: leg.build(), hip: [0.12, 0.78], sh: [0.36, 1.36], headY: 1.52, r: 0.72, h: 2.3 };
}
function modelGrok() {
  const K = 0x0b0b0c, W = 0xf2f2f2, GR = 0x3a3b3f;
  const body = new GeoBuilder(), head = new GeoBuilder(), arm = new GeoBuilder(), leg = new GeoBuilder();
  P(body, new THREE.CylinderGeometry(0.5, 0.26, 0.72, 4, 1), M(0, 1.1, 0, 0, Math.PI / 4, 0, 1, 1, 0.62), K, 0.32, 0.5);
  P(body, new THREE.PlaneGeometry(0.3, 0.3), M(0, 1.16, 0.222, -0.22), 0xffffff, 0.3, 0, 0.6, rectOf(3, 0));
  P(body, new THREE.BoxGeometry(0.34, 0.14, 0.26), M(0, 0.72, 0), GR, 0.4, 0.6);
  P(body, new THREE.BoxGeometry(0.04, 0.5, 0.3), M(0.2, 1.12, -0.26, 0.3, 0, 0.3), GR, 0.35, 0.7); // back fins
  P(body, new THREE.BoxGeometry(0.04, 0.5, 0.3), M(-0.2, 1.12, -0.26, 0.3, 0, -0.3), GR, 0.35, 0.7);
  P(body, new THREE.BoxGeometry(0.72, 0.035, 0.1), M(0, 1.44, 0), W, 0.3, 0.2, 1.4); // shoulder light bar
  P(head, new THREE.CylinderGeometry(0.06, 0.3, 0.62, 4, 1), M(0, 0.36, 0, 0, Math.PI / 4, 0, 1, 1, 0.9), K, 0.2, 0.6);
  P(head, new THREE.PlaneGeometry(0.34, 0.22), M(0, 0.24, 0.215, -0.33), 0xffffff, 0.2, 0, 1.9, rectOf(3, 1));
  P(head, new THREE.BoxGeometry(0.12, 0.06, 0.12), M(0, 0.0, 0), GR, 0.4, 0.6);
  P(arm, new THREE.BoxGeometry(0.13, 0.5, 0.13), M(0, -0.23, 0), K, 0.32, 0.5);
  P(arm, new THREE.BoxGeometry(0.135, 0.035, 0.135), M(0, -0.12, 0), W, 0.3, 0.2, 1.2);
  P(arm, new THREE.BoxGeometry(0.16, 0.14, 0.16), M(0, -0.52, 0), GR, 0.35, 0.7);
  P(leg, new THREE.CylinderGeometry(0.11, 0.07, 0.6, 4, 1), M(0, -0.3, 0, 0, Math.PI / 4, 0), K, 0.32, 0.5);
  P(leg, new THREE.BoxGeometry(0.17, 0.12, 0.34), M(0, -0.71, 0.05), GR, 0.35, 0.7);
  return { body: body.build(), head: head.build(), arm: arm.build(), leg: leg.build(), hip: [0.16, 0.78], sh: [0.47, 1.34], headY: 1.48, r: 0.76, h: 2.15 };
}

function rocketGeometry() {
  const gb = new GeoBuilder();
  const steel = 0xc7cace;
  P(gb, new THREE.CylinderGeometry(0.58, 0.58, 4.4, 28, 1, true), M(0, 2.9, 0), steel, 0.2, 1.0);
  const pts = [];
  for (let i = 0; i <= 12; i++) { const t = i / 12; pts.push(new THREE.Vector2(0.58 * Math.pow(1 - t * t, 0.62), t * 1.9)); }
  P(gb, new THREE.LatheGeometry(pts, 28), M(0, 5.1, 0), steel, 0.2, 1.0);
  P(gb, new THREE.CylinderGeometry(0.592, 0.592, 4.3, 28, 1, true, 0, Math.PI), M(0, 2.9, 0, 0, Math.PI / 2, 0), 0x121315, 0.62, 0.15); // heat shield side
  P(gb, new THREE.CylinderGeometry(0.58, 0.52, 0.7, 28), M(0, 0.55, 0), 0x2a2c30, 0.4, 0.8);
  for (const s of [-1, 1]) {
    P(gb, new THREE.BoxGeometry(0.06, 1.5, 0.95), M(s * 0.86, 1.25, 0, 0, 0, s * -0.12), steel, 0.22, 1.0);
    P(gb, new THREE.BoxGeometry(0.06, 0.95, 0.6), M(s * 0.72, 5.0, 0, 0, 0, s * -0.2), steel, 0.22, 1.0);
  }
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * TAU;
    P(gb, new THREE.CylinderGeometry(0.11, 0.2, 0.42, 12, 1, true), M(Math.cos(a) * 0.26, 0.05, Math.sin(a) * 0.26), 0x1a1a1c, 0.35, 0.9);
  }
  P(gb, new THREE.CylinderGeometry(0.45, 0.45, 0.04, 20), M(0, 0.23, 0), 0xffb060, 0.4, 0, 3);
  return gb.build();
}

function starGeometry() {
  const shape = new THREE.Shape();
  const R = 1.25, r = 0.3;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU, rad = i % 2 === 0 ? R : r;
    const x = Math.cos(a) * rad, y = Math.sin(a) * rad;
    if (i === 0) shape.moveTo(x, y); else shape.lineTo(x, y);
  }
  shape.closePath();
  const base = new THREE.ExtrudeGeometry(shape, { depth: 0.16, bevelEnabled: true, bevelSize: 0.05, bevelThickness: 0.05, bevelSegments: 1 });
  base.translate(0, 0, -0.08);
  const gb = new GeoBuilder();
  P(gb, base.clone(), null, 0xffffff, 0.2, 0.2, 3.2);
  P(gb, base.clone(), M(0, 0, 0, 0, Math.PI / 2, 0), 0xffffff, 0.2, 0.2, 3.2);
  P(gb, base.clone(), M(0, 0, 0, Math.PI / 2, 0, 0), 0xffffff, 0.2, 0.2, 3.2);
  const g = gb.build();
  // gradient: blue -> purple -> pink across x/y
  const pos = g.attributes.position, col = g.attributes.color;
  const c1 = new THREE.Color(0x4285f4), c2 = new THREE.Color(0x9b72cb), c3 = new THREE.Color(0xd96570), c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const t = clamp((pos.getX(i) + pos.getY(i) * 0.6 + 1.6) / 3.2, 0, 1);
    if (t < 0.5) c.copy(c1).lerp(c2, t * 2); else c.copy(c2).lerp(c3, (t - 0.5) * 2);
    col.setXYZ(i, c.r, c.g, c.b);
  }
  return g;
}

const TAG_VERT = /* glsl */ `
attribute vec4 aTag; attribute float aTagK;
varying vec2 vUv; varying float vA;
void main() {
  vec4 mv = viewMatrix * vec4(aTag.xyz, 1.0);
  float d = -mv.z;
  float sc = aTagK * clamp(d / 15.0, 1.0, 3.4);
  mv.xy += position.xy * vec2(1.7, 0.2125) * sc;
  gl_Position = projectionMatrix * mv;
  vUv = vec2(uv.x, 1.0 - (aTag.w + 1.0 - uv.y) / 4.0);
  vA = aTagK * (1.0 - smoothstep(110.0, 170.0, d));
}`;
const TAG_FRAG = /* glsl */ `
uniform sampler2D tTags; varying vec2 vUv; varying float vA;
void main() {
  vec4 t = texture2D(tTags, vUv);
  float a = t.a * vA;
  if (a < 0.02) discard;
  gl_FragColor = vec4(t.rgb * 0.9, a);
}`;

const _m = new THREE.Matrix4(), _l = new THREE.Matrix4(), _root = new THREE.Matrix4();
const _q = new THREE.Quaternion(), _e = new THREE.Euler(0, 0, 0, 'YXZ'), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _c = new THREE.Color();
const _le = new THREE.Euler(), _lq = new THREE.Quaternion(), _one = new THREE.Vector3(1, 1, 1);
const _o = { x: 0, z: 0 };
const _hit = {};
const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);

export class Bots {
  constructor(game) {
    this.game = game;
    this.list = [];
    this.count = { claude: 0, gpt: 0, gemini: 0, grok: 0 };
    this.target = 46;
    this.alertTime = 0;
    this.lastShots = 0;
    this.chatter = 0;
    const scene = game.scene;
    const atlas = makeBotAtlas();
    this.mat = makeVPBR({ map: atlas }, 'bot');
    const models = { claude: modelClaude(), gpt: modelGPT(), gemini: modelGemini(), grok: modelGrok() };
    this.T = {};
    for (const type of BOT_TYPES) {
      const md = models[type], cap = BOT_INFO[type].cap;
      const mk = (geo) => {
        const im = new THREE.InstancedMesh(geo, this.mat, cap);
        im.castShadow = true; im.receiveShadow = true; im.frustumCulled = false;
        for (let i = 0; i < cap; i++) { im.setMatrixAt(i, ZERO); im.setColorAt(i, _c.setRGB(1, 1, 1)); }
        im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        scene.add(im);
        return im;
      };
      const free = [];
      for (let i = cap - 1; i >= 0; i--) free.push(i);
      this.T[type] = { md, cap, free, body: mk(md.body), head: mk(md.head), armL: mk(md.arm), armR: mk(md.arm), legL: mk(md.leg), legR: mk(md.leg) };
    }
    // name tags
    const tg = new THREE.InstancedBufferGeometry();
    const pl = new THREE.PlaneGeometry(1, 1);
    tg.setIndex(pl.index); tg.setAttribute('position', pl.attributes.position); tg.setAttribute('uv', pl.attributes.uv);
    this.tagCap = 220;
    this.tagArr = new Float32Array(this.tagCap * 4); this.tagK = new Float32Array(this.tagCap);
    this.tagAttr = new THREE.InstancedBufferAttribute(this.tagArr, 4); this.tagAttr.setUsage(THREE.DynamicDrawUsage);
    this.tagKAttr = new THREE.InstancedBufferAttribute(this.tagK, 1); this.tagKAttr.setUsage(THREE.DynamicDrawUsage);
    tg.setAttribute('aTag', this.tagAttr); tg.setAttribute('aTagK', this.tagKAttr);
    tg.instanceCount = 0;
    this.tags = new THREE.Mesh(tg, new THREE.ShaderMaterial({ uniforms: { tTags: { value: makeTagAtlas() } }, vertexShader: TAG_VERT, fragmentShader: TAG_FRAG, transparent: true, depthWrite: false }));
    this.tags.frustumCulled = false; this.tags.renderOrder = 6;
    scene.add(this.tags);
    // voxels (Claude burst)
    this.vox = { cap: 900, n: 0, next: 0, p: new Float32Array(900 * 3), v: new Float32Array(900 * 3), life: new Float32Array(900), size: new Float32Array(900), gy: new Float32Array(900), rot: new Float32Array(900 * 2) };
    this.voxMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ roughness: 0.45, metalness: 0.05 }), 900);
    this.voxMesh.frustumCulled = false; this.voxMesh.castShadow = true;
    for (let i = 0; i < 900; i++) { this.voxMesh.setMatrixAt(i, ZERO); this.voxMesh.setColorAt(i, _c.setRGB(1, 1, 1)); }
    scene.add(this.voxMesh);
    // pooled special meshes
    const charMat = makeVPBR({}, 'char');
    this.stars = [];
    const sg = starGeometry();
    for (let i = 0; i < 6; i++) { const m = new THREE.Mesh(sg, charMat); m.visible = false; m.castShadow = true; scene.add(m); this.stars.push(m); }
    this.rockets = [];
    const rgeo = rocketGeometry();
    for (let i = 0; i < 5; i++) { const m = new THREE.Mesh(rgeo, charMat); m.visible = false; m.castShadow = true; scene.add(m); this.rockets.push(m); }
    this.pending = []; // delayed actions

    game.events.on('blast', (x, y, z, radius, power, opts) => this.onBlast(x, y, z, radius, power, opts));
  }

  // ------------------------------------------------------------------ spawning
  pickType() {
    let r = Math.random();
    for (const t of BOT_TYPES) { r -= BOT_INFO[t].weight; if (r <= 0) return t; }
    return 'claude';
  }

  streetPoint(minD, maxD, hidden) {
    const game = this.game, city = game.city, p = game.player ? game.player.pos : new THREE.Vector3(), cam = game.camera;
    const fwd = _p; cam.getWorldDirection(fwd);
    const fx = fwd.x, fz = fwd.z;
    for (let tries = 0; tries < 24; tries++) {
      const axis = Math.random() < 0.5 ? 'x' : 'z';
      const near = city.roadIndex(axis === 'z' ? p.x : p.z);
      const road = clamp(near + randInt(-2, 2), 0, NB);
      const side = road === 0 ? 1 : road === NB ? -1 : (Math.random() < 0.5 ? -1 : 1);
      const off = side * (city.roadHalf[road] + rand(1.6, 3.2));
      const along = clamp((axis === 'z' ? p.z : p.x) + rand(-maxD, maxD), -city.half + 3, city.half - 3);
      const x = axis === 'z' ? city.roadC[road] + off : along, z = axis === 'z' ? along : city.roadC[road] + off;
      const dx = x - p.x, dz = z - p.z, d = Math.hypot(dx, dz);
      if (d < minD || d > maxD) continue;
      if (hidden && d < 95 && (dx * fx + dz * fz) / d > 0.35) continue;
      if (game.destruction.pile(x, z) > 1.2) continue;
      return { x, z, axis, road, off, sign: Math.random() < 0.5 ? -1 : 1 };
    }
    return null;
  }

  spawn(type, sp, opts = {}) {
    const T = this.T[type];
    if (!T.free.length) return null;
    const slot = T.free.pop();
    const b = {
      type, slot, x: sp.x, z: sp.z, y: 0, yaw: 0, axis: sp.axis, road: sp.road, off: sp.off, sign: sp.sign,
      state: 'walk', speed: 0, walkSpeed: rand(1.2, 1.9), runSpeed: rand(6.6, 8.3), phase: rand(TAU), scale: opts.scale ?? rand(0.96, 1.08),
      gen: opts.gen ?? 0, t: 0, fleeT: 0, grow: opts.grow ? 0 : 1, flash: 0, seed: Math.random() * 100, tilt: 0, hop: 0, vy: 0, lastPile: 0,
      onRoad: Math.random() < 0.55, nextTurn: null, react: null, dead: false, tagK: 0,
    };
    b.yaw = b.axis === 'z' ? (b.sign > 0 ? 0 : Math.PI) : (b.sign > 0 ? Math.PI / 2 : -Math.PI / 2);
    b.y = this.game.destruction.groundAt(b.x, b.z);
    if (opts.flee) { b.state = 'flee'; b.fleeT = rand(7, 12); }
    this.list.push(b);
    this.count[type]++;
    return b;
  }

  remove(b) {
    if (b.dead) return;
    b.dead = true;
    const T = this.T[b.type];
    for (const k of ['body', 'head', 'armL', 'armR', 'legL', 'legR']) { T[k].setMatrixAt(b.slot, ZERO); T[k].instanceMatrix.needsUpdate = true; }
    T.free.push(b.slot);
    this.count[b.type]--;
    const i = this.list.indexOf(b);
    if (i >= 0) this.list.splice(i, 1);
  }

  populate(n) {
    for (let i = 0; i < n; i++) {
      const sp = this.streetPoint(18, 190, false);
      if (sp) this.spawn(this.pickType(), sp);
    }
  }

  // ------------------------------------------------------------------ queries
  raycast(ox, oy, oz, dx, dy, dz, maxT, tMin) {
    let best = maxT, hit = null;
    for (const b of this.list) {
      if (b.react && b.react.unhittable) continue;
      const md = this.T[b.type].md, k = b.scale * b.grow * (b.react?.k || 1);
      const r = md.r * k * 1.08;
      const cx = b.x - ox, cy = b.y + md.h * 0.52 * k - oy, cz = b.z - oz;
      const tc = cx * dx + cy * dy + cz * dz;
      if (tc < tMin - r || tc > best + r) continue;
      // capsule-ish: test two spheres (torso + head)
      for (let s = 0; s < 2; s++) {
        const yy = cy + (s === 1 ? md.h * 0.3 * k : -md.h * 0.12 * k), rr = s === 1 ? r * 0.72 : r;
        const t0 = cx * dx + yy * dy + cz * dz;
        const d2 = cx * cx + yy * yy + cz * cz - t0 * t0;
        if (d2 > rr * rr) continue;
        const t = t0 - Math.sqrt(rr * rr - d2);
        if (t > tMin && t < best) { best = t; hit = b; }
      }
    }
    if (!hit) return null;
    _hit.t = best; _hit.bot = hit;
    return _hit;
  }

  onBlast(x, y, z, radius, power, opts) {
    // chain reactions are fun, but keep them from consuming the whole city on their own
    const reach = Math.min(radius, 34);
    for (const b of this.list) {
      const d = Math.hypot(b.x - x, b.z - z);
      if (d < reach && !b.react && !(opts && opts.noBots)) {
        const chance = b.type === 'gpt' ? (d < reach * 0.6 ? 0.3 : 0) : b.type === 'gemini' ? 0.35 : 1;
        if (Math.random() < chance) {
          const bb = b;
          this.pending.push({ t: rand(0.1, 0.6) + d / 120, fn: () => { if (!bb.dead && !bb.react) this.hit(bb, bb.x, bb.y + 1, bb.z, (bb.x - x) / (d + 0.1), 0, (bb.z - z) / (d + 0.1), 'blast'); } });
        } else this.scare(b, 12);
      } else if (d < radius * 1.15 + 90) this.scare(b, 9);
    }
  }

  scare(b, time = 8) {
    if (b.react || b.dead) return;
    if (b.state !== 'flee') {
      b.state = 'flee'; b.hop = 1; b.vy = 4.5;
      b.onRoad = Math.random() < 0.6;
      if (b.onRoad) b.off = rand(-1, 1) * Math.max(1, this.game.city.roadHalf[b.road] - 1.5);
      this.pickFleeDir(b, true);
      if (this.chatter <= 0) { this.chatter = 0.25; this.game.audio?.play('bot_panic', { x: b.x, y: b.y + 1, z: b.z, volume: 0.7 }); }
    }
    b.fleeT = Math.max(b.fleeT, time);
  }

  /** Choose the axis direction that best runs away from the player. */
  pickFleeDir(b, allowReverse) {
    const p = this.game.player.pos;
    let ax = b.x - p.x, az = b.z - p.z;
    const l = Math.hypot(ax, az) || 1; ax /= l; az /= l;
    const along = b.axis === 'z' ? az : ax;
    if (allowReverse && along * b.sign < -0.2) b.sign = -b.sign;
  }

  // ------------------------------------------------------------------ hits
  hit(b, x, y, z, dx, dy, dz, cause = 'bullet') {
    if (b.dead || b.react) return false;
    const game = this.game;
    if (b.grow < 0.6) return false;
    game.events.emit('botHit', b.type, b, cause);
    if (cause === 'bullet') game.audio?.play('hitmarker', { volume: 0.8 });
    if (b.type === 'claude') this.claudeBurst(b, dx, dz);
    else if (b.type === 'gpt') this.gptInflate(b);
    else if (b.type === 'gemini') this.geminiStar(b, dx, dz);
    else this.grokRocket(b);
    return true;
  }

  // ---- Claude Code: bursts into voxels + code and multiplies
  claudeBurst(b, dx, dz) {
    const game = this.game, fx = game.fx, md = this.T.claude.md;
    const k = b.scale, cx = b.x, cy = b.y + 1.1 * k, cz = b.z;
    fx.glyphBurst(cx, cy, cz, 18, 3.4, 1.3, 0.6, 9);
    fx.sparks(cx, cy, cz, 10, 10, 6, 2.2, 0.8, 14, 0.07, 0.7);
    game.particles.spawn({ x: cx, y: cy, z: cz, life: 0.25, s0: 1.5 * k, s1: 5 * k, type: PT.GLOW, r: 5, g: 2, b: 0.8, a: 1, add: 1, fin: 0.01 });
    fx.light(cx, cy, cz, 1, 0.5, 0.25, 90, 0.25);
    this.voxBurst(cx, cy, cz, Math.round(46 * k), k, b.y);
    game.audio?.play('claude_hit', { x: cx, y: cy, z: cz });
    const gen = b.gen;
    let kids = gen >= 2 ? 0 : 3;
    if (this.count.claude > 70) kids = Math.min(kids, 1);
    if (this.count.claude > 88) kids = 0;
    const base = { x: b.x, z: b.z, axis: b.axis, road: b.road, off: b.off, sign: b.sign };
    const a0 = rand(TAU);
    for (let i = 0; i < kids; i++) {
      const a = a0 + (i / kids) * TAU;
      const sp = { ...base, x: b.x + Math.cos(a) * 1.3 * k, z: b.z + Math.sin(a) * 1.3 * k, sign: i % 2 ? 1 : -1, off: base.off + rand(-2, 2) };
      const delay = 0.22 + i * 0.13, pitch = 0.9 + i * 0.16 + gen * 0.2;
      this.pending.push({ t: delay, fn: () => {
        const c = this.spawn('claude', sp, { scale: k * 0.78, gen: gen + 1, grow: true, flee: true });
        if (!c) return;
        c.hop = 1; c.vy = 5.5;
        if (i === kids - 1 && kids > 1) { c.axis = c.axis === 'z' ? 'x' : 'z'; c.road = game.city.roadIndex(c.axis === 'z' ? c.x : c.z); c.off = (c.axis === 'z' ? c.x : c.z) - game.city.roadC[c.road]; }
        fx.glyphBurst(c.x, c.y + 0.8, c.z, 5, 3.4, 1.3, 0.6, 5);
        game.particles.spawn({ x: c.x, y: c.y + 0.8, z: c.z, life: 0.3, s0: 0.6, s1: 3.2, type: PT.RING, r: 4, g: 1.6, b: 0.6, a: 1, add: 1, fin: 0.01 });
        game.audio?.play('claude_spawn', { x: c.x, y: c.y + 1, z: c.z, pitch });
      } });
    }
    game.events.emit('claudeSplit', kids, gen);
    this.remove(b);
  }

  voxBurst(x, y, z, n, k, gy) {
    const V = this.vox, cols = [[0.71, 0.19, 0.09], [0.82, 0.3, 0.14], [0.9, 0.86, 0.78], [0.6, 0.15, 0.07], [0.03, 0.02, 0.02]];
    for (let i = 0; i < n; i++) {
      const j = V.next; V.next = (V.next + 1) % V.cap;
      const a = rand(TAU), e = Math.asin(rand(-0.3, 1)), sp = rand(3, 11);
      V.p[j * 3] = x + rand(-0.3, 0.3) * k; V.p[j * 3 + 1] = y + rand(-0.6, 0.7) * k; V.p[j * 3 + 2] = z + rand(-0.3, 0.3) * k;
      V.v[j * 3] = Math.cos(a) * Math.cos(e) * sp; V.v[j * 3 + 1] = Math.sin(e) * sp + 2; V.v[j * 3 + 2] = Math.sin(a) * Math.cos(e) * sp;
      V.life[j] = rand(1.0, 1.9); V.size[j] = rand(0.11, 0.24) * k; V.gy[j] = gy; V.rot[j * 2] = rand(TAU); V.rot[j * 2 + 1] = rand(-9, 9);
      const c = cols[(Math.random() * cols.length) | 0];
      this.voxMesh.setColorAt(j, _c.setRGB(c[0], c[1], c[2]));
    }
    this.voxMesh.instanceColor.needsUpdate = true;
  }

  // ---- ChatGPT: inflates, then levels the neighbourhood
  gptInflate(b) {
    const game = this.game;
    b.react = { kind: 'inflate', t: 0, dur: 2.3, k: 1, unhittable: false, pulse: 0 };
    b.state = 'react';
    game.audio?.play('gpt_hit', { x: b.x, y: b.y + 1, z: b.z });
    game.audio?.play('gpt_inflate', { x: b.x, y: b.y + 1, z: b.z, volume: 1.1 });
    game.events.emit('gptArmed', b);
    for (const o of this.list) if (o !== b && Math.hypot(o.x - b.x, o.z - b.z) < 70) this.scare(o, 10);
  }

  gptExplode(b) {
    const game = this.game, fx = game.fx, des = game.destruction, B = game.buildings;
    const x = b.x, y = b.y + 2.5, z = b.z, R = 64;
    this.remove(b);
    fx.megaExplosion(x, b.y, z, R);
    // inner zone: blown to pieces
    des.blast(x, y, z, 30, 40, { collapse: true });
    // outer zone: knocked over, away from ground zero
    B.forNear(x, z, R, (bd) => {
      if (bd.collapsing || bd.staticCount <= 0) return;
      const px = clamp(x, bd.x0, bd.x1), pz = clamp(z, bd.z0, bd.z1);
      const d = Math.hypot(px - x, pz - z);
      if (d > R) return;
      let dx = bd.cx - x, dz = bd.cz - z;
      const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
      des.timers.push({ t: 0.12 + d / 75, fn: () => { des.blast(px, Math.min(bd.height * 0.25, 9), pz, 11, 22, { dx, dz, noCheck: true }); des.collapse(bd, bd.height > 30 ? 'topple' : 'pancake', { dx, dz }); } });
    });
    game.events.emit('blast', x, y, z, R * 1.05, 42, { mega: true });
    game.events.emit('megaBlast', x, y, z);
  }

  // ---- Gemini: becomes a star and pinballs through the skyline
  geminiStar(b, dx, dz) {
    const game = this.game, fx = game.fx;
    const star = this.stars.find((s) => !s.visible) || this.stars[0];
    star.visible = true; star.scale.setScalar(0.2);
    const a = rand(TAU);
    b.react = {
      kind: 'star', t: 0, k: 1, unhittable: true, star, hits: 0, maxHits: randInt(4, 6), target: null, lastB: null,
      px: b.x, py: b.y + 1.2, pz: b.z, vx: Math.cos(a) * 20, vy: 26, vz: Math.sin(a) * 20, speed: rand(62, 78), spin: 0, trail: 0, seek: 0.35, done: false,
    };
    b.state = 'react';
    fx.starBurst(b.x, b.y + 1.2, b.z, 1, 34);
    fx.light(b.x, b.y + 1.5, b.z, 0.5, 0.6, 1, 260, 0.4);
    game.audio?.play('gemini_hit', { x: b.x, y: b.y + 1, z: b.z });
  }

  geminiTarget(b) {
    const R = b.react, B = this.game.buildings;
    let best = null, bs = -1e9;
    B.forNear(R.px, R.pz, 170, (bd) => {
      if (bd.collapsing || bd.destroyed || bd.staticCount <= 0 || bd === R.lastB) return;
      const d = Math.hypot(bd.cx - R.px, bd.cz - R.pz);
      if (d < 18) return;
      const s = bd.height * 0.6 - d * 0.35 + rand(0, 60);
      if (s > bs) { bs = s; best = bd; }
    });
    R.target = best;
    if (best) { R.tx = best.cx + rand(-0.25, 0.25) * (best.x1 - best.x0); R.ty = clamp(rand(0.25, 0.7) * best.height, 6, 70); R.tz = best.cz + rand(-0.25, 0.25) * (best.z1 - best.z0); }
    return best;
  }

  updateStar(b, dt) {
    const game = this.game, fx = game.fx, des = game.destruction, R = b.react, B = game.buildings;
    R.t += dt;
    R.seek -= dt;
    if (!R.done && R.seek <= 0 && !R.target) {
      if (R.hits >= R.maxHits || R.t > 11 || !this.geminiTarget(b)) { R.done = true; R.tx = R.px + rand(-30, 30); R.ty = 120; R.tz = R.pz + rand(-30, 30); }
    }
    // steer towards the target with a limited turn rate (curvy, erratic flight)
    let sp = Math.hypot(R.vx, R.vy, R.vz);
    sp = damp(sp, R.speed, 3, dt);
    if (R.target || R.done) {
      let tx = R.tx - R.px, ty = R.ty - R.py, tz = R.tz - R.pz;
      const tl = Math.hypot(tx, ty, tz) || 1; tx /= tl; ty /= tl; tz /= tl;
      const turn = 1 - Math.exp(-dt * 4.2);
      const il = 1 / (sp || 1);
      let nx = R.vx * il + (tx - R.vx * il) * turn, ny = R.vy * il + (ty - R.vy * il) * turn, nz = R.vz * il + (tz - R.vz * il) * turn;
      const nl = Math.hypot(nx, ny, nz) || 1;
      R.vx = (nx / nl) * sp; R.vy = (ny / nl) * sp; R.vz = (nz / nl) * sp;
      if (R.done && tl < 12) return this.geminiFinish(b);
    } else { R.vy -= 6 * dt; const l = Math.hypot(R.vx, R.vy, R.vz) || 1; R.vx *= sp / l; R.vy *= sp / l; R.vz *= sp / l; }
    const step = sp * dt, dx = R.vx / sp, dy = R.vy / sp, dz = R.vz / sp;
    // impact with a building?
    if (!R.done && B.raycast(R.px, R.py, R.pz, dx, dy, dz, step + 1, _hit) && _hit.building) {
      const bd = _hit.building, t = _hit.t;
      const ix = R.px + dx * t, iy = R.py + dy * t, iz = R.pz + dz * t;
      const thick = Math.max(bd.x1 - bd.x0, bd.z1 - bd.z0) + 6;
      des.punch(ix, iy, iz, ix + dx * thick, iy + dy * thick * 0.3, iz + dz * thick, 7.5, 17);
      const hl = Math.hypot(dx, dz) || 1;
      if (!bd.collapsing) des.timers.push({ t: 0.25, fn: () => des.collapse(bd, bd.height > 30 ? 'topple' : 'pancake', { dx: dx / hl, dz: dz / hl }) });
      fx.starBurst(ix, iy, iz, 1.6, 46);
      fx.explosion(ix, iy, iz, 1.1, { decal: false, ring: false, sound: 'explosion_small' });
      fx.light(ix, iy, iz, 0.55, 0.5, 1, 1500, 0.5);
      game.audio?.play('gemini_whoosh', { x: ix, y: iy, z: iz });
      game.audio?.play('glass', { x: ix, y: iy, z: iz, volume: 0.9 });
      game.events.emit('geminiHit', bd, R.hits);
      game.events.emit('blast', ix, iy, iz, 12, 12, { soft: true });
      R.hits++; R.lastB = bd; R.target = null; R.seek = 0.22;
    }
    R.px += R.vx * dt; R.py += R.vy * dt; R.pz += R.vz * dt;
    const g = des.groundAt(R.px, R.pz) + 1.5;
    if (R.py < g) { R.py = g; R.vy = Math.abs(R.vy) * 0.8 + 6; fx.starBurst(R.px, R.py, R.pz, 0.8, 12); }
    const lim = game.city.outer + 60;
    if (Math.abs(R.px) > lim || Math.abs(R.pz) > lim || R.py > 260) { R.vx = -R.vx; R.vz = -R.vz; R.vy = -Math.abs(R.vy); R.px = clamp(R.px, -lim, lim); R.pz = clamp(R.pz, -lim, lim); }
    // visuals
    R.spin += dt * 14;
    const st = R.star;
    st.position.set(R.px, R.py, R.pz);
    st.rotation.set(R.spin * 0.7, R.spin, R.spin * 0.4);
    st.scale.setScalar(Math.min(1.25, 0.2 + R.t * 4));
    R.trail += step;
    while (R.trail > 1.4) { R.trail -= 1.4; fx.trail(R.px - dx * R.trail, R.py - dy * R.trail, R.pz - dz * R.trail, (R.t * 0.9 + R.trail * 0.05) % 1, 2.6); }
    if (Math.random() < dt * 12) fx.light(R.px, R.py, R.pz, 0.5, 0.55, 1, 500, 0.12);
    b.x = R.px; b.z = R.pz; b.y = R.py - 1.2;
  }

  geminiFinish(b) {
    const game = this.game, fx = game.fx, R = b.react;
    R.star.visible = false;
    fx.starBurst(R.px, R.py, R.pz, 3.2, 130);
    fx.ball(R.px, R.py, R.pz, 16, 0.5, 3, 4, 9);
    fx.light(R.px, R.py, R.pz, 0.5, 0.6, 1, 60000, 1.0);
    fx.shockwave(R.px, R.py, R.pz, 90, 1.2, 0.03);
    fx.shakeAt(R.px, R.py, R.pz, 0.4, 260);
    game.audio?.play('gemini_final', { x: R.px, y: R.py, z: R.pz });
    game.events.emit('geminiDone', R.hits);
    this.remove(b);
  }

  // ---- Grok: turns into a steel rocket and launches
  grokRocket(b) {
    const game = this.game;
    const rocket = this.rockets.find((s) => !s.visible) || this.rockets[0];
    rocket.visible = true; rocket.scale.setScalar(0.01); rocket.position.set(b.x, b.y, b.z); rocket.rotation.set(0, rand(TAU), 0);
    b.react = { kind: 'rocket', t: 0, k: 1, unhittable: true, rocket, vy: 0, alt: 0, loop: null, lean: rand(TAU), ignited: false, lifted: false, gy: b.y };
    b.state = 'react';
    game.audio?.play('grok_hit', { x: b.x, y: b.y + 1, z: b.z });
    game.audio?.play('grok_transform', { x: b.x, y: b.y + 1, z: b.z });
    game.fx.sparks(b.x, b.y + 1, b.z, 16, 9, 6, 6, 7, 12, 0.06, 0.6);
  }

  updateRocket(b, dt) {
    const game = this.game, fx = game.fx, R = b.react, rk = R.rocket, S = 1.25;
    R.t += dt;
    const T1 = 0.95, T2 = 2.0;
    if (R.t < T1) {
      // transformation: robot folds away, rocket unfolds
      const k = R.t / T1, e = 1 - Math.pow(1 - k, 3);
      R.k = Math.max(0.02, 1 - e);
      rk.scale.set(S * (0.3 + 0.7 * e), S * e, S * (0.3 + 0.7 * e));
      rk.rotation.y += dt * (1 - k) * 22;
      rk.position.set(b.x, R.gy, b.z);
      if (Math.random() < dt * 30) fx.sparks(b.x, R.gy + rand(0.5, 3), b.z, 2, 6, 6, 6, 7, 10, 0.05, 0.4);
      return;
    }
    R.k = 0.001;
    rk.scale.setScalar(S);
    if (!R.ignited) {
      R.ignited = true;
      game.audio?.play('rocket_ignite', { x: b.x, y: R.gy, z: b.z });
      R.loop = game.audio?.startLoop('rocket_roar', { x: b.x, y: R.gy, z: b.z, volume: 1.0 });
      fx.decal(b.x, b.z, 9, true);
      fx.light(b.x, R.gy + 1, b.z, 1, 0.6, 0.3, 1800, 0.6);
    }
    if (R.t < T2) {
      // hold-down: engines roaring on the pad
      const k = (R.t - T1) / (T2 - T1);
      fx.exhaust(b.x, R.gy + 0.3, b.z, 0, -1, 0, 0.3 + 0.7 * k, dt, S);
      fx.launchCloud(b.x, R.gy, b.z, dt, 0.6 + k);
      fx.shakeAt(b.x, R.gy, b.z, 0.06 + 0.1 * k, 90);
      rk.position.set(b.x + rand(-0.03, 0.03), R.gy + rand(0, 0.04), b.z + rand(-0.03, 0.03));
      if (Math.random() < dt * 8) fx.light(b.x, R.gy + 1, b.z, 1, 0.55, 0.25, 900 + 900 * k, 0.2);
      return;
    }
    if (!R.lifted) {
      R.lifted = true;
      game.events.emit('grokLaunch', b);
      game.events.emit('blast', b.x, R.gy, b.z, 9, 7, { soft: true, noBots: true });
    }
    const tl = R.t - T2;
    R.vy += (9 + tl * 16) * dt;
    R.alt += R.vy * dt;
    const lean = Math.min(0.16, tl * 0.02);
    const lx = Math.cos(R.lean) * lean, lz = Math.sin(R.lean) * lean;
    b.x += lx * R.vy * dt; b.z += lz * R.vy * dt;
    const y = R.gy + R.alt;
    rk.position.set(b.x, y, b.z);
    rk.rotation.set(lz, rk.rotation.y + dt * 0.4, -lx);
    fx.exhaust(b.x, y + 0.2, b.z, -lx, -1, -lz, 1, dt, S * (1 + Math.min(1.5, R.alt / 200)));
    if (R.alt < 40) { fx.launchCloud(b.x, R.gy, b.z, dt, 1.2 * (1 - R.alt / 40)); fx.shakeAt(b.x, R.gy, b.z, 0.2, 120); }
    if (Math.random() < dt * 10) fx.light(b.x, y - 1, b.z, 1, 0.6, 0.3, 2600, 0.2);
    R.loop?.setPosition(b.x, y, b.z);
    b.y = y;
    if (R.alt > 950) {
      rk.visible = false;
      R.loop?.stop(1.5);
      game.particles.spawn({ x: b.x, y, z: b.z, life: 1.6, s0: 20, s1: 90, type: PT.FLARE, r: 6, g: 6, b: 7, a: 1, add: 1, fin: 0.05 });
      game.particles.spawn({ x: b.x, y, z: b.z, life: 2.2, s0: 30, s1: 260, type: PT.RING, r: 2, g: 2, b: 2.4, a: 0.7, add: 1, fin: 0.05 });
      game.audio?.play('sonic_boom', { x: b.x, y: 200, z: b.z, volume: 1.2 });
      game.events.emit('grokGone', b);
      this.remove(b);
    }
  }

  // ------------------------------------------------------------------ per-frame
  update(dt) {
    const game = this.game, city = game.city, des = game.destruction, player = game.player, fx = game.fx;
    if (dt <= 0) return;
    this.chatter -= dt;
    for (let i = this.pending.length - 1; i >= 0; i--) {
      const p = this.pending[i];
      p.t -= dt;
      if (p.t <= 0) { this.pending.splice(i, 1); p.fn(); }
    }
    // gunfire scares everyone nearby
    if (player.shots !== this.lastShots) {
      this.lastShots = player.shots;
      for (const b of this.list) {
        const d = Math.hypot(b.x - player.pos.x, b.z - player.pos.z);
        if (d < 75) this.scare(b, 7 + rand(0, 4));
      }
    }
    // keep the streets populated
    this.spawnT = (this.spawnT || 0) - dt;
    if (this.spawnT <= 0) {
      this.spawnT = 0.4;
      let ambient = 0;
      for (const b of this.list) if (!b.react && b.gen === 0) ambient++;
      if (ambient < this.target) {
        const sp = this.streetPoint(55, 185, true);
        if (sp) this.spawn(this.pickType(), sp);
      }
    }

    let tagN = 0;
    const px = player.pos.x, pz = player.pos.z;
    for (let i = this.list.length - 1; i >= 0; i--) {
      const b = this.list[i];
      const T = this.T[b.type], md = T.md;
      const dP = Math.hypot(b.x - px, b.z - pz);
      if (b.react) {
        if (b.react.kind === 'inflate') this.updateInflate(b, dt);
        else if (b.react.kind === 'star') this.updateStar(b, dt);
        else if (b.react.kind === 'rocket') this.updateRocket(b, dt);
        if (b.dead) continue;
      } else {
        if (dP > 250) { this.remove(b); continue; }
        // --- behaviour
        if (b.state === 'walk') {
          if (dP < 9) this.scare(b, 6);
          else if (Math.random() < dt * 0.05 && this.chatter <= 0 && dP < 40) { this.chatter = 1.5; game.audio?.play('bot_chatter', { x: b.x, y: b.y + 1.5, z: b.z, volume: 0.5 }); }
        } else if (b.state === 'flee') {
          b.fleeT -= dt;
          if (b.fleeT <= 0 && dP > 60) { b.state = 'walk'; b.off = Math.sign(b.off || 1) * (city.roadHalf[b.road] + rand(1.6, 3.2)); }
          else if (dP < 14) b.fleeT = Math.max(b.fleeT, 3);
        }
        const targetSpeed = b.state === 'flee' ? b.runSpeed : b.walkSpeed;
        b.speed = damp(b.speed, targetSpeed, 4, dt);
        // --- move along the street
        const axisZ = b.axis === 'z';
        let along = axisZ ? b.z : b.x, perp = axisZ ? b.x : b.z;
        const prevAlong = along;
        along += b.sign * b.speed * dt;
        const perpT = city.roadC[b.road] + b.off;
        const lat = b.speed * 0.9 * dt;
        perp += clamp(perpT - perp, -lat, lat);
        // intersections: did we cross a road centre line?
        for (let r = 0; r <= NB; r++) {
          const c = city.roadC[r];
          if ((prevAlong - c) * (along - c) <= 0 && prevAlong !== along) { this.atNode(b, r, along, perp); break; }
        }
        // stay inside the city
        const lim = city.half - 2;
        if (along > lim) { along = lim; b.sign = -1; } else if (along < -lim) { along = -lim; b.sign = 1; }
        if (b.axis === (axisZ ? 'z' : 'x')) { if (axisZ) { b.z = along; b.x = perp; } else { b.x = along; b.z = perp; } }
        _o.x = b.x; _o.z = b.z;
        if (game.buildings.collideCircle(_o, 0.5, b.y + 1)) { b.x = _o.x; b.z = _o.z; }
        // ground + little jump
        const g = des.groundAt(b.x, b.z);
        if (b.hop > 0) { b.vy -= 20 * dt; b.y += b.vy * dt; if (b.y <= g) { b.y = g; b.hop = 0; } }
        else b.y = damp(b.y, g, 14, dt);
        // buried by rubble -> counts as a hit
        const pl = des.pile(b.x, b.z);
        if (pl - b.lastPile > 0.9 && b.grow >= 1) {
          b.lastPile = pl;
          if (b.type === 'claude' || b.type === 'grok' || Math.random() < 0.22) this.hit(b, b.x, b.y, b.z, 0, 0, 1, 'crush');
          else { fx.sparks(b.x, b.y + 1, b.z, 8, 8, 6, 5, 4, 12, 0.07, 0.5); this.remove(b); }
          if (b.dead || b.react) continue;
        }
        b.lastPile = damp(b.lastPile, pl, 1.5, dt);
        const wantYaw = b.axis === 'z' ? (b.sign > 0 ? 0 : Math.PI) : (b.sign > 0 ? Math.PI / 2 : -Math.PI / 2);
        b.yaw = dampAngle(b.yaw, wantYaw, 9, dt);
        b.phase += dt * (2.2 + b.speed * 1.5);
        b.tilt = damp(b.tilt, b.state === 'flee' ? 0.22 : 0.04, 6, dt);
      }
      if (b.grow < 1) b.grow = Math.min(1, b.grow + dt * 3.2);
      this.writeBot(b, T, md, dt);
      // name tag
      if (tagN < this.tagCap && dP < 170 && !(b.react && b.react.kind !== 'inflate')) {
        const k = b.scale * b.grow * (b.react?.k || 1);
        b.tagK = damp(b.tagK, 1, 6, dt);
        this.tagArr[tagN * 4] = b.x; this.tagArr[tagN * 4 + 1] = b.y + md.h * k + 0.42 + (b.react ? 0.4 * k : 0); this.tagArr[tagN * 4 + 2] = b.z;
        this.tagArr[tagN * 4 + 3] = BOT_TYPES.indexOf(b.type);
        this.tagK[tagN] = b.tagK * Math.min(1.25, 0.75 + 0.3 * b.scale);
        tagN++;
      }
    }
    this.tags.geometry.instanceCount = tagN;
    this.tagAttr.needsUpdate = true; this.tagKAttr.needsUpdate = true;
    for (const type of BOT_TYPES) {
      const T = this.T[type];
      for (const k of ['body', 'head', 'armL', 'armR', 'legL', 'legR']) { T[k].instanceMatrix.needsUpdate = true; if (T[k].instanceColor) T[k].instanceColor.needsUpdate = true; }
    }
    this.updateVox(dt);
  }

  /** A robot reached an intersection: keep going or turn. */
  atNode(b, r, along, perp) {
    const game = this.game, city = game.city, p = game.player.pos;
    const axisZ = b.axis === 'z';
    const nodeX = axisZ ? city.roadC[b.road] : city.roadC[r], nodeZ = axisZ ? city.roadC[r] : city.roadC[b.road];
    const opts = [];
    // straight
    const lim = city.half - 6;
    if ((b.sign > 0 && along < lim - 20) || (b.sign < 0 && along > -lim + 20)) opts.push({ axis: b.axis, sign: b.sign, road: b.road, turn: false });
    // turns onto the crossing road r
    const other = axisZ ? 'x' : 'z';
    const here = axisZ ? b.x : b.z; // coordinate along the new axis
    if (here < lim - 20) opts.push({ axis: other, sign: 1, road: r, turn: true });
    if (here > -lim + 20) opts.push({ axis: other, sign: -1, road: r, turn: true });
    if (!opts.length) { b.sign = -b.sign; return; }
    let choice;
    if (b.state === 'flee') {
      let ax = nodeX - p.x, az = nodeZ - p.z;
      const l = Math.hypot(ax, az) || 1; ax /= l; az /= l;
      let bs = -1e9;
      for (const o of opts) {
        const dx = o.axis === 'x' ? o.sign : 0, dz = o.axis === 'z' ? o.sign : 0;
        const s = dx * ax + dz * az + rand(0, 0.55) + (o.turn ? 0 : 0.15);
        if (s > bs) { bs = s; choice = o; }
      }
    } else choice = Math.random() < 0.62 ? opts[0] : pick(opts);
    if (!choice) choice = opts[0];
    if (choice.turn) {
      const side = Math.sign((axisZ ? b.z : b.x) - city.roadC[r]) || (Math.random() < 0.5 ? -1 : 1);
      b.axis = choice.axis; b.sign = choice.sign; b.road = r;
      const half = city.roadHalf[r];
      if (b.state === 'flee' && b.onRoad) b.off = rand(-1, 1) * Math.max(1, half - 1.5);
      else b.off = (r === 0 ? 1 : r === NB ? -1 : (Math.random() < 0.5 ? -1 : 1)) * (half + rand(1.6, 3.2));
    } else { b.sign = choice.sign; }
  }

  updateInflate(b, dt) {
    const game = this.game, fx = game.fx, R = b.react, md = this.T.gpt.md;
    R.t += dt;
    const k = clamp(R.t / R.dur, 0, 1);
    const e = k * k * (3 - 2 * k);
    R.k = 1 + 3.4 * e + Math.sin(R.t * (16 + 30 * k)) * 0.05 * (1 + 3 * k);
    b.y = damp(b.y, game.destruction.groundAt(b.x, b.z) + e * 1.6, 6, dt);
    b.speed = 0;
    b.phase += dt * 20;
    // warning pulses + heat glow
    R.pulse -= dt;
    if (R.pulse <= 0) { R.pulse = lerp(0.62, 0.16, k); fx.ring(b.x, game.destruction.groundAt(b.x, b.z), b.z, 22 + 40 * k, 0.5, 3, 0.4, 0.15); }
    const cy = b.y + 1.2 * R.k * b.scale;
    game.particles.spawn({ x: b.x, y: cy, z: b.z, life: 0.12, s0: 2.5 * R.k, s1: 3.4 * R.k, type: PT.GLOW, r: 2 + 7 * k, g: 0.5 + 1.2 * k, b: 0.2, a: 0.35 + 0.5 * k, add: 1, fin: 0.3 });
    if (Math.random() < dt * (6 + 40 * k)) fx.sparks(b.x, cy, b.z, 1, 8 + 10 * k, 7, 3, 1, 10, 0.06, 0.5);
    fx.shakeAt(b.x, b.y, b.z, 0.03 + 0.1 * k, 60);
    if (R.t >= R.dur) this.gptExplode(b);
  }

  /** Write the six instanced part matrices of one robot. */
  writeBot(b, T, md, dt) {
    const R = b.react;
    const k = b.scale * (b.grow < 1 ? 1 - Math.pow(1 - b.grow, 3) * 1 + Math.sin(b.grow * Math.PI) * 0.25 : 1) * (R ? R.k : 1);
    const slot = b.slot;
    const flee = b.state === 'flee';
    const sp = clamp(b.speed / 6, 0, 1.2);
    const s = Math.sin(b.phase), c = Math.cos(b.phase);
    const inflate = R && R.kind === 'inflate';
    const bob = inflate ? 0 : Math.abs(c) * 0.07 * (0.3 + sp);
    _e.set(inflate ? Math.sin(R.t * 9) * 0.06 : b.tilt, b.yaw, inflate ? Math.sin(R.t * 7.3) * 0.08 : s * 0.05 * sp);
    _q.setFromEuler(_e);
    _root.compose(_p.set(b.x, b.y + bob * k, b.z), _q, _s.set(k, k, k));
    // hit flash / heat tint
    let cr = 1, cg = 1, cb = 1;
    if (inflate) { const h = clamp(R.t / R.dur, 0, 1); cr = 1 + 2.2 * h; cg = 1 - 0.55 * h; cb = 1 - 0.7 * h; }
    _c.setRGB(cr, cg, cb);
    const put = (im, lx, ly, lz, rx, rz, sx = 1) => {
      _le.set(rx, 0, rz); _lq.setFromEuler(_le);
      _l.compose(_p.set(lx, ly, lz), _lq, sx === 1 ? _one : _s.set(sx, sx, sx));
      _m.multiplyMatrices(_root, _l);
      im.setMatrixAt(slot, _m);
      if (inflate || b._tint) im.setColorAt(slot, _c);
    };
    b._tint = inflate;
    const swing = s * (0.35 + 0.65 * sp);
    put(T.body, 0, 0, 0, 0, 0);
    put(T.head, 0, md.headY, 0, inflate ? 0 : (flee ? -0.12 : Math.sin(b.phase * 0.31 + b.seed) * 0.06), inflate ? 0 : Math.sin(b.phase * 0.23 + b.seed) * 0.08);
    const spread = inflate ? 0.9 : 0;
    put(T.legL, md.hip[0], md.hip[1], 0, swing * 0.95, spread * 0.4);
    put(T.legR, -md.hip[0], md.hip[1], 0, -swing * 0.95, -spread * 0.4);
    if (flee) {
      // arms up in panic
      put(T.armL, md.sh[0], md.sh[1], 0, Math.PI + Math.sin(b.phase * 1.7) * 0.45, -0.35 - Math.sin(b.phase * 2.1) * 0.25);
      put(T.armR, -md.sh[0], md.sh[1], 0, Math.PI + Math.cos(b.phase * 1.7) * 0.45, 0.35 + Math.cos(b.phase * 2.1) * 0.25);
    } else if (inflate) {
      put(T.armL, md.sh[0] * 0.92, md.sh[1], 0, Math.sin(b.phase) * 0.5, 1.5);
      put(T.armR, -md.sh[0] * 0.92, md.sh[1], 0, Math.cos(b.phase) * 0.5, -1.5);
    } else {
      put(T.armL, md.sh[0], md.sh[1], 0, -swing * 0.8, 0.06);
      put(T.armR, -md.sh[0], md.sh[1], 0, swing * 0.8, -0.06);
    }
  }

  updateVox(dt) {
    const V = this.vox, mesh = this.voxMesh;
    let any = false;
    for (let j = 0; j < V.cap; j++) {
      if (V.life[j] <= 0) continue;
      any = true;
      V.life[j] -= dt;
      if (V.life[j] <= 0) { mesh.setMatrixAt(j, ZERO); continue; }
      const p = j * 3;
      V.v[p + 1] -= 22 * dt;
      V.p[p] += V.v[p] * dt; V.p[p + 1] += V.v[p + 1] * dt; V.p[p + 2] += V.v[p + 2] * dt;
      const g = V.gy[j] + V.size[j] * 0.5;
      if (V.p[p + 1] < g) { V.p[p + 1] = g; V.v[p + 1] = -V.v[p + 1] * 0.42; V.v[p] *= 0.7; V.v[p + 2] *= 0.7; V.rot[j * 2 + 1] *= 0.6; }
      V.rot[j * 2] += V.rot[j * 2 + 1] * dt;
      const sz = V.size[j] * Math.min(1, V.life[j] * 3.5);
      _e.set(V.rot[j * 2], V.rot[j * 2] * 0.7, 0); _q.setFromEuler(_e);
      _m.compose(_p.set(V.p[p], V.p[p + 1], V.p[p + 2]), _q, _s.set(sz, sz, sz));
      mesh.setMatrixAt(j, _m);
    }
    if (any || this._voxDirty) mesh.instanceMatrix.needsUpdate = true;
    this._voxDirty = any;
  }
}
