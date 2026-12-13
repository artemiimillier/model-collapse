// DOM heads-up display: crosshair, score / combo / chaos, robot counters, destruction bar, weapon, minimap, toasts, menus.
import { BOT_INFO, BOT_TYPES } from '../actors/bots.js';
import { WEAPONS } from '../actors/player.js';
import { QUALITY } from '../gfx/renderer.js';

const $ = (id) => document.getElementById(id);
const BOT_COL = { claude: '#D97757', gpt: '#19c79a', gemini: '#8f9bff', grok: '#f1f1f1' };

export class HUD {
  constructor(game) {
    this.game = game;
    const ui = $('ui');
    ui.innerHTML = `
<div id="hud">
  <div id="cross"><i></i><i></i><i></i><i></i><b></b><em id="hitm"></em></div>
  <div id="pop"></div>
  <div id="score-box" class="panel">
    <div id="score-lbl">СЧЁТ</div><div id="score">0</div>
    <div id="combo"><span id="combo-x">×1</span><div id="combo-bar"><div></div></div></div>
    <div id="chaos"><span>ХАОС</span><div id="chaos-bar"><div></div></div></div>
  </div>
  <div id="fps" class="panel"></div>
  <div id="destr" class="panel"><div class="lbl"><span>ГОРОД РАЗРУШЕН</span><span id="destr-pct">0%</span></div><div class="bar"><div id="destr-fill"></div></div></div>
  <div id="bots-box" class="panel">
    ${BOT_TYPES.map((t) => `<div class="brow" id="br-${t}" style="--c:${BOT_COL[t]}"><span class="nm">${BOT_INFO[t].label}</span><span class="ct" id="bc-${t}">0</span></div>`).join('')}
  </div>
  <div id="feed" class="panel"></div>
  <div id="toast" class="panel"><div class="t1"></div><div class="t2"></div></div>
  <div id="weapon" class="panel"><div id="wname"></div><div id="ammo"><span id="ammo-n">0</span><small>/ ∞</small></div><div id="reload"><div></div></div><div id="wkeys">[1] ВИНТОВКА · [2] РАКЕТНИЦА</div></div>
  <div id="mapwrap" class="panel"><canvas id="minimap" width="432" height="432"></canvas></div>
  <div id="slowmo" class="panel">S L O W &nbsp; M O T I O N</div>
  <div id="hint" class="panel"><b>WASD</b> бег · <b>SHIFT</b> спринт · <b>ЛКМ</b> огонь · <b>ПКМ</b> прицел · <b>1/2</b> оружие · <b>T</b> слоу-мо · <b>N</b> время суток · <b>H</b> скрыть интерфейс</div>
</div>
<div id="menu" class="overlay">
  <div>
    <div class="m-title">MODEL<span>COLLAPSE</span></div>
    <div class="m-sub">TENSOR BAY · ОТКРЫТЫЙ ГОРОД · ВСЁ РАЗРУШАЕТСЯ</div>
  </div>
  <div class="m-bottom">
    <div class="m-cards">
      <div class="m-card" style="--c:${BOT_COL.claude}"><h4>Claude Code</h4><p>Разлетается на воксели и код — и тут же размножается. Их становится только больше.</p></div>
      <div class="m-card" style="--c:${BOT_COL.gpt}"><h4>ChatGPT</h4><p>Раздувается, как шар… и взрывается так, что складывается весь квартал.</p></div>
      <div class="m-card" style="--c:${BOT_COL.gemini}"><h4>Gemini</h4><p>Превращается в звезду и носится по городу, прошивая небоскрёбы насквозь.</p></div>
      <div class="m-card" style="--c:${BOT_COL.grok}"><h4>Grok</h4><p>Трансформируется в стальную ракету и улетает в космос.</p></div>
    </div>
    <button id="play-btn" class="btn">ИГРАТЬ</button>
    <div class="m-row"><span class="lb">ГРАФИКА</span>${Object.keys(QUALITY).map((k) => `<button class="btn qbtn" data-q="${k}">${QUALITY[k].label.toUpperCase()}</button>`).join('')}</div>
    <div class="m-keys"><b>WASD</b> бег <b>SHIFT</b> спринт <b>ПРОБЕЛ</b> прыжок <b>ЛКМ</b> огонь <b>ПКМ</b> прицел <b>1</b>/<b>2</b>/<b>Q</b> оружие <b>R</b> перезарядка <b>V</b> плечо<br><b>T</b> слоу-мо <b>N</b> время суток <b>H</b> скрыть интерфейс <b>M</b> музыка <b>F</b> во весь экран <b>F3</b> FPS <b>ESC</b> пауза</div>
    <div class="m-gpu" id="m-gpu"></div>
    <div class="m-gpu">Фан-пародия. Названия ИИ-моделей принадлежат их владельцам; игра с ними не связана.</div>
  </div>
</div>
<div id="pause" class="overlay"><h2>ПАУЗА</h2><p>КЛИКНИ, ЧТОБЫ ПРОДОЛЖИТЬ</p><div class="m-row"><span class="lb">ГРАФИКА</span>${Object.keys(QUALITY).map((k) => `<button class="btn qbtn" data-q="${k}">${QUALITY[k].label.toUpperCase()}</button>`).join('')}</div></div>`;
    this.el = {
      hud: $('hud'), cross: $('cross'), hitm: $('hitm'), score: $('score'), combo: $('combo'), comboX: $('combo-x'), comboBar: $('combo-bar').firstElementChild,
      chaosBar: $('chaos-bar').firstElementChild, destrFill: $('destr-fill'), destrPct: $('destr-pct'), feed: $('feed'), toast: $('toast'), wname: $('wname'),
      ammo: $('ammo-n'), reload: $('reload'), reloadBar: $('reload').firstElementChild, map: $('minimap'), slowmo: $('slowmo'), hint: $('hint'), fps: $('fps'),
      menu: $('menu'), pause: $('pause'), pop: $('pop'), gpu: $('m-gpu'),
    };
    this.ctx = this.el.map.getContext('2d');
    this.shownScore = 0; this.mapT = 0; this.fpsT = 0; this.toastQ = []; this.toastT = 0; this.visible = true; this.fpsOn = false;
    this.counts = { claude: 0, gpt: 0, gemini: 0, grok: 0 };
    this.reloadT = 0; this.reloadDur = 1;
    for (const b of document.querySelectorAll('.qbtn')) {
      b.addEventListener('click', (e) => { e.stopPropagation(); game.setQuality(b.dataset.q); });
    }
    $('play-btn').addEventListener('click', (e) => { e.stopPropagation(); game.start(); });
    this.el.pause.addEventListener('click', () => game.resume());
    this.refreshQuality();
    const gpu = game.gfx.gpuName;
    const weak = /Intel|UHD|Iris|SwiftShader|llvmpipe|Basic Render/i.test(gpu) && !/NVIDIA|AMD|Radeon|GeForce|Arc/i.test(gpu);
    this.el.gpu.textContent = (weak ? '⚠ Игра запущена на встроенной графике — для максимума назначьте браузеру высокопроизводительный GPU (Параметры Windows → Дисплей → Графика). ' : '') + 'GPU: ' + gpu.replace(/ANGLE \(|, D3D11\)|Direct3D11 vs_5_0 ps_5_0/g, '').trim();
    if (weak) this.el.gpu.classList.add('warn');
    this.setWeapon(0);
  }

