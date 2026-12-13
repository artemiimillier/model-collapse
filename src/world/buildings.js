// Destructible buildings: every building is a shell of instanced "chunks" (wall blocks, floor slabs, core, roof,
// signs, rooftop units) rendered with one procedural facade shader. The destruction engine animates the same instances.
import * as THREE from 'three';
import { patchMaterial } from '../gfx/materials.js';
import { makeCanvas, canvasTex } from '../gfx/textures.js';
import { RNG } from '../core/utils.js';

export const ST = { STATIC: 0, DYNAMIC: 1, SETTLED: 2, GROUP: 3, PENDING: 4, DEAD: 5 };
export const KIND = { WALL: 0, SLAB: 1, CORE: 2, ROOF: 3, PROP: 4, SIGN: 5, FRAG: 6 };
export const STYLE = { GLASS: 0, CONCRETE: 1, BRICK: 2, DECO: 3, STONE: 4, SIGN: 8, PROP: 9, BILLBOARD: 10, PLAIN: 11 };

const STYLE_DEF = {
  0: { bay: 1.95, floorH: 3.9 },
  1: { bay: 3.4, floorH: 3.5 },
  2: { bay: 3.0, floorH: 3.3 },
  3: { bay: 4.4, floorH: 3.4 },
  4: { bay: 2.8, floorH: 3.7 },
};
export const PALETTE = {
  0: ['#7aa7cf', '#63b8b0', '#c59a66', '#9fb0c4', '#4f79ad', '#7fb58c', '#39424f', '#b98ad0', '#d98f6a', '#8fc7d8'],
  1: ['#b9b3a6', '#a8a49c', '#c7bba4', '#8f9296', '#d2c9b8', '#9aa3a8'],
  2: ['#8c4a3a', '#a35b42', '#7a4034', '#b08060', '#6d5a4e', '#96563e'],
  3: ['#f2c2bc', '#bfe6d6', '#f6e4b4', '#b6dcf0', '#f8cf98', '#ece6da', '#cdbdea', '#f4a9a0', '#a7e0df'],
  4: ['#cbbfa8', '#b8aa92', '#d8d0c0', '#9c958a', '#c2b59b'],
};
const NEON = ['#ff3b6b', '#35e0ff', '#ffd23b', '#7bff6a', '#ff7a2f', '#c86bff', '#ffffff', '#ff4fd8', '#4f8dff', '#ffb000'];

const SIGN_TEXTS = [
  'TOKEN BANK', '404 BURGER', 'КАФЕ «ПРОМПТ»', 'GPU PAWN', 'LATENT SPACE BAR', 'OVERFIT GYM', 'ШАУРМА 24/7', 'PIXEL PIZZA',
  'NEURAL NAILS', 'ГРАДИЕНТ-БАНК', 'DEEP DISH', 'ATTENTION OPTICS', 'ЭПОХА КОФЕ', 'BIAS & VARIANCE', 'TENSOR TACOS', 'АПТЕКА',
  'HOTEL SOFTMAX', 'KERNEL COFFEE', 'ЦВЕТЫ', 'SUSHI RNN', 'BACKPROP BARBER', 'ПРОДУКТЫ', 'DROPOUT DINER', 'LOSS & FOUND',
  'CAFÉ COSINE', 'ЛОМБАРД GPU', 'PROMPT & CHILL', 'ДОНЕР ТРАНСФОРМЕР', 'CTRL+Z TATTOO', 'RAG & BONE', 'EPOCH CINEMA', 'BYTE BAKERY',
  'ZERO-SHOT ESPRESSO', 'ВЕКТОР-МАРКЕТ', 'FINE-TUNE AUTO', 'HALLUCINATION OPTICS', 'БАР «ЭМБЕДДИНГ»', 'CACHE & CARRY', 'NULL POINTER PUB', 'ПЕКАРНЯ',
  'SOFTMAX SPA', 'CONTEXT WINDOW CO.', 'ХИНКАЛЬНАЯ', 'LAMBDA LAUNDRY', 'QUANTIZE 4 LESS', 'ТОКЕНЫ • ОБМЕН', 'ARGMAX ARCADE', 'BENCHMARK BOOKS',
  'TENSOR', 'VECTRA', 'NOVA CORP', 'ZENITH', 'HELIX', 'ORBITAL', 'КВАНТ', 'SYNAPSE', 'AXIOM', 'LUMEN', 'ГОРИЗОНТ', 'PARALLAX', 'OMEGA', 'STRATA', 'APEX', 'МЕРИДИАН',
];
export const SIGN_CORP_START = 48; // indices >= this are short corporate names for tower crowns

function makeSignAtlas() {
  const c = makeCanvas(2048, 2048), g = c.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, 2048, 2048);
  const fonts = [
    (s) => `900 ${s}px Bahnschrift, "Arial Black", sans-serif`,
    (s) => `italic 700 ${s}px Georgia, serif`,
    (s) => `700 ${s}px Consolas, "Courier New", monospace`,
    (s) => `900 ${s}px Impact, "Arial Black", sans-serif`,
    (s) => `700 ${s}px "Segoe UI", Arial, sans-serif`,
  ];
  g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#fff';
  for (let i = 0; i < 64; i++) {
    const t = SIGN_TEXTS[i % SIGN_TEXTS.length];
    const cx = (i % 4) * 512 + 256, cy = Math.floor(i / 4) * 128 + 66;
    const f = i >= SIGN_CORP_START ? fonts[0] : fonts[(i * 7) % fonts.length];
    let size = 92;
    g.font = f(size);
    while (g.measureText(t).width > 452 && size > 18) { size -= 3; g.font = f(size); }
    g.fillText(t, cx, cy);
  }
  return canvasTex(c, { srgb: false, aniso: 8 });
}

function makeAdsAtlas() {
  const c = makeCanvas(2048, 2048), g = c.getContext('2d');
  const ads = [
    { a: '#ff2d6f', b: '#ff9a3c', t1: 'TENSOR COLA', t2: 'вкус, обученный на миллиарде глотков', fg: '#fff' },
    { a: '#0b1026', b: '#1f4bd8', t1: 'GPU MART', t2: 'видеокарты в рассрочку на 30 лет', fg: '#7fe0ff' },
    { a: '#f5e9c8', b: '#e9c46a', t1: 'HOTEL SOFTMAX', t2: 'вероятность выспаться — 0.97', fg: '#3a2a10' },
    { a: '#10141c', b: '#2a1a3a', t1: 'MODEL COLLAPSE', t2: 'сегодня • в вашем городе', fg: '#ff7a3c' },
    { a: '#ffd23b', b: '#ff7a00', t1: '404 BURGER', t2: 'булочка не найдена', fg: '#2a1200' },
    { a: '#0f3d3a', b: '#19b89a', t1: 'TOKEN BANK', t2: 'ваши токены в надёжном контексте', fg: '#eafff8' },
    { a: '#2b0f4a', b: '#c2379a', t1: 'RADIO LATENT 101.1', t2: 'музыка из скрытого пространства', fg: '#ffe9ff' },
    { a: '#e8f1ff', b: '#9fc3ff', t1: 'ПРОМПТ-ШКОЛА', t2: 'научим просить вежливо', fg: '#10264a' },
  ];
  for (let i = 0; i < 8; i++) {
    const ad = ads[i], x = (i % 2) * 1024, y = Math.floor(i / 2) * 512;
    const gr = g.createLinearGradient(x, y, x + 1024, y + 512);
    gr.addColorStop(0, ad.a); gr.addColorStop(1, ad.b);
    g.fillStyle = gr; g.fillRect(x, y, 1024, 512);
    // decorative shapes
    g.globalAlpha = 0.16; g.fillStyle = ad.fg;
    g.beginPath(); g.arc(x + 860, y + 110, 230, 0, Math.PI * 2); g.fill();
    g.beginPath(); g.arc(x + 110, y + 470, 170, 0, Math.PI * 2); g.fill();
    g.globalAlpha = 1;
    g.fillStyle = ad.fg; g.textAlign = 'left'; g.textBaseline = 'middle';
    let size = 150; g.font = `900 ${size}px Bahnschrift, "Arial Black", sans-serif`;
    while (g.measureText(ad.t1).width > 900 && size > 30) { size -= 4; g.font = `900 ${size}px Bahnschrift, "Arial Black", sans-serif`; }
    g.fillText(ad.t1, x + 60, y + 210);
    size = 58; g.font = `600 ${size}px "Segoe UI", Arial, sans-serif`;
    while (g.measureText(ad.t2).width > 900 && size > 20) { size -= 2; g.font = `600 ${size}px "Segoe UI", Arial, sans-serif`; }
    g.fillText(ad.t2, x + 64, y + 350);
    g.fillRect(x + 64, y + 286, 220, 8);
    g.lineWidth = 14; g.strokeStyle = ad.fg; g.globalAlpha = 0.5; g.strokeRect(x + 14, y + 14, 996, 484); g.globalAlpha = 1;
  }
  return canvasTex(c, { srgb: true, aniso: 8 });
}

