// MODEL COLLAPSE — bootstrap, game state, scoring and the main loop.
import * as THREE from 'three';
import { Renderer, QUALITY } from './gfx/renderer.js';
import { installShaderPatches, GU } from './gfx/materials.js';
import { Environment } from './gfx/sky.js';
import { Particles } from './gfx/particles.js';
import { FX } from './gfx/fx.js';
import { City } from './world/city.js';
import { Buildings } from './world/buildings.js';
import { Destruction } from './world/destruction.js';
import { Props } from './world/props.js';
import { Ocean } from './world/ocean.js';
import { Player } from './actors/player.js';
import { Bots } from './actors/bots.js';
import { Vehicles } from './actors/vehicles.js';
import { HUD } from './ui/hud.js';
import { input } from './core/input.js';
import { nextFrame, Emitter, clamp, damp } from './core/utils.js';

const params = new URLSearchParams(location.search);
const $ = (id) => document.getElementById(id);
const COL = { claude: '#D97757', gpt: '#19c79a', gemini: '#8f9bff', grok: '#f1f1f1' };
const BOT_POINTS = { claude: 100, gpt: 500, gemini: 400, grok: 300 };

// storage can be missing or throw (private mode, sandboxed frames)
const store = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* unavailable */ } },
};
const TOUCH_ONLY = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches;

/** First-launch graphics preset guessed from the GPU name (the player can change it in the menu). */
function autoQuality(gpu) {
  if (TOUCH_ONLY) return 'low';
  const g = (gpu || '').toLowerCase();
  if (/rtx|radeon rx|radeon pro|arc\(tm\) [ab]\d|apple m\d|gtx 1[06]\d\d|gtx (9[78]0|10[678]0)|titan/.test(g)) return 'high';
  if (/intel|uhd|iris|hd graphics|swiftshader|llvmpipe|basic render|microsoft/.test(g) && !/arc/.test(g)) return 'low';
  return 'medium';
}

class Game {
  constructor() {
    this.events = new Emitter();
    this.time = 0; this.realTime = 0; this.timeScale = 1; this.frame = 0;
    this.state = 'loading';
    this.score = 0; this.combo = 1; this.comboT = 0; this.comboWindow = 4.5; this.chaos = 0;
    this.hits = { claude: 0, gpt: 0, gemini: 0, grok: 0 };
    this.slow = { target: 1, t: 0, manual: false };
    this.settings = { sens: 1 };
    this.frameMs = 8; this.resT = 0; this.fade = 0; this.menuT = 0; this.playT = 0;
    this.audio = null;
  }

  /** Phones / tablets: explain that the game needs a keyboard and mouse before loading the heavy city. */
  touchGate() {
    return new Promise((resolve) => {
      const box = $('loading');
      $('ld-text').textContent = '';
      const note = document.createElement('div');
      note.className = 'ld-note';
      note.innerHTML = 'Игра сделана для компьютера: нужны клавиатура и мышь.<br>Открой эту ссылку на ПК или ноутбуке.';
      const btn = document.createElement('button');
      btn.className = 'btn ld-btn';
      btn.textContent = 'ВСЁ РАВНО ЗАПУСТИТЬ';
      btn.addEventListener('click', () => { note.remove(); btn.remove(); resolve(); });
      box.appendChild(note); box.appendChild(btn);
    });
  }

  progress(p, text) {
    $('ld-fill').style.width = Math.round(p * 100) + '%';
    if (text) $('ld-text').textContent = text;
  }