  refreshQuality() {
    for (const b of document.querySelectorAll('.qbtn')) b.classList.toggle('sel', b.dataset.q === this.game.gfx.qualityName);
  }
  showMenu(on) { this.el.menu.classList.toggle('on', on); }
  showPause(on) { this.el.pause.classList.toggle('on', on); }
  showHud(on) { this.el.hud.classList.toggle('on', on); }
  toggleHud() { this.visible = !this.visible; this.el.hud.classList.toggle('off', !this.visible); return this.visible; }
  toggleFps() { this.fpsOn = !this.fpsOn; this.el.fps.classList.toggle('on', this.fpsOn); }
  hint(on) { this.el.hint.classList.toggle('on', on); }

  setWeapon(i) { this.el.wname.textContent = WEAPONS[i].name; this.setAmmo(); }
  setAmmo() { const p = this.game.player; if (p) this.el.ammo.textContent = p.ammo[p.weapon]; }
  startReload(d) { this.reloadT = d; this.reloadDur = d; this.el.reload.classList.add('on'); }

  hitmarker(color) {
    const h = this.el.hitm;
    h.classList.remove('pop'); void h.offsetWidth; h.classList.add('pop');
  }
  popScore(points, color = '#fff') {
    const d = document.createElement('div');
    d.className = 'pp'; d.style.color = color; d.textContent = '+' + points;
    d.style.left = 22 + Math.random() * 26 + 'px'; d.style.top = -40 + Math.random() * 26 + 'px';
    this.el.pop.appendChild(d);
    setTimeout(() => d.remove(), 950);
  }
  feed(text, bold = '', color = '#fff') {
    const d = document.createElement('div');
    d.className = 'fd'; d.style.setProperty('--c', color);
    d.innerHTML = text + (bold ? `<b>${bold}</b>` : '');
    this.el.feed.prepend(d);
    while (this.el.feed.children.length > 6) this.el.feed.lastElementChild.remove();
    setTimeout(() => d.remove(), 4300);
  }
  /** Big centre-screen announcement (queued). */
  toast(t1, t2 = '', color = '#fff', priority = false) {
    if (priority) this.toastQ.unshift({ t1, t2, color }); else if (this.toastQ.length < 3) this.toastQ.push({ t1, t2, color });
    if (priority) this.toastT = 0;
  }
  bumpBot(type, n) {
    this.counts[type] = n;
    $('bc-' + type).textContent = n;
    const r = $('br-' + type);
    r.classList.remove('bump'); void r.offsetWidth; r.classList.add('bump');
  }