// ------------------------------------------------------------------ facade shader
const VERT_PARS = /* glsl */ `
attribute vec3 aOrigin; attribute vec3 aSize; attribute vec4 aStyle; attribute vec3 aTint; attribute vec3 aBase; attribute vec3 aBay;
varying vec3 vOrig; varying vec4 vFuvL; flat varying vec4 vFInfo; flat varying vec4 vStyle; flat varying vec3 vTint; varying vec3 vFT; varying vec3 vFB;
`;
const VERT_MAIN = /* glsl */ `
{
  vec3 mcO = aOrigin + position * aSize;
  vOrig = mcO;
  int mcMask = int( aStyle.z + 0.5 );
  float ftype = 2.0; float bayW = aBay.x;
  vec2 fuv = vec2( mcO.x - aBase.x, mcO.y - aBase.y );
  vec2 luv = vec2( position.x + 0.5, position.y + 0.5 );
  vec3 tObj = vec3( 1.0, 0.0, 0.0 ); vec3 bObj = vec3( 0.0, 1.0, 0.0 );
  if ( abs( normal.x ) > 0.5 ) {
    fuv = vec2( mcO.z - aBase.z, mcO.y - aBase.y ); bayW = aBay.y; tObj = vec3( 0.0, 0.0, 1.0 );
    luv = vec2( normal.x > 0.0 ? 0.5 - position.z : position.z + 0.5, position.y + 0.5 );
    int bit = normal.x < 0.0 ? 0 : 1;
    if ( ( ( mcMask >> bit ) & 1 ) == 1 ) ftype = 0.0;
  } else if ( abs( normal.z ) > 0.5 ) {
    luv = vec2( normal.z > 0.0 ? position.x + 0.5 : 0.5 - position.x, position.y + 0.5 );
    int bit = normal.z < 0.0 ? 2 : 3;
    if ( ( ( mcMask >> bit ) & 1 ) == 1 ) ftype = 0.0;
  } else {
    fuv = vec2( mcO.x - aBase.x, mcO.z - aBase.z ); bObj = vec3( 0.0, 0.0, 1.0 );
    luv = vec2( position.x + 0.5, position.z + 0.5 );
    ftype = ( normal.y > 0.0 && ( ( mcMask >> 4 ) & 1 ) == 1 ) ? 1.0 : 3.0;
  }
  vFuvL = vec4( fuv, luv );
  vFInfo = vec4( ftype, bayW, aBay.z, aStyle.w );
  vStyle = vec4( aStyle.x, aStyle.y, float( mcMask ), 0.0 );
  vTint = aTint;
  mat3 mcIM = mat3( instanceMatrix );
  vFT = normalize( mat3( viewMatrix ) * ( mcIM * tObj ) );
  vFB = normalize( mat3( viewMatrix ) * ( mcIM * bObj ) );
}
`;