  async init() {
    const canvas = $('c');
    installShaderPatches();
    if (TOUCH_ONLY && !params.has('force')) await this.touchGate();
    const probe = document.createElement('canvas').getContext('webgl2');
    if (!probe) throw new Error('нужен WebGL 2 — открой игру в свежем Chrome, Edge или Firefox на компьютере');
    probe.getExtension('WEBGL_lose_context')?.loseContext();
    const saved = store.get('mc_quality');
    const chosen = QUALITY[params.get('q')] ? params.get('q') : QUALITY[saved] ? saved : null;
    this.gfx = new Renderer(canvas, chosen || 'high');
    if (!chosen) {
      const auto = autoQuality(this.gfx.gpuName);
      if (auto !== 'high') this.gfx.setQuality(auto);
    }
    this.scene = new THREE.Scene();
    this.particleScene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(62, this.gfx.aspect, 0.25, 9000);
    input.init(canvas);
    this.progress(0.05, 'Звук и музыка…');
    await nextFrame();

    // procedural audio (pre-rendered while the city is being built)
    let audioReady = Promise.resolve();
    try {
      const mod = await import('./audio/audio.js');
      this.audio = mod.audio || mod.default;
      audioReady = Promise.resolve(this.audio.prewarm(() => {})).catch((e) => console.warn('audio prewarm failed', e));
    } catch (e) { console.warn('audio unavailable', e); this.audio = null; }

    this.progress(0.12, 'Небо и атмосфера…');
    await nextFrame();
    this.env = new Environment(this);
    this.progress(0.2, 'Улицы и разметка…');
    await nextFrame();
    this.city = new City(this);
    this.city.buildGround();
    this.ocean = new Ocean(this);
    this.progress(0.34, 'Небоскрёбы…');
    await nextFrame();
    this.buildings = new Buildings(this);
    this.city.buildBuildings(this.buildings);
    const n = this.buildings.finalize(this.city.half);
    console.log(`[city] buildings: ${this.buildings.list.length}, chunks: ${n}`);
    this.progress(0.5, 'Частицы и физика разрушений…');
    await nextFrame();
    this.particles = new Particles(this);
    this.fx = new FX(this);
    this.destruction = new Destruction(this);
    this.progress(0.6, 'Фонари, пальмы, светофоры…');
    await nextFrame();
    this.props = new Props(this);
    this.progress(0.7, 'Машины…');
    await nextFrame();
    this.vehicles = new Vehicles(this);
    this.vehicles.populate();
    this.progress(0.8, 'Роботы…');
    await nextFrame();
    this.player = new Player(this);
    this.bots = new Bots(this);
    this.bots.populate(40);
    for (let i = 0; i < 22; i++) this.vehicles.spawnTraffic();
    this.hud = new HUD(this);
    this.wire();
    this.progress(0.9, 'Компиляция шейдеров…');
    await nextFrame();
    window.addEventListener('resize', () => this.onResize());
    this.onResize();
    // compile every shader now (including pooled, still-invisible effects) so the first explosion does not hitch
    try {
      const r3 = this.gfx.renderer;
      r3.setRenderTarget(this.gfx.targets.scene);
      r3.compile(this.scene, this.camera);
      r3.setRenderTarget(null);
    } catch (e) { console.warn('shader precompile failed', e); }
    // warm up: render one frame with every pooled (normally hidden) effect mesh visible, so the GPU driver builds
    // all shader variants behind the loading screen instead of hitching on the first rocket / star / fireball
    this.state = 'menu';
    this.player.enabled = false;
    const hidden = [];
    this.scene.traverse((o) => {
      if ((o.isMesh || o.isPoints) && !o.visible) { hidden.push([o, o.frustumCulled]); o.visible = true; o.frustumCulled = false; }
    });
    this.step(0.016);
    for (const [o, fc] of hidden) { o.visible = false; o.frustumCulled = fc; }
    this.step(0.016);
    await nextFrame();
    await audioReady;
    this.progress(1, 'Готово');
    $('loading').classList.add('hide');
    this.hud.showMenu(true);
    this.last = performance.now();
    requestAnimationFrame((t) => this.loop(t));
    if (params.has('autostart')) this.start(true);
  }