  update(dt, realDt) {
    const game = this.game, p = game.player, el = this.el;
    // score counter rolls up
    if (this.shownScore !== game.score) {
      const d = game.score - this.shownScore;
      this.shownScore += Math.abs(d) < 5 ? d : Math.ceil(d * Math.min(1, realDt * 9));
      el.score.textContent = this.shownScore.toLocaleString('ru-RU');
    }
    el.combo.classList.toggle('on', game.combo > 1);
    if (game.combo > 1) { el.comboX.textContent = '×' + game.combo; el.comboBar.style.transform = `scaleX(${Math.max(0, game.comboT / game.comboWindow)})`; }
    el.chaosBar.style.width = Math.round(game.chaos * 100) + '%';
    // crosshair
    const g = 7 + p.spread * 16 + p.moveAmt * 5 - p.aim * 4 + (p.weapon === 1 ? 6 : 0);
    el.cross.style.setProperty('--g', g.toFixed(1) + 'px');
    if (this.reloadT > 0) {
      this.reloadT -= dt;
      el.reloadBar.style.width = Math.round((1 - Math.max(0, this.reloadT) / this.reloadDur) * 100) + '%';
      if (this.reloadT <= 0) el.reload.classList.remove('on');
    }
    el.slowmo.classList.toggle('on', game.timeScale < 0.75 && game.state === 'play');
    // toasts
    this.toastT -= realDt;
    if (this.toastT <= 0 && this.toastQ.length) {
      const t = this.toastQ.shift();
      el.toast.children[0].textContent = t.t1; el.toast.children[1].textContent = t.t2;
      el.toast.style.color = t.color;
      el.toast.classList.remove('show'); void el.toast.offsetWidth; el.toast.classList.add('show');
      this.toastT = 1.7;
    }
    const pct = game.destruction.progress;
    const pt = Math.round(pct * 100);
    if (pt !== this._pct) { this._pct = pt; el.destrFill.style.width = Math.min(100, pct * 100) + '%'; el.destrPct.textContent = pt + '%'; }
    this.mapT -= realDt;
    if (this.mapT <= 0 && this.visible) { this.mapT = 0.07; this.drawMap(); }
    if (this.fpsOn) {
      this.fpsT -= realDt;
      if (this.fpsT <= 0) {
        this.fpsT = 0.35;
        const r = game.gfx.renderer.info.render;
        el.fps.textContent = `${Math.round(1000 / game.frameMs)} FPS · ${game.frameMs.toFixed(1)} мс\n${game.gfx.width}×${game.gfx.height} · ${r.calls} вызовов · ${(r.triangles / 1e6).toFixed(2)}M треуг.\nобломков: ${game.destruction.nActive} · роботов: ${game.bots.list.length} · машин: ${game.vehicles.list.length}`;
      }
    }
  }