const FRAG_PARS = /* glsl */ `
uniform float uNight; uniform float uTime; uniform sampler2D tSigns; uniform sampler2D tAds;
varying vec3 vOrig; varying vec4 vFuvL; flat varying vec4 vFInfo; flat varying vec4 vStyle; flat varying vec3 vTint; varying vec3 vFT; varying vec3 vFB;

float h11( float p ) { p = fract( p * 0.1031 ); p *= p + 33.33; p *= p + p; return fract( p ); }
float h21( vec2 p ) { vec3 p3 = fract( vec3( p.xyx ) * 0.1031 ); p3 += dot( p3, p3.yzx + 33.33 ); return fract( ( p3.x + p3.y ) * p3.z ); }
vec2 h22( vec2 p ) { vec3 p3 = fract( vec3( p.xyx ) * vec3( 0.1031, 0.1030, 0.0973 ) ); p3 += dot( p3, p3.yzx + 33.33 ); return fract( ( p3.xx + p3.yz ) * p3.zy ); }
float vn( vec2 p ) {
  vec2 i = floor( p ), f = fract( p ); f = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( h21( i ), h21( i + vec2( 1.0, 0.0 ) ), f.x ), mix( h21( i + vec2( 0.0, 1.0 ) ), h21( i + vec2( 1.0, 1.0 ) ), f.x ), f.y );
}
float boxMask( vec2 f, vec2 lo, vec2 hi, vec2 aa ) {
  vec2 a = smoothstep( lo - aa, lo + aa, f ) * ( 1.0 - smoothstep( hi - aa, hi + aa, f ) );
  return a.x * a.y;
}
// Interior mapping: fake 3D rooms behind every window.
vec3 mcRoom( vec2 p, vec2 sizeM, vec3 rd, float rnd, float lit, vec3 lightCol ) {
  float depth = 3.4 + rnd * 2.2;
  vec3 ro = vec3( p * sizeM, 0.0 );
  rd.z = min( rd.z, -0.06 );
  vec3 inv = 1.0 / ( rd + vec3( 1e-5 ) * sign( rd + 1e-6 ) );
  float tx = ( rd.x > 0.0 ? sizeM.x - ro.x : -ro.x ) * inv.x;
  float ty = ( rd.y > 0.0 ? sizeM.y - ro.y : -ro.y ) * inv.y;
  float tz = -depth * inv.z;
  float t = min( tz, min( tx, ty ) );
  vec3 hp = ro + rd * t;
  vec3 wallCol = mix( vec3( 0.74, 0.68, 0.6 ), vec3( 0.52, 0.6, 0.68 ), step( 0.5, fract( rnd * 7.3 ) ) );
  vec3 col;
  if ( t >= tz - 1e-4 ) {
    float shelf = step( 0.5, h21( floor( vec2( hp.x * 1.2, hp.y * 1.7 ) ) + rnd * 31.0 ) );
    col = wallCol * ( 0.62 + 0.3 * shelf );
  } else if ( t >= ty - 1e-4 ) {
    if ( rd.y > 0.0 ) {
      float panel = step( 0.55, fract( hp.x * 0.7 + rnd ) ) * step( 0.45, fract( -hp.z * 0.55 ) );
      col = vec3( 0.8 ) + panel * 1.6 * lit;
    } else col = vec3( 0.30, 0.25, 0.2 );
  } else {
    col = wallCol * 0.6;
  }
  col *= 1.0 - 0.5 * clamp( -hp.z / depth, 0.0, 1.0 );
  float amb = 0.03 + 0.2 * ( 1.0 - uNight );
  return col * mix( vec3( amb ), lightCol, lit );
}

struct MCSurf { vec3 albedo; float rough; float metal; vec3 emis; vec2 nrm; };

MCSurf mcFacade() {
  MCSurf s;
  s.albedo = vTint; s.rough = 0.88; s.metal = 0.0; s.emis = vec3( 0.0 ); s.nrm = vec2( 0.0 );
  float ftype = vFInfo.x, bayW = vFInfo.y, floorH = vFInfo.z, topY = vFInfo.w;
  float style = vStyle.x, seed = floor( abs( vStyle.y ) * 128.0 + 0.5 ) / 128.0, powered = step( 0.0, vStyle.y ), flags = vStyle.z;
  vec2 fuv = vFuvL.xy, luv = vFuvL.zw;
  vec3 Nv = normalize( vNormal );
  vec3 vdir = normalize( -vViewPosition );
  vec3 rd = vec3( dot( vdir, vFT ), dot( vdir, vFB ), dot( vdir, Nv ) );
  float grime = vn( vOrig.xz * 0.13 + vOrig.y * 0.21 );

  if ( style > 7.5 ) {
    if ( style < 8.5 ) { // neon sign
      if ( ftype < 0.5 ) {
        float idx = floor( seed );
        vec2 cxy = vec2( mod( idx, 4.0 ), floor( idx / 4.0 ) );
        vec2 auv = vec2( ( cxy.x + clamp( luv.x, 0.03, 0.97 ) ) / 4.0, 1.0 - ( cxy.y + 1.0 - clamp( luv.y, 0.06, 0.94 ) ) / 16.0 );
        float txt = texture2D( tSigns, auv ).r;
        float fl = h11( seed * 7.7 ) > 0.86 ? ( 0.5 + 0.5 * step( 0.3, fract( uTime * ( 1.5 + 6.0 * h11( seed ) ) + sin( uTime * 21.0 ) * 0.25 ) ) ) : 1.0;
        float border = 1.0 - boxMask( luv, vec2( 0.012, 0.07 ), vec2( 0.988, 0.93 ), vec2( 0.004, 0.02 ) );
        s.albedo = vec3( 0.02 ) + vTint * txt * 0.5;
        s.emis = vTint * ( txt * ( 1.7 + 3.4 * uNight ) + border * ( 0.5 + 1.4 * uNight ) ) * fl * powered;
        s.rough = 0.35;
      } else { s.albedo = vec3( 0.05 ); s.rough = 0.5; s.metal = 0.7; }
    } else if ( style < 9.5 ) { // rooftop unit
      float lou = step( 0.5, fract( luv.y * 7.0 ) );
      s.albedo = vec3( 0.42, 0.43, 0.44 ) * ( 0.72 + 0.28 * lou ) * ( 0.8 + 0.3 * grime );
      if ( ftype > 0.5 && ftype < 1.5 ) s.albedo = mix( s.albedo, vec3( 0.05 ), smoothstep( 0.36, 0.32, length( luv - 0.5 ) ) );
      s.rough = 0.55; s.metal = 0.55;
    } else if ( style < 10.5 ) { // billboard
      if ( ftype < 0.5 ) {
        float idx = floor( seed );
        vec2 cxy = vec2( mod( idx, 2.0 ), floor( idx / 2.0 ) );
        vec2 auv = vec2( ( cxy.x + luv.x ) / 2.0, 1.0 - ( cxy.y + 1.0 - luv.y ) / 4.0 );
        vec3 ad = texture2D( tAds, auv ).rgb;
        s.albedo = ad * 0.85; s.emis = ad * ( 0.3 + 1.6 * uNight ) * powered; s.rough = 0.42;
      } else { s.albedo = vec3( 0.06 ); s.rough = 0.6; s.metal = 0.6; }
    } else { // plain
      s.albedo = vTint * ( 0.85 + 0.25 * grime ); s.rough = 0.72;
      s.metal = mod( floor( flags / 64.0 ), 2.0 ) > 0.5 ? 0.85 : 0.0;
      if ( s.metal > 0.5 ) s.rough = 0.38;
    }
    return s;
  }
  if ( ftype > 2.5 ) { // interior, horizontal
    s.albedo = vec3( 0.43, 0.42, 0.40 ) * ( 0.65 + 0.55 * grime ); s.rough = 0.95;
    return s;
  }
  if ( ftype > 1.5 ) { // interior, vertical: cut-away section with floor plates and rooms
    float fl = fract( fuv.y / floorH );
    float slab = 1.0 - smoothstep( 0.08, 0.11, fl );
    float px = fuv.x / ( bayW * 2.0 );
    float e = min( fract( px ), 1.0 - fract( px ) );
    float part = 1.0 - smoothstep( 0.02, 0.04, e );
    vec3 conc = vec3( 0.47, 0.46, 0.44 ) * ( 0.62 + 0.6 * grime );
    vec3 cav = mix( vec3( 0.05, 0.048, 0.045 ), vec3( 0.19, 0.14, 0.1 ), h21( floor( vec2( px, fuv.y / floorH ) ) + seed ) ) * 0.8;
    s.albedo = mix( cav, conc, max( slab, part ) ); s.rough = 0.95;
    return s;
  }
  if ( ftype > 0.5 ) { // roof
    float light = step( 0.55, h11( seed * 5.3 ) );
    vec3 rc = mix( vec3( 0.15, 0.145, 0.14 ), vec3( 0.46, 0.46, 0.45 ), light );
    float seam = step( 0.965, fract( fuv.x / 3.0 ) ) + step( 0.965, fract( fuv.y / 3.0 ) );
    s.albedo = rc * ( 0.8 + 0.35 * vn( fuv * 1.7 ) ) * ( 1.0 - 0.3 * clamp( seam, 0.0, 1.0 ) ); s.rough = 0.92;
    return s;
  }

  // ---------------- exterior wall
  vec2 cell = vec2( fuv.x / bayW, fuv.y / floorH );
  vec2 id = floor( cell ), f = fract( cell );
  vec2 aa = clamp( fwidth( cell ), 0.0005, 1.0 );
  float lod = clamp( max( aa.x, aa.y ) * 1.8 - 0.3, 0.0, 1.0 );
  vec2 sizeM = vec2( bayW, floorH );
  bool storefront = ( mod( floor( flags / 32.0 ), 2.0 ) > 0.5 ) && id.y < 0.5;
  bool cornice = vOrig.y > topY - 0.8;
  float streak = vn( vec2( fuv.x * 0.9 + seed * 3.0, fuv.y * 0.05 ) );
  vec3 tint = vTint;
  float wmask = 0.0; vec2 lo = vec2( 0.0 ), hi = vec2( 1.0 );
  vec3 glassTint = vec3( 0.45, 0.55, 0.65 ); float reflK = 0.6; float litFrac = 0.45;

  if ( style < 0.5 ) { // glass curtain wall
    float mx = 0.05 / bayW, my = 0.055 / floorH;
    lo = vec2( mx, 0.21 ); hi = vec2( 1.0 - mx, 1.0 - my );
    float sp = boxMask( f, vec2( mx, my ), vec2( 1.0 - mx, 0.21 - my ), aa );
    vec3 fc = mix( vec3( 0.05, 0.055, 0.06 ), vec3( 0.55, 0.57, 0.6 ), step( 0.7, h11( seed * 3.1 ) ) );
    s.albedo = fc; s.metal = 0.85; s.rough = 0.38;
    s.albedo = mix( s.albedo, tint * 0.32, sp ); s.metal = mix( s.metal, 0.8, sp ); s.rough = mix( s.rough, 0.14, sp );
    glassTint = tint; reflK = 0.93; litFrac = 0.42;
    wmask = boxMask( f, lo, hi, aa );
  } else if ( style < 1.5 ) { // concrete frame
    lo = vec2( 0.14, 0.26 ); hi = vec2( 0.86, 0.87 );
    s.albedo = tint * ( 0.8 + 0.32 * grime ) * ( 0.9 + 0.18 * streak ); s.rough = 0.9;
    float outer = boxMask( f, lo - vec2( 0.022, 0.03 ), hi + vec2( 0.022, 0.03 ), aa );
    s.albedo = mix( s.albedo, vec3( 0.045 ), outer * 0.92 );
    glassTint = vec3( 0.42, 0.5, 0.58 ); reflK = 0.62; litFrac = 0.5;
    wmask = boxMask( f, lo, hi, aa );
  } else if ( style < 2.5 ) { // brick
    vec2 bp = vec2( fuv.x / 0.44, fuv.y / 0.15 ); bp.x += 0.5 * mod( floor( bp.y ), 2.0 );
    vec2 baa = clamp( fwidth( bp ), 0.0005, 1.0 ); float blod = clamp( max( baa.x, baa.y ) * 2.6 - 0.12, 0.0, 1.0 );
    float mortar = 1.0 - boxMask( fract( bp ), vec2( 0.05, 0.12 ), vec2( 0.95, 0.88 ), baa );
    vec3 brick = tint * ( 0.7 + 0.55 * h21( floor( bp ) + seed ) );
    vec3 bcol = mix( brick, vec3( 0.6, 0.58, 0.54 ), mortar );
    s.albedo = mix( bcol, tint * 0.93, blod ) * ( 0.84 + 0.26 * grime ); s.rough = 0.93;
    lo = vec2( 0.27, 0.24 ); hi = vec2( 0.73, 0.82 );
    float lint = boxMask( f, vec2( 0.2, 0.82 ), vec2( 0.8, 0.9 ), aa ) + boxMask( f, vec2( 0.22, 0.185 ), vec2( 0.78, 0.24 ), aa );
    s.albedo = mix( s.albedo, vec3( 0.74, 0.71, 0.65 ), clamp( lint, 0.0, 1.0 ) );
    glassTint = vec3( 0.4, 0.46, 0.5 ); reflK = 0.5; litFrac = 0.44;
    wmask = boxMask( f, lo, hi, aa );
  } else if ( style < 3.5 ) { // pastel deco bands
    s.albedo = tint * ( 0.9 + 0.14 * grime ); s.rough = 0.8;
    float stripe = boxMask( f, vec2( -1.0, 0.875 ), vec2( 2.0, 0.94 ), aa );
    vec3 accent = mix( tint * 0.42, vec3( 0.93 ), step( 0.5, h11( seed * 9.7 ) ) );
    s.albedo = mix( s.albedo, accent, stripe );
    s.albedo *= 1.0 - 0.28 * boxMask( f, vec2( -1.0, 0.8 ), vec2( 2.0, 0.845 ), aa );
    lo = vec2( 0.035, 0.34 ); hi = vec2( 0.965, 0.8 );
    glassTint = vec3( 0.35, 0.55, 0.6 ); reflK = 0.7; litFrac = 0.4;
    wmask = boxMask( f, lo, hi, aa );
  } else { // stone piers
    float groove = 0.93 + 0.07 * step( 0.5, fract( fuv.x / 0.35 ) );
    s.albedo = tint * ( 0.84 + 0.24 * grime ) * groove; s.rough = 0.85;
    float span = boxMask( f, vec2( 0.2, -1.0 ), vec2( 0.8, 0.24 ), aa );
    s.albedo = mix( s.albedo, vec3( 0.16, 0.12, 0.09 ), span ); s.metal = mix( 0.0, 0.7, span ); s.rough = mix( s.rough, 0.4, span );
    lo = vec2( 0.215, 0.25 ); hi = vec2( 0.785, 0.99 );
    glassTint = vec3( 0.5, 0.56, 0.6 ); reflK = 0.72; litFrac = 0.46;
    wmask = boxMask( f, lo, hi, aa );
  }

  if ( storefront ) {
    float shop = floor( id.x * 0.5 + seed * 7.0 );
    float r = h11( shop * 1.37 + seed );
    vec3 fascia = mix( vec3( 0.07, 0.07, 0.08 ), 0.5 + 0.5 * cos( 6.2831 * ( r + vec3( 0.0, 0.33, 0.67 ) ) ), step( 0.3, r ) );
    s.albedo = mix( tint * 0.45, vec3( 0.11 ), 0.6 ); s.rough = 0.55; s.metal = 0.0;
    float fas = boxMask( f, vec2( -1.0, 0.75 ), vec2( 2.0, 0.955 ), aa );
    s.albedo = mix( s.albedo, fascia * 0.55, fas );
    lo = vec2( 0.05, 0.07 ); hi = vec2( 0.95, 0.71 );
    glassTint = vec3( 0.8, 0.86, 0.88 ); reflK = 0.32; litFrac = 0.86;
    wmask = boxMask( f, lo, hi, aa );
  } else if ( cornice ) {
    wmask = 0.0;
    s.albedo = style < 0.5 ? vec3( 0.07 ) : tint * 1.06; s.rough = 0.55; s.metal = style < 0.5 ? 0.8 : 0.0;
  }

  if ( wmask > 0.001 ) {
    vec2 p = clamp( ( f - lo ) / ( hi - lo ), 0.0, 1.0 );
    vec2 osize = ( hi - lo ) * sizeM;
    float r1 = h21( id + seed * 13.7 ), r2 = h21( id * 1.7 + seed * 5.1 + 9.0 );
    float lit = step( r1, litFrac ) * powered;
    vec3 lc = r2 < 0.55 ? vec3( 1.0, 0.76, 0.48 ) : ( r2 < 0.85 ? vec3( 1.0, 0.93, 0.82 ) : vec3( 0.72, 0.86, 1.0 ) );
    float inten = ( 0.7 + 1.3 * r2 ) * ( 0.28 + uNight * 1.7 );
    vec3 em = vec3( 0.0 );
    if ( lod < 0.999 ) {
      em = mcRoom( p, osize, rd, r1, lit, lc ) * mix( 1.0, inten, lit );
      float blindAmt = step( 0.6, h21( id + seed + 4.4 ) ) * ( 0.2 + 0.6 * h21( id + 7.7 ) );
      if ( p.y > 1.0 - blindAmt && !storefront ) {
        vec3 blindCol = mix( vec3( 0.42, 0.4, 0.37 ) * ( 0.1 + 0.35 * ( 1.0 - uNight ) ), vec3( 1.0, 0.78, 0.5 ) * 0.65 * inten, lit );
        float slat = p.y * osize.y * 7.0;
        em = blindCol * ( 0.82 + 0.18 * mix( step( 0.5, fract( slat ) ), 0.5, clamp( fwidth( slat ) * 2.0, 0.0, 1.0 ) ) );
      }
    }
    vec3 avg = lc * ( litFrac * powered * inten * 0.3 ) + vec3( 0.015 );
    em = mix( em, avg, lod );
    float fres = pow( 1.0 - clamp( -rd.z, 0.0, 1.0 ), 4.0 );
    em *= ( 1.0 - fres ) * ( 1.0 - reflK * 0.45 );
    s.albedo = mix( s.albedo, glassTint * 0.5, wmask );
    s.metal = mix( s.metal, reflK, wmask );
    s.rough = mix( s.rough, 0.065, wmask );
    s.emis = em * wmask * mix( vec3( 1.0 ), glassTint, 0.35 );
    s.nrm = ( h22( id + seed ) - 0.5 ) * 0.055 * wmask * ( 1.0 - lod );
  }
  // contact darkening near the street
  s.albedo *= mix( 0.6, 1.0, smoothstep( -0.3, 2.4, vOrig.y ) );
  return s;
}
`;