  // ------------------------------------------------------------------ events / scoring
  wire() {
    const ev = this.events, hud = this.hud;
    input.onLockChange = (locked) => {
      if (!locked && this.state === 'play' && !this.noLock) this.pause();
    };
    // if the pointer lock request was refused (window not focused, etc.) a click on the game grabs it again
    input.canvas.addEventListener('mousedown', () => { if (this.state === 'play' && !input.locked && !this.noLock) input.lock(); });
    ev.on('blast', (x, y, z, radius, power, opts) => { if (!(opts && opts.soft)) this.player.blast(x, y, z, radius, power); });
    ev.on('ammo', () => hud.setAmmo());
    ev.on('weapon', (i) => hud.setWeapon(i));
    ev.on('reload', (d) => hud.startReload(d));
    ev.on('botHit', (type, bot, cause) => {
      this.hits[type]++;
      hud.bumpBot(type, this.hits[type]);
      if (cause === 'bullet') hud.hitmarker();
      this.addScore(BOT_POINTS[type], COL[type]);
    });
    ev.on('claudeSplit', (kids, gen) => {
      if (kids > 0) hud.toast(`CLAUDE CODE ×${kids}`, gen === 0 ? 'РАЗМНОЖИЛСЯ · ИХ СТАЛО БОЛЬШЕ' : 'ЕЩЁ БОЛЬШЕ КОДА', COL.claude);
      else hud.feed('Claude Code', 'финальный коммит', COL.claude);
    });
    ev.on('gptArmed', () => { hud.toast('ChatGPT НАДУВАЕТСЯ', 'БЕГИ. СЕЙЧАС РВАНЁТ', COL.gpt, true); });
    ev.on('megaBlast', () => {
      hud.toast('КОНТЕКСТ ПЕРЕПОЛНЕН', 'ChatGPT СНЁС КВАРТАЛ', '#ffffff', true);
      this.slowmo(0.22, 3.4);
      this.chaos = 1;
    });
    ev.on('geminiHit', (b, i) => {
      hud.toast(i === 0 ? 'GEMINI: ЗВЕЗДА РОЖДЕНА' : `GEMINI НАСКВОЗЬ ×${i + 1}`, 'ПРОШИВАЕТ НЕБОСКРЁБЫ', COL.gemini);
      if (i === 0) this.slowmo(0.35, 1.4);
    });
    ev.on('geminiDone', (hits) => hud.feed('Gemini', `сверхновая · ${hits} зданий`, COL.gemini));
    ev.on('grokLaunch', () => hud.toast('GROK: ПОЕХАЛИ', 'СТАЛЬНАЯ РАКЕТА УХОДИТ НА ОРБИТУ', COL.grok));
    ev.on('grokGone', () => { hud.feed('Grok', 'улетел в космос', COL.grok); this.addScore(200, COL.grok); });
    ev.on('buildingDestroyed', (b) => {
      const pts = 200 + Math.round(b.height * 8);
      const mult = this.combo;
      this.addScore(pts, '#ffcf8a', true);
      hud.feed(b.height > 90 ? 'НЕБОСКРЁБ РАЗРУШЕН' : 'ЗДАНИЕ РАЗРУШЕНО', '+' + pts * mult, '#ffb26b');
      this.chaos = Math.min(1, this.chaos + 0.12 + b.height / 600);
      const pr = this.destruction.progress;
      this._mile = this._mile || {};
      for (const m of [0.25, 0.5, 0.75, 1]) {
        if (pr >= m - 0.0001 && !this._mile[m]) { this._mile[m] = true; hud.toast(m === 1 ? 'ГОРОДА БОЛЬШЕ НЕТ' : `ГОРОД РАЗРУШЕН НА ${m * 100}%`, m === 1 ? 'F5 — ПОСТРОИТЬ ГОРОД ЗАНОВО' : 'ТАК ДЕРЖАТЬ', '#ffb26b'); }
      }
    });
    ev.on('domino', () => { hud.toast('ЭФФЕКТ ДОМИНО', 'БАШНЯ УПАЛА НА БАШНЮ', '#ffd27a'); this.addScore(300, '#ffd27a', true); });
    ev.on('carDestroyed', () => { this.addScore(150, '#cfd6e2', true); this.chaos = Math.min(1, this.chaos + 0.04); });
  }

  addScore(points, color = '#fff', quiet = false) {
    const gained = points * this.combo;
    this.score += gained;
    this.combo = Math.min(12, this.combo + 1);
    this.comboT = this.comboWindow;
    this.chaos = Math.min(1, this.chaos + points / 2500);
    if (!quiet && this.hud) this.hud.popScore(gained, color);
    if (this.combo > 2 && this.audio) this.audio.play('combo', { volume: 0.35, pitch: 0.8 + this.combo * 0.07 });
  }