  drawMap() {
    const game = this.game, c = this.ctx, S = 432, R = S / 2, p = game.player;
    const scale = 1.75; // px per metre
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, S, S);
    c.save();
    c.beginPath(); c.arc(R, R, R, 0, Math.PI * 2); c.clip();
    c.fillStyle = '#12151b'; c.fillRect(0, 0, S, S);
    // world -> map: player at centre, camera forward = up
    c.translate(R, R);
    c.rotate(p.camYaw - Math.PI);
    c.scale(-scale, scale); // world +x is to the left when looking along +z
    c.translate(-p.pos.x, -p.pos.z);
    const city = game.city, o = city.outer, range = R / scale + 30;
    // island
    c.fillStyle = '#272c36'; c.fillRect(-o, -o, o * 2, o * 2);
    c.fillStyle = '#4d4638'; c.fillRect(-o, o, o * 2, city.beachEnd - o);
    // blocks
    c.fillStyle = '#353b47';
    for (const col of city.blocks) for (const b of col) {
      if (b.x1 < p.pos.x - range || b.x0 > p.pos.x + range || b.z1 < p.pos.z - range || b.z0 > p.pos.z + range) continue;
      c.fillStyle = b.type === 'K' ? '#2c4a34' : b.type === 'P' ? '#2a2f39' : '#353b47';
      c.fillRect(b.x0, b.z0, b.x1 - b.x0, b.z1 - b.z0);
    }
    for (const b of game.buildings.list) {
      if (b.x1 < p.pos.x - range || b.x0 > p.pos.x + range || b.z1 < p.pos.z - range || b.z0 > p.pos.z + range) continue;
      c.fillStyle = b.destroyed ? '#6b2a1c' : b.height > 90 ? '#8a94a8' : b.height > 30 ? '#6d7687' : '#596170';
      c.fillRect(b.x0 + 0.6, b.z0 + 0.6, b.x1 - b.x0 - 1.2, b.z1 - b.z0 - 1.2);
    }
    for (const v of game.vehicles.list) {
      if (Math.abs(v.x - p.pos.x) > range || Math.abs(v.z - p.pos.z) > range) continue;
      c.fillStyle = v.hp <= 0 ? '#3a1d14' : v.mode === 'traffic' ? '#d7dbe2' : '#8b919c';
      c.fillRect(v.x - 1.4, v.z - 1.4, 2.8, 2.8);
    }
    for (const b of game.bots.list) {
      if (Math.abs(b.x - p.pos.x) > range || Math.abs(b.z - p.pos.z) > range) continue;
      c.fillStyle = BOT_COL[b.type];
      c.beginPath(); c.arc(b.x, b.z, b.react ? 4.6 : 2.7, 0, Math.PI * 2); c.fill();
    }
    c.restore();
    // player arrow
    c.save(); c.translate(R, R);
    c.fillStyle = '#fff'; c.strokeStyle = 'rgba(0,0,0,.6)'; c.lineWidth = 2;
    c.beginPath(); c.moveTo(0, -13); c.lineTo(9, 10); c.lineTo(0, 5); c.lineTo(-9, 10); c.closePath(); c.fill(); c.stroke();
    c.restore();
    const gr = c.createRadialGradient(R, R, R * 0.62, R, R, R);
    gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(1, 'rgba(0,0,0,0.55)');
    c.fillStyle = gr; c.fillRect(0, 0, S, S);
  }
}