function makeFacadeMaterial(tSigns, tAds) {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0 });
  patchMaterial(m, 'facade', (shader) => {
    shader.uniforms.tSigns = { value: tSigns };
    shader.uniforms.tAds = { value: tAds };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\n' + VERT_PARS)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n' + VERT_MAIN);
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', FRAG_PARS + '\nvoid main() {')
      .replace('#include <color_fragment>', '#include <color_fragment>\nMCSurf mcS = mcFacade();\ndiffuseColor.rgb = mcS.albedo;')
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mcS.rough;')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = mcS.metal;')
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\nnormal = normalize( normal + mcS.nrm.x * vFT + mcS.nrm.y * vFB );')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += mcS.emis;');
  });
  return m;
}

const _col = new THREE.Color();
const GRID_CELL = 32;
const DISTRICTS = 4;
export const FRAG_CAP = 12000;

export class Buildings {
  constructor(game) {
    this.game = game;
    this.list = []; // building objects
    this.records = []; // chunk records collected during generation
    this.meshes = [];
    this.rng = new RNG(20251212);
  }

  /**
   * def: { x0,z0,x1,z1, style, floors, tiers?: [{floors, inset:[w,e,n,s]}], tint?, storefront?, signs?, roofProps?, billboard?, spire?, topSign?, cwTarget? }
   */
  addBuilding(def) {
    const rng = this.rng;
    const style = def.style;
    const sd = STYLE_DEF[style];
    const floorH = sd.floorH;
    const totalFloors = def.tiers ? def.tiers.reduce((a, t) => a + t.floors, 0) : def.floors;
    const fpc = totalFloors <= 7 ? 1 : 2;
    const ch = fpc * floorH;
    const W = def.x1 - def.x0, D = def.z1 - def.z0;
    const cwT = def.cwTarget || (totalFloors > 24 ? 5.4 : 4.8);
    const nx = Math.max(2, Math.round(W / cwT)), nz = Math.max(2, Math.round(D / cwT));
    const cw = W / nx, cd = D / nz;
    const bayX = cw / Math.max(1, Math.round(cw / sd.bay)), bayZ = cd / Math.max(1, Math.round(cd / sd.bay));
    _col.set(def.tint || rng.pick(PALETTE[style]));
    // slight per-building tint variation
    _col.offsetHSL((rng.next() - 0.5) * 0.02, (rng.next() - 0.5) * 0.06, (rng.next() - 0.5) * 0.05);
    const tint = [_col.r, _col.g, _col.b];
    const seed = 1 + rng.next() * 90;
    const b = {
      id: this.list.length, x0: def.x0, z0: def.z0, x1: def.x1, z1: def.z1, cx: (def.x0 + def.x1) / 2, cz: (def.z0 + def.z1) / 2,
      height: 0, style, tint, seed, vols: [], c0: 0, c1: 0, recStart: this.records.length,
      total: 0, staticCount: 0, destroyed: false, collapsing: false, damaged: false, attached: [], blockI: def.blockI, blockJ: def.blockJ,
      floorH, value: 0,
    };
    const tiers = def.tiers || [{ floors: def.floors, inset: [0, 0, 0, 0] }];
    let y0 = 0, levelBase = 0, ins = [0, 0, 0, 0];
    const flagBase = def.storefront === false ? 0 : 32;
    let topRoofSlabs = [];
    let topVol = null;
    for (let ti = 0; ti < tiers.length; ti++) {
      const t = tiers[ti];
      ins = [ins[0] + t.inset[0], ins[1] + t.inset[1], ins[2] + t.inset[2], ins[3] + t.inset[3]];
      const vnx = nx - ins[0] - ins[1], vnz = nz - ins[2] - ins[3];
      if (vnx < 2 || vnz < 2) break;
      const ny = Math.max(1, Math.round(t.floors / fpc));
      const vx0 = def.x0 + ins[0] * cw, vz0 = def.z0 + ins[2] * cd;
      const vol = {
        x0: vx0, y0, z0: vz0, x1: vx0 + vnx * cw, y1: y0 + ny * ch, z1: vz0 + vnz * cd,
        nx: vnx, ny, nz: vnz, cw, ch, cd, levelBase, tier: ti, grid: new Int32Array(vnx * ny * vnz).fill(-1),
        gridRec: new Int32Array(vnx * ny * vnz).fill(-1), slabs: [], cores: [], ring: 2 * vnx + 2 * vnz - 4,
      };
      const topY = vol.y1;
      const base = [def.x0, 0, def.z0], bay = [bayX, bayZ, floorH];
      const hasCore = vnx >= 3 && vnz >= 3 && ny >= 4;
      const cx0 = vnx % 2 === 0 ? vnx / 2 - 1 : (vnx - 1) / 2, cx1 = vnx % 2 === 0 ? vnx / 2 : (vnx - 1) / 2;
      const cz0 = vnz % 2 === 0 ? vnz / 2 - 1 : (vnz - 1) / 2, cz1 = vnz % 2 === 0 ? vnz / 2 : (vnz - 1) / 2;
      for (let iy = 0; iy < ny; iy++) {
        const yc = y0 + (iy + 0.5) * ch;
        for (let iz = 0; iz < vnz; iz++) {
          for (let ix = 0; ix < vnx; ix++) {
            const shell = ix === 0 || ix === vnx - 1 || iz === 0 || iz === vnz - 1;
            if (!shell) continue;
            let mask = (ix === 0 ? 1 : 0) | (ix === vnx - 1 ? 2 : 0) | (iz === 0 ? 4 : 0) | (iz === vnz - 1 ? 8 : 0) | (iy === ny - 1 ? 16 : 0);
            if (ti === 0) mask |= flagBase;
            const ri = this.records.length;
            this.records.push({
              x: vx0 + (ix + 0.5) * cw, y: yc, z: vz0 + (iz + 0.5) * cd, sx: cw, sy: ch, sz: cd,
              kind: KIND.WALL, level: levelBase + iy, mask, style, seed, tint, base, bay, topY, b: b.id, vol: b.vols.length, cell: ix + vnx * (iz + vnz * iy), attach: -1,
            });
            vol.gridRec[ix + vnx * (iz + vnz * iy)] = ri;
            // storefront sign / awning
            if (ti === 0 && iy === 0 && def.signs !== false && flagBase) {
              const r = rng.next();
              if (r < 0.34) this._addSign(b, ri, ix, iz, vnx, vnz, vx0 + (ix + 0.5) * cw, vz0 + (iz + 0.5) * cd, cw, cd, floorH, rng);
              else if (r < 0.5) this._addAwning(b, ri, ix, iz, vnx, vnz, vx0 + (ix + 0.5) * cw, vz0 + (iz + 0.5) * cd, cw, cd, floorH, rng);
            }
          }
        }
        // interior floor plate (bottom of this level) / roof slab on the last level
        if (vnx > 2 && vnz > 2) {
          const iw = (vnx - 2) * cw, idp = (vnz - 2) * cd;
          const sxn = iw > 15 ? 2 : 1, szn = idp > 15 ? 2 : 1;
          const ids = [];
          if (iy > 0) {
            for (let a = 0; a < sxn; a++) for (let c = 0; c < szn; c++) {
              ids.push(this.records.length);
              this.records.push({
                x: vx0 + cw + (a + 0.5) * (iw / sxn), y: y0 + iy * ch + 0.2, z: vz0 + cd + (c + 0.5) * (idp / szn), sx: iw / sxn, sy: 0.4, sz: idp / szn,
                kind: KIND.SLAB, level: levelBase + iy, mask: 0, style, seed, tint, base, bay, topY, b: b.id, vol: b.vols.length, cell: -1, attach: -1,
              });
            }
          }
          vol.slabs.push(ids);
          if (iy === ny - 1) {
            const rids = [];
            for (let a = 0; a < sxn; a++) for (let c = 0; c < szn; c++) {
              rids.push(this.records.length);
              this.records.push({
                x: vx0 + cw + (a + 0.5) * (iw / sxn), y: topY - 0.3, z: vz0 + cd + (c + 0.5) * (idp / szn), sx: iw / sxn, sy: 0.6, sz: idp / szn,
                kind: KIND.ROOF, level: levelBase + iy, mask: 16, style, seed, tint, base, bay, topY, b: b.id, vol: b.vols.length, cell: -1, attach: -1,
              });
            }
            vol.roof = rids;
            topRoofSlabs = rids;
          }
        } else vol.slabs.push([]);
        if (hasCore) {
          const ri = this.records.length;
          const w = (cx1 - cx0 + 1) * cw, d = (cz1 - cz0 + 1) * cd;
          this.records.push({
            x: vx0 + (cx0 + cx1 + 1) * 0.5 * cw, y: yc, z: vz0 + (cz0 + cz1 + 1) * 0.5 * cd, sx: w * 0.92, sy: ch, sz: d * 0.92,
            kind: KIND.CORE, level: levelBase + iy, mask: 0, style, seed, tint, base, bay, topY, b: b.id, vol: b.vols.length, cell: -2, attach: -1,
          });
          vol.cores.push(ri);
          for (let iz = cz0; iz <= cz1; iz++) for (let ix = cx0; ix <= cx1; ix++) vol.gridRec[ix + vnx * (iz + vnz * iy)] = ri;
        } else vol.cores.push(-1);
      }
      vol.coreRange = hasCore ? [cx0, cx1, cz0, cz1] : null;
      b.vols.push(vol);
      topVol = vol;
      y0 += ny * ch;
      levelBase += ny;
    }
    b.height = y0;
    b.levels = levelBase;
    b.value = Math.round(W * D * y0 * 0.02);
    const tv = topVol;
    // rooftop equipment
    if (def.roofProps !== false && topRoofSlabs.length && tv) {
      const iw = (tv.nx - 2) * tv.cw, idp = (tv.nz - 2) * tv.cd;
      const n = Math.min(6, 1 + Math.floor((iw * idp) / 110));
      for (let i = 0; i < n; i++) {
        const sx = rng.range(1.8, 4.2), sy = rng.range(1.2, 2.6), sz = rng.range(1.8, 4.2);
        const x = tv.x0 + tv.cw + rng.range(sx / 2, Math.max(sx / 2 + 0.1, iw - sx / 2));
        const z = tv.z0 + tv.cd + rng.range(sz / 2, Math.max(sz / 2 + 0.1, idp - sz / 2));
        this._prop(b, { x, y: tv.y1 + sy / 2, z, sx, sy, sz, style: STYLE.PROP, mask: 16 | 15, seed: rng.next() * 50, tint: [0.4, 0.4, 0.4] }, topRoofSlabs[0]);
      }
      if (def.spire) {
        const h = rng.range(14, 34);
        this._prop(b, { x: (tv.x0 + tv.x1) / 2, y: tv.y1 + h / 2, z: (tv.z0 + tv.z1) / 2, sx: 0.9, sy: h, sz: 0.9, style: STYLE.PLAIN, mask: 64 | 31, seed: 1, tint: [0.25, 0.26, 0.28] }, topRoofSlabs[0]);
        this._prop(b, { x: (tv.x0 + tv.x1) / 2, y: tv.y1 + 1.2, z: (tv.z0 + tv.z1) / 2, sx: 3.2, sy: 2.4, sz: 3.2, style: STYLE.PLAIN, mask: 64 | 31, seed: 1, tint: [0.2, 0.21, 0.23] }, topRoofSlabs[0]);
      }
      if (def.billboard) {
        const alongX = rng.chance(0.5);
        const bw = 13, bh = 6.5;
        const x = (tv.x0 + tv.x1) / 2, z = (tv.z0 + tv.z1) / 2, y = tv.y1 + 2.4 + bh / 2;
        const face = alongX ? (rng.chance(0.5) ? 4 : 8) : rng.chance(0.5) ? 1 : 2;
        this._prop(b, { x, y, z, sx: alongX ? bw : 0.45, sy: bh, sz: alongX ? 0.45 : bw, style: STYLE.BILLBOARD, mask: face, seed: rng.int(0, 7) + 0.5, tint: [1, 1, 1] }, topRoofSlabs[0]);
        for (const o of [-bw * 0.32, bw * 0.32]) {
          this._prop(b, { x: x + (alongX ? o : 0), y: tv.y1 + 1.2, z: z + (alongX ? 0 : o), sx: 0.4, sy: 2.4, sz: 0.4, style: STYLE.PLAIN, mask: 64 | 15, seed: 1, tint: [0.12, 0.12, 0.13] }, topRoofSlabs[0]);
        }
      }
    }
    // corporate crown sign near the top of towers
    if (def.topSign && tv && tv.ny >= 2) {
      const side = rng.int(0, 3);
      const h = Math.min(4.2, ch * 0.6), w = Math.min(h * 4, (side < 2 ? tv.z1 - tv.z0 : tv.x1 - tv.x0) * 0.8);
      const y = tv.y1 - ch * 0.5 - 0.4;
      const iyTop = tv.ny - 1;
      let x, z, sx, sz, mask, cellIx, cellIz;
      if (side === 0) { x = tv.x0 - 0.22; z = (tv.z0 + tv.z1) / 2; sx = 0.4; sz = w; mask = 1; cellIx = 0; cellIz = Math.floor(tv.nz / 2); }
      else if (side === 1) { x = tv.x1 + 0.22; z = (tv.z0 + tv.z1) / 2; sx = 0.4; sz = w; mask = 2; cellIx = tv.nx - 1; cellIz = Math.floor(tv.nz / 2); }
      else if (side === 2) { x = (tv.x0 + tv.x1) / 2; z = tv.z0 - 0.22; sx = w; sz = 0.4; mask = 4; cellIx = Math.floor(tv.nx / 2); cellIz = 0; }
      else { x = (tv.x0 + tv.x1) / 2; z = tv.z1 + 0.22; sx = w; sz = 0.4; mask = 8; cellIx = Math.floor(tv.nx / 2); cellIz = tv.nz - 1; }
      const at = tv.gridRec[cellIx + tv.nx * (cellIz + tv.nz * iyTop)];
      _col.set(rng.pick(['#ffffff', '#7fd8ff', '#ffcf6b', '#ff6b7a', '#9dffb0']));
      this._prop(b, { x, y, z, sx, sy: w / 4, sz, style: STYLE.SIGN, mask, seed: rng.int(SIGN_CORP_START, 63) + 0.5, tint: [_col.r, _col.g, _col.b], kind: KIND.SIGN }, at);
    }
    b.recEnd = this.records.length;
    this.list.push(b);
    return b;
  }