  /** Generic explosion: visuals + destruction; vehicles / robots / player react through the 'blast' event. */
  explode(x, y, z, radius = 10, power = 16, scale = 1, opts = {}) {
    this.fx.explosion(x, y, z, scale, opts);
    this.destruction.blast(x, y, z, radius, power, opts);
    this.events.emit('blast', x, y, z, radius, power, opts);
  }

  slowmo(scale, dur) {
    if (this.slow.manual || this.realTime < (this.slowCool || 0)) return;
    this.slowCool = this.realTime + dur + 9;
    this.slow.target = scale; this.slow.t = dur;
    this.audio?.play('slowmo_in', { volume: 0.7 });
  }

  // ------------------------------------------------------------------ state
  start(noLock = false) {
    if (this.state === 'play') return;
    this.noLock = noLock;
    if (this.audio) {
      try {
        this.audio.init(); this.audio.resume(); this.audio.setMusicVolume(0.7); this.audio.music.start();
        this.amb = this.amb || this.audio.startLoop('ambience', { volume: 0.5 });
      } catch (e) { console.warn(e); }
    }
    this.audio?.play('ui_click');
    this.hud.showMenu(false); this.hud.showPause(false); this.hud.showHud(true);
    this.state = 'play';
    this.player.enabled = true;
    this.player.camYaw = this.player.yaw = this.city.spawn.yaw; this.player.camPitch = 0.07;
    this.fade = 0;
    this.playT = 0;
    this.hud.hint(true);
    if (!noLock) input.lock(); else input.locked = true;
  }
  pause() {
    if (this.state !== 'play') return;
    this.state = 'pause';
    this.hud.showPause(true);
    this.audio?.suspend();
  }
  resume() {
    if (this.state !== 'pause') return;
    this.state = 'play';
    this.hud.showPause(false);
    this.audio?.resume();
    input.lock();
  }
  setQuality(name) {
    if (!QUALITY[name]) return;
    this.gfx.setQuality(name);
    this.env.setQuality(this.gfx.q);
    this.particles.mul = this.gfx.q.particleMul;
    store.set('mc_quality', name);
    this.hud.refreshQuality();
    this.onResize();
  }
  onResize() {
    this.gfx.resize();
    this.camera.aspect = this.gfx.aspect;
    this.camera.updateProjectionMatrix();
  }

  handleKeys() {
    if (this.state !== 'play') return;
    const hud = this.hud;
    if (input.hit('KeyT')) {
      this.slow.manual = !this.slow.manual;
      this.slow.target = this.slow.manual ? 0.28 : 1; this.slow.t = 0;
      this.audio?.play(this.slow.manual ? 'slowmo_in' : 'slowmo_out', { volume: 0.7 });
    }
    if (input.hit('KeyN')) hud.toast(this.env.nextTime().toUpperCase(), 'ВРЕМЯ СУТОК', '#ffffff');
    if (input.hit('KeyH')) hud.toggleHud();
    if (input.hit('KeyM') && this.audio) hud.feed('Музыка', this.audio.music.toggle() ? 'вкл' : 'выкл');
    if (input.hit('F3')) hud.toggleFps();
    if (input.hit('KeyF')) { if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen?.().catch(() => {}); }
  }

  // ------------------------------------------------------------------ loop
  loop(now) {
    requestAnimationFrame((t) => this.loop(t));
    const realDt = clamp((now - this.last) / 1000, 0.0001, 0.05);
    this.last = now;
    this.frameMs += (realDt * 1000 - this.frameMs) * 0.06;
    this.step(realDt);
  }