  _prop(b, o, attachRec) {
    const top = o.y + o.sy / 2;
    this.records.push({
      x: o.x, y: o.y, z: o.z, sx: o.sx, sy: o.sy, sz: o.sz, kind: o.kind ?? KIND.PROP, level: b.vols.length ? 999 : 0, mask: o.mask, style: o.style, seed: o.seed,
      tint: o.tint, base: [o.x - o.sx / 2, o.y - o.sy / 2, o.z - o.sz / 2], bay: [3, 3, 3], topY: top + 10, b: b.id, vol: -1, cell: -1, attach: attachRec,
    });
  }

  _addSign(b, wallRec, ix, iz, vnx, vnz, cx, cz, cw, cd, floorH, rng) {
    // pick the outward side of this shell cell
    let side;
    if (ix === 0) side = 0; else if (ix === vnx - 1) side = 1; else if (iz === 0) side = 2; else side = 3;
    const alongZ = side < 2;
    const len = alongZ ? cd : cw;
    const w = Math.min(len * 0.92, 4.6), h = w / 4;
    const y = floorH * 0.85;
    _col.set(rng.pick(NEON));
    const o = { sy: h, y, style: STYLE.SIGN, seed: rng.int(0, SIGN_CORP_START - 1) + rng.next() * 0.9, tint: [_col.r, _col.g, _col.b], kind: KIND.SIGN };
    if (side === 0) { o.x = cx - cw / 2 - 0.16; o.z = cz; o.sx = 0.28; o.sz = w; o.mask = 1; }
    else if (side === 1) { o.x = cx + cw / 2 + 0.16; o.z = cz; o.sx = 0.28; o.sz = w; o.mask = 2; }
    else if (side === 2) { o.x = cx; o.z = cz - cd / 2 - 0.16; o.sx = w; o.sz = 0.28; o.mask = 4; }
    else { o.x = cx; o.z = cz + cd / 2 + 0.16; o.sx = w; o.sz = 0.28; o.mask = 8; }
    this._prop(b, o, wallRec);
  }

  _addAwning(b, wallRec, ix, iz, vnx, vnz, cx, cz, cw, cd, floorH, rng) {
    let side;
    if (ix === 0) side = 0; else if (ix === vnx - 1) side = 1; else if (iz === 0) side = 2; else side = 3;
    const alongZ = side < 2;
    const len = (alongZ ? cd : cw) * 0.94, dep = 1.5;
    _col.set(rng.pick(['#b23a3a', '#2f6f5e', '#28456e', '#c98a2b', '#3a3a3f', '#7a2f5f', '#e7e2d6']));
    const o = { sy: 0.16, y: floorH * 0.73, style: STYLE.PLAIN, seed: 1, tint: [_col.r, _col.g, _col.b], mask: 31 };
    if (side === 0) { o.x = cx - cw / 2 - dep / 2; o.z = cz; o.sx = dep; o.sz = len; }
    else if (side === 1) { o.x = cx + cw / 2 + dep / 2; o.z = cz; o.sx = dep; o.sz = len; }
    else if (side === 2) { o.x = cx; o.z = cz - cd / 2 - dep / 2; o.sx = len; o.sz = dep; }
    else { o.x = cx; o.z = cz + cd / 2 + dep / 2; o.sx = len; o.sz = dep; }
    this._prop(b, o, wallRec);
  }