  /** Advance the whole game by realDt seconds and render (also callable manually for tests). */
  step(realDt) {
    const paused = this.state === 'pause';
    // slow motion
    const sl = this.slow;
    if (sl.t > 0 && !sl.manual) { sl.t -= realDt; if (sl.t <= 0) { sl.target = 1; this.audio?.play('slowmo_out', { volume: 0.6 }); } }
    this.timeScale = damp(this.timeScale, sl.target, sl.target < this.timeScale ? 14 : 4, realDt);
    if (Math.abs(this.timeScale - sl.target) < 0.01) this.timeScale = sl.target;
    const dt = paused ? 0 : realDt * this.timeScale;
    this.time += dt; this.realTime += realDt; this.frame++;
    GU.uTime.value = this.time;
    this.handleKeys();

    if (!paused) {
      this.player.update(dt, realDt);
      this.bots.update(dt);
      this.vehicles.update(dt);
      this.props.update(dt);
      this.destruction.update(dt);
      this.fx.update(dt, realDt);
    }
    if (this.state === 'menu') this.menuCamera(realDt);
    const cam = this.camera;
    const focus = this._focus || (this._focus = new THREE.Vector3());
    cam.getWorldDirection(focus);
    focus.multiplyScalar(this.state === 'menu' ? 160 : 42).add(cam.position); focus.y = 0;
    this.env.update(dt, realDt, focus, cam);
    this.ocean.update(dt);
    this.particles.update(cam, this.env);

    // scoring timers
    if (!paused) {
      if (this.comboT > 0) { this.comboT -= dt; if (this.comboT <= 0) this.combo = 1; }
      this.chaos = Math.max(0, this.chaos - dt * 0.03);
      this.playT += realDt;
      if (this.state === 'play' && this.playT > 16) this.hud.hint(false);
    }
    // audio
    if (this.audio) {
      const f = this._fwd || (this._fwd = new THREE.Vector3());
      cam.getWorldDirection(f);
      this.audio.setListener(cam.position.x, cam.position.y, cam.position.z, f.x, f.y, f.z);
      this.audio.setTimeScale(this.timeScale);
      this.audio.music.setIntensity(this.state === 'play' ? clamp(0.18 + this.chaos * 0.9 + Math.min(0.3, this.destruction.nActive / 1500), 0, 1) : 0.1);
      this.audio.update(realDt);
    }
    // post fx driven by game state
    const g = this.gfx;
    const slowK = 1 - this.timeScale;
    g.letterboxTarget = slowK > 0.3 ? 0.085 : 0;
    g.desat = damp(g.desat, slowK > 0.3 ? 0.18 : 0, 5, realDt);
    g.final.uCA.value = 0.004 + slowK * 0.006 + Math.min(1, this.fx.trauma) * 0.008;
    this.fade = Math.min(1, this.fade + realDt * 1.4);
    g.final.uFade.value = this.fade;
    this.hud.update(dt, realDt);
    g.update(dt, realDt);
    // weaker presets refresh the shadow map only every 2nd / 3rd frame
    const se = g.q.shadowEvery || 1;
    g.renderer.shadowMap.autoUpdate = se === 1;
    if (se > 1) g.renderer.shadowMap.needsUpdate = this.frame < 6 || this.frame % se === 0;
    g.render(this.scene, this.particleScene, cam, this.realTime);

    // dynamic resolution
    if (this.state === 'play') {
      this.resT += realDt;
      if (this.resT > 2.5 && this.playT > 6) {
        this.resT = 0;
        if (this.frameMs > 21.5 && g.renderScale > 0.55) {
          // too slow: drop resolution and remember not to climb back up for a while
          this.resCeil = g.renderScale; this.resHold = this.realTime + 45;
          g.setRenderScale(g.renderScale - 0.1);
        } else if (this.frameMs < 18 && g.renderScale < 1 && !(this.realTime < (this.resHold || 0) && g.renderScale + 0.1 >= (this.resCeil || 9) - 0.001)) {
          g.setRenderScale(g.renderScale + 0.1);
        }
      }
    }
    input.endFrame();
  }

  /** Slow aerial orbit behind the menu. */
  menuCamera(realDt) {
    this.menuT += realDt;
    const t = this.menuT, cam = this.camera;
    const a = -2.2 + t * 0.045;
    const r = 395 + Math.sin(t * 0.11) * 40, h = 96 + Math.sin(t * 0.07) * 22;
    cam.position.set(Math.sin(a) * r, h, -40 + Math.cos(a) * r * 0.92);
    cam.lookAt(0, 46, 20);
    if (cam.fov !== 50) { cam.fov = 50; cam.updateProjectionMatrix(); }
    cam.updateMatrixWorld();
  }
}

const game = new Game();
window.game = game;
game.init().catch((e) => {
  console.error(e);
  const t = $('ld-text');
  if (t) t.textContent = 'Ошибка запуска: ' + (e && e.message ? e.message : e);
});