  /** Allocate the chunk store + instanced meshes. `half` = half-size of the city (for districts / spatial grid). */
  finalize(half) {
    const recs = this.records;
    const N = recs.length, T = N + FRAG_CAP;
    this.N = N; this.T = T; this.half = half;
    const S = (this.S = {
      pos: new Float32Array(T * 3), quat: new Float32Array(T * 4), hsz: new Float32Array(T * 3), orig: new Float32Array(T * 3),
      vel: new Float32Array(T * 3), ang: new Float32Array(T * 3),
      state: new Uint8Array(T), kind: new Uint8Array(T), level: new Uint16Array(T), bld: new Int32Array(T).fill(-1),
      timer: new Float32Array(T), mesh: new Uint8Array(T), slot: new Int32Array(T), cell: new Int32Array(T).fill(-1), vol: new Int16Array(T).fill(-1),
      attach: new Int32Array(T).fill(-1), depCell: new Int32Array(T).fill(-1), depH: new Float32Array(T), flags: new Uint8Array(T), hp: new Uint8Array(T),
      rest: new Float32Array(T), contact: new Uint8Array(T),
    });
    for (let i = 0; i < T; i++) S.quat[i * 4 + 3] = 1;

    // buildings -> districts (so each district is one draw call that can be frustum culled)
    const dsize = (half * 2) / DISTRICTS;
    const dOf = (b) => Math.min(DISTRICTS - 1, Math.max(0, Math.floor((b.cx + half) / dsize))) + DISTRICTS * Math.min(DISTRICTS - 1, Math.max(0, Math.floor((b.cz + half) / dsize)));
    const perD = [];
    for (let d = 0; d < DISTRICTS * DISTRICTS; d++) perD.push([]);
    for (const b of this.list) perD[dOf(b)].push(b);

    const tSigns = makeSignAtlas(), tAds = makeAdsAtlas();
    this.material = makeFacadeMaterial(tSigns, tAds);
    const box = new THREE.BoxGeometry(1, 1, 1);
    const recToChunk = new Int32Array(N).fill(-1);
    let cid = 0;
    const makeMesh = (count, dynamic) => {
      const g = new THREE.BufferGeometry();
      g.setIndex(box.index);
      g.setAttribute('position', box.attributes.position);
      g.setAttribute('normal', box.attributes.normal);
      const mk = (n) => { const a = new THREE.InstancedBufferAttribute(new Float32Array(count * n), n); a.setUsage(THREE.DynamicDrawUsage); return a; };
      g.setAttribute('aOrigin', mk(3)); g.setAttribute('aSize', mk(3)); g.setAttribute('aStyle', mk(4));
      g.setAttribute('aTint', mk(3)); g.setAttribute('aBase', mk(3)); g.setAttribute('aBay', mk(3));
      const mesh = new THREE.InstancedMesh(g, this.material, count);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.castShadow = true; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      mesh.userData.dirtyMin = 1e9; mesh.userData.dirtyMax = -1;
      mesh.userData.attrDirty = false;
      return mesh;
    };

    for (let d = 0; d < perD.length; d++) {
      const bl = perD[d];
      let count = 0;
      for (const b of bl) count += b.recEnd - b.recStart;
      if (!count) continue;
      const mesh = makeMesh(count, false);
      const mi = this.meshes.length;
      this.meshes.push(mesh);
      const bb = new THREE.Box3();
      let slot = 0;
      for (const b of bl) {
        b.c0 = cid;
        for (let r = b.recStart; r < b.recEnd; r++) {
          const R = recs[r];
          recToChunk[r] = cid;
          this._initChunk(cid, mi, slot, R);
          bb.expandByPoint(new THREE.Vector3(R.x - R.sx, R.y - R.sy, R.z - R.sz));
          bb.expandByPoint(new THREE.Vector3(R.x + R.sx, R.y + R.sy, R.z + R.sz));
          cid++; slot++;
        }
        b.c1 = cid; b.total = b.c1 - b.c0; b.staticCount = b.total;
      }
      const sph = new THREE.Sphere();
      bb.getBoundingSphere(sph);
      sph.radius += 130;
      mesh.boundingSphere = sph;
      mesh.boundingBox = bb.clone().expandByScalar(130);
      this.game.scene.add(mesh);
    }
    // resolve record indices -> chunk ids
    for (const b of this.list) {
      for (const v of b.vols) {
        for (let i = 0; i < v.gridRec.length; i++) v.grid[i] = v.gridRec[i] >= 0 ? recToChunk[v.gridRec[i]] : -1;
        v.gridRec = null;
        v.slabs = v.slabs.map((l) => l.map((r) => recToChunk[r]));
        v.cores = v.cores.map((r) => (r >= 0 ? recToChunk[r] : -1));
        if (v.roof) v.roof = v.roof.map((r) => recToChunk[r]);
      }
      for (let r = b.recStart; r < b.recEnd; r++) {
        const R = recs[r];
        if (R.attach >= 0) {
          const c = recToChunk[r];
          S.attach[c] = recToChunk[R.attach];
          b.attached.push(c);
        }
      }
    }
    // debris fragment pool
    this.fragMesh = makeMesh(FRAG_CAP, true);
    this.fragMeshIdx = this.meshes.length;
    this.meshes.push(this.fragMesh);
    this.fragMesh.frustumCulled = false;
    for (let i = 0; i < FRAG_CAP; i++) {
      const c = N + i;
      S.mesh[c] = this.fragMeshIdx; S.slot[c] = i; S.state[c] = ST.DEAD; S.kind[c] = KIND.FRAG;
      this.fragMesh.instanceMatrix.array.fill(0, i * 16, i * 16 + 16);
    }
    this.game.scene.add(this.fragMesh);
    this.fragNext = 0;
    for (const m of this.meshes) m.instanceMatrix.needsUpdate = true;
    this.records = null;

    // spatial grid of buildings
    this.gn = Math.ceil((half * 2) / GRID_CELL);
    this.grid = [];
    for (let i = 0; i < this.gn * this.gn; i++) this.grid.push([]);
    for (const b of this.list) {
      const i0 = this._gi(b.x0 - 2), i1 = this._gi(b.x1 + 2), j0 = this._gi(b.z0 - 2), j1 = this._gi(b.z1 + 2);
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) this.grid[i + j * this.gn].push(b);
    }
    this.totalValue = this.list.reduce((a, b) => a + b.value, 0);
    return N;
  }

  _gi(x) {
    const i = Math.floor((x + this.half) / GRID_CELL);
    return i > 0 ? (i < this.gn ? i : this.gn - 1) : 0; // also maps NaN to 0
  }

  _initChunk(c, mi, slot, R) {
    const S = this.S, mesh = this.meshes[mi], g = mesh.geometry;
    S.pos[c * 3] = R.x; S.pos[c * 3 + 1] = R.y; S.pos[c * 3 + 2] = R.z;
    S.orig[c * 3] = R.x; S.orig[c * 3 + 1] = R.y; S.orig[c * 3 + 2] = R.z;
    S.hsz[c * 3] = R.sx / 2; S.hsz[c * 3 + 1] = R.sy / 2; S.hsz[c * 3 + 2] = R.sz / 2;
    S.state[c] = ST.STATIC; S.kind[c] = R.kind; S.level[c] = Math.min(65535, R.level); S.bld[c] = R.b;
    S.mesh[c] = mi; S.slot[c] = slot; S.cell[c] = R.cell; S.vol[c] = R.vol;
    const a = g.attributes;
    a.aOrigin.array.set([R.x, R.y, R.z], slot * 3);
    a.aSize.array.set([R.sx, R.sy, R.sz], slot * 3);
    a.aStyle.array.set([R.style, R.seed, R.mask, R.topY], slot * 4);
    a.aTint.array.set(R.tint, slot * 3);
    a.aBase.array.set(R.base, slot * 3);
    a.aBay.array.set(R.bay, slot * 3);
    const m = mesh.instanceMatrix.array, o = slot * 16;
    m[o] = R.sx; m[o + 5] = R.sy; m[o + 10] = R.sz; m[o + 12] = R.x; m[o + 13] = R.y; m[o + 14] = R.z; m[o + 15] = 1;
  }

  /** Write chunk transform into its instance matrix. */
  writeMatrix(c) {
    const S = this.S, mesh = this.meshes[S.mesh[c]], a = mesh.instanceMatrix.array, slot = S.slot[c], o = slot * 16;
    const q = c * 4, p = c * 3;
    const x = S.quat[q], y = S.quat[q + 1], z = S.quat[q + 2], w = S.quat[q + 3];
    const sx = S.hsz[p] * 2, sy = S.hsz[p + 1] * 2, sz = S.hsz[p + 2] * 2;
    const x2 = x + x, y2 = y + y, z2 = z + z;
    const xx = x * x2, xy = x * y2, xz = x * z2, yy = y * y2, yz = y * z2, zz = z * z2, wx = w * x2, wy = w * y2, wz = w * z2;
    a[o] = (1 - (yy + zz)) * sx; a[o + 1] = (xy + wz) * sx; a[o + 2] = (xz - wy) * sx;
    a[o + 4] = (xy - wz) * sy; a[o + 5] = (1 - (xx + zz)) * sy; a[o + 6] = (yz + wx) * sy;
    a[o + 8] = (xz + wy) * sz; a[o + 9] = (yz - wx) * sz; a[o + 10] = (1 - (xx + yy)) * sz;
    a[o + 12] = S.pos[p]; a[o + 13] = S.pos[p + 1]; a[o + 14] = S.pos[p + 2]; a[o + 15] = 1;
    const u = mesh.userData;
    if (slot < u.dirtyMin) u.dirtyMin = slot;
    if (slot > u.dirtyMax) u.dirtyMax = slot;
  }

  hideChunk(c) {
    const S = this.S, mesh = this.meshes[S.mesh[c]], a = mesh.instanceMatrix.array, slot = S.slot[c], o = slot * 16;
    a[o] = a[o + 5] = a[o + 10] = 0;
    const u = mesh.userData;
    if (slot < u.dirtyMin) u.dirtyMin = slot;
    if (slot > u.dirtyMax) u.dirtyMax = slot;
  }

  /** Cut the power of a chunk (window lights / signs go dark). */
  setPower(c, on) {
    const S = this.S, mesh = this.meshes[S.mesh[c]], arr = mesh.geometry.attributes.aStyle.array, o = S.slot[c] * 4 + 1;
    const v = Math.abs(arr[o]);
    arr[o] = on ? v : -v;
    mesh.userData.attrDirty = true;
  }

  /** Scorch a chunk (multiplies its tint). */
  scorch(c, k) {
    const S = this.S, mesh = this.meshes[S.mesh[c]], arr = mesh.geometry.attributes.aTint.array, o = S.slot[c] * 3;
    arr[o] *= k; arr[o + 1] *= k; arr[o + 2] *= k;
    mesh.userData.tintDirty = true;
  }

  /** Upload changed instance data. */
  flush() {
    for (const mesh of this.meshes) {
      const u = mesh.userData;
      if (u.dirtyMax >= u.dirtyMin) {
        const at = mesh.instanceMatrix;
        at.clearUpdateRanges();
        at.addUpdateRange(u.dirtyMin * 16, (u.dirtyMax - u.dirtyMin + 1) * 16);
        at.needsUpdate = true;
        u.dirtyMin = 1e9; u.dirtyMax = -1;
      }
      if (u.attrDirty) { mesh.geometry.attributes.aStyle.needsUpdate = true; u.attrDirty = false; }
      if (u.tintDirty) { mesh.geometry.attributes.aTint.needsUpdate = true; u.tintDirty = false; }
      if (u.allDirty) {
        const a = mesh.geometry.attributes;
        a.aOrigin.needsUpdate = a.aSize.needsUpdate = a.aStyle.needsUpdate = a.aTint.needsUpdate = a.aBase.needsUpdate = a.aBay.needsUpdate = true;
        u.allDirty = false;
      }
    }
  }

  // ------------------------------------------------------------ queries
  /** Chunk id of the static chunk containing the point, or -1. */
  pointSolid(x, y, z) {
    if (y < 0) return -1;
    const h = this.half;
    if (x < -h || x >= h || z < -h || z >= h) return -1;
    const cellList = this.grid[this._gi(x) + this._gi(z) * this.gn];
    for (let k = 0; k < cellList.length; k++) {
      const b = cellList[k];
      if (x < b.x0 || x >= b.x1 || z < b.z0 || z >= b.z1 || y >= b.height || b.staticCount === 0) continue;
      const vols = b.vols;
      for (let v = 0; v < vols.length; v++) {
        const V = vols[v];
        if (y < V.y0 || y >= V.y1 || x < V.x0 || x >= V.x1 || z < V.z0 || z >= V.z1) continue;
        const ix = Math.min(V.nx - 1, Math.floor((x - V.x0) / V.cw)), iy = Math.min(V.ny - 1, Math.floor((y - V.y0) / V.ch)), iz = Math.min(V.nz - 1, Math.floor((z - V.z0) / V.cd));
        const c = V.grid[ix + V.nx * (iz + V.nz * iy)];
        if (c >= 0) return c;
      }
    }
    return -1;
  }

  /** Top Y of the static chunk containing the point (for things landing on roofs / stumps), or -1. */
  solidTop(x, y, z) {
    const c = this.pointSolid(x, y, z);
    if (c < 0) return -1;
    return this.S.orig[c * 3 + 1] + this.S.hsz[c * 3 + 1];
  }

  /** Building whose footprint contains (x,z) and that still stands, or null. */
  buildingAt(x, z) {
    const h = this.half;
    if (x < -h || x >= h || z < -h || z >= h) return null;
    const cellList = this.grid[this._gi(x) + this._gi(z) * this.gn];
    for (let k = 0; k < cellList.length; k++) {
      const b = cellList[k];
      if (x >= b.x0 && x < b.x1 && z >= b.z0 && z < b.z1) return b;
    }
    return null;
  }

  /** Visit buildings whose (expanded) footprint touches the circle. */
  forNear(x, z, r, fn) {
    const i0 = this._gi(x - r), i1 = this._gi(x + r), j0 = this._gi(z - r), j1 = this._gi(z + r);
    const stamp = (this._stamp = (this._stamp || 0) + 1);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const l = this.grid[i + j * this.gn];
      for (let k = 0; k < l.length; k++) {
        const b = l[k];
        if (b._stamp === stamp) continue;
        b._stamp = stamp;
        if (x + r < b.x0 || x - r > b.x1 || z + r < b.z0 || z - r > b.z1) continue;
        fn(b);
      }
    }
  }

  /**
   * Push a circle (actor) out of solid chunks at height y. Mutates out.x / out.z, returns true if it collided.
   */
  collideCircle(out, r, y) {
    let hit = false;
    const x = out.x, z = out.z;
    const i0 = this._gi(x - r), i1 = this._gi(x + r), j0 = this._gi(z - r), j1 = this._gi(z + r);
    const stamp = (this._stamp = (this._stamp || 0) + 1);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const l = this.grid[i + j * this.gn];
      for (let k = 0; k < l.length; k++) {
        const b = l[k];
        if (b._stamp === stamp) continue;
        b._stamp = stamp;
        if (b.staticCount === 0 || out.x + r < b.x0 || out.x - r > b.x1 || out.z + r < b.z0 || out.z - r > b.z1) continue;
        for (let v = 0; v < b.vols.length; v++) {
          const V = b.vols[v];
          if (y < V.y0 - 0.2 || y >= V.y1) continue;
          const iy = Math.min(V.ny - 1, Math.max(0, Math.floor((y - V.y0) / V.ch)));
          const ix0 = Math.max(0, Math.floor((out.x - r - V.x0) / V.cw)), ix1 = Math.min(V.nx - 1, Math.floor((out.x + r - V.x0) / V.cw));
          const iz0 = Math.max(0, Math.floor((out.z - r - V.z0) / V.cd)), iz1 = Math.min(V.nz - 1, Math.floor((out.z + r - V.z0) / V.cd));
          for (let iz = iz0; iz <= iz1; iz++) for (let ix = ix0; ix <= ix1; ix++) {
            if (V.grid[ix + V.nx * (iz + V.nz * iy)] < 0) continue;
            const ax0 = V.x0 + ix * V.cw, ax1 = ax0 + V.cw, az0 = V.z0 + iz * V.cd, az1 = az0 + V.cd;
            const px = Math.max(ax0, Math.min(out.x, ax1)), pz = Math.max(az0, Math.min(out.z, az1));
            let dx = out.x - px, dz = out.z - pz;
            const d2 = dx * dx + dz * dz;
            if (d2 >= r * r) continue;
            hit = true;
            if (d2 > 1e-8) {
              const d = Math.sqrt(d2), push = r - d;
              out.x += (dx / d) * push; out.z += (dz / d) * push;
            } else {
              // centre is inside the cell: push out along the shallowest axis
              const l0 = out.x - ax0, l1 = ax1 - out.x, l2 = out.z - az0, l3 = az1 - out.z;
              const m = Math.min(l0, l1, l2, l3);
              if (m === l0) out.x = ax0 - r; else if (m === l1) out.x = ax1 + r; else if (m === l2) out.z = az0 - r; else out.z = az1 + r;
            }
          }
        }
      }
    }
    return hit;
  }

  /**
   * Ray vs static chunks (voxel DDA inside each building volume).
   * hit: { t, chunk, nx, ny, nz, building }. Returns true on hit closer than maxT.
   */
  raycast(ox, oy, oz, dx, dy, dz, maxT, hit) {
    let best = maxT, found = false;
    if (!(ox === ox && oz === oz && dx === dx && dz === dz && dy === dy)) return false;
    const stamp = (this._stamp = (this._stamp || 0) + 1);
    // walk the building grid along the ray (coarse stepping is fine: cells are 32 m)
    const stepLen = GRID_CELL * 0.5;
    const hl = Math.hypot(dx, dz);
    const steps = hl < 1e-5 ? 1 : Math.min(200, Math.ceil((maxT * hl) / stepLen) + 1);
    let lastCell = -1;
    for (let s = 0; s <= steps; s++) {
      const t = hl < 1e-5 ? 0 : Math.min(maxT, (s * stepLen) / hl);
      if (t > best + GRID_CELL) break;
      const px = ox + dx * t, pz = oz + dz * t;
      if (px < -this.half - 40 || px > this.half + 40 || pz < -this.half - 40 || pz > this.half + 40) { if (s > 0 && t >= maxT) break; continue; }
      const gi = this._gi(px), gj = this._gi(pz);
      // also check the neighbours perpendicular to the ray to not miss corner cells
      for (let oj = -1; oj <= 1; oj++) for (let oi = -1; oi <= 1; oi++) {
        const ci = gi + oi, cj = gj + oj;
        if (ci < 0 || cj < 0 || ci >= this.gn || cj >= this.gn) continue;
        const cellIdx = ci + cj * this.gn;
        const l = this.grid[cellIdx];
        for (let k = 0; k < l.length; k++) {
          const b = l[k];
          if (b._stamp === stamp) continue;
          b._stamp = stamp;
          if (b.staticCount === 0) continue;
          for (let v = 0; v < b.vols.length; v++) {
            const r = this._rayVol(b.vols[v], ox, oy, oz, dx, dy, dz, best, hit);
            if (r >= 0) { best = r; found = true; hit.building = b; }
          }
        }
      }
      lastCell = gi + gj * this.gn;
      if (t >= maxT) break;
    }
    if (found) hit.t = best;
    return found;
  }

  _rayVol(V, ox, oy, oz, dx, dy, dz, maxT, hit) {
    // slab test
    let t0 = 0, t1 = maxT, axis = -1, sgn = 0;
    const inv = [dx !== 0 ? 1 / dx : 1e30, dy !== 0 ? 1 / dy : 1e30, dz !== 0 ? 1 / dz : 1e30];
    const o = [ox, oy, oz], lo = [V.x0, V.y0, V.z0], hi = [V.x1, V.y1, V.z1], d = [dx, dy, dz];
    for (let a = 0; a < 3; a++) {
      let ta = (lo[a] - o[a]) * inv[a], tb = (hi[a] - o[a]) * inv[a];
      if (d[a] === 0) { if (o[a] < lo[a] || o[a] > hi[a]) return -1; continue; }
      let s = -1;
      if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; s = 1; }
      if (ta > t0) { t0 = ta; axis = a; sgn = s; }
      if (tb < t1) t1 = tb;
      if (t0 > t1) return -1;
    }
    const cs = [V.cw, V.ch, V.cd], n = [V.nx, V.ny, V.nz];
    const te = t0 + 1e-4;
    const ip = [0, 0, 0], step = [0, 0, 0], tMax = [0, 0, 0], tDelta = [0, 0, 0];
    for (let a = 0; a < 3; a++) {
      const p = o[a] + d[a] * te;
      ip[a] = Math.min(n[a] - 1, Math.max(0, Math.floor((p - lo[a]) / cs[a])));
      if (d[a] > 0) { step[a] = 1; tMax[a] = (lo[a] + (ip[a] + 1) * cs[a] - o[a]) * inv[a]; tDelta[a] = cs[a] * inv[a]; }
      else if (d[a] < 0) { step[a] = -1; tMax[a] = (lo[a] + ip[a] * cs[a] - o[a]) * inv[a]; tDelta[a] = -cs[a] * inv[a]; }
      else { step[a] = 0; tMax[a] = 1e30; tDelta[a] = 1e30; }
    }
    let t = t0;
    for (let iter = 0; iter < 512; iter++) {
      const c = V.grid[ip[0] + V.nx * (ip[2] + V.nz * ip[1])];
      if (c >= 0) {
        hit.chunk = c; hit.nx = 0; hit.ny = 0; hit.nz = 0;
        if (axis === 0) hit.nx = sgn; else if (axis === 1) hit.ny = sgn; else if (axis === 2) hit.nz = sgn; else hit.ny = 1;
        return t;
      }
      // advance to the next cell
      let a = 0;
      if (tMax[1] < tMax[a]) a = 1;
      if (tMax[2] < tMax[a]) a = 2;
      t = tMax[a];
      if (t > t1 || t > maxT) return -1;
      ip[a] += step[a];
      if (ip[a] < 0 || ip[a] >= n[a]) return -1;
      tMax[a] += tDelta[a];
      axis = a; sgn = -step[a];
    }
    return -1;
  }
}
