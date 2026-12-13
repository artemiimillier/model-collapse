// Keyboard + mouse (pointer lock) input state.
export const input = {
  keys: new Set(),
  pressed: new Set(),
  mouse: [false, false, false],
  mousePressed: [false, false, false],
  dx: 0,
  dy: 0,
  wheel: 0,
  locked: false,
  canvas: null,
  onLockChange: null,
  enabled: true,

  init(canvas) {
    this.canvas = canvas;
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Tab' || e.code === 'Space' || e.code.startsWith('Arrow') || e.code === 'F1' || e.code === 'F3') e.preventDefault();
      if (!e.repeat) this.pressed.add(e.code);
      this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });
    window.addEventListener('blur', () => {
      this.keys.clear();
      this.mouse[0] = this.mouse[1] = this.mouse[2] = false;
    });
    canvas.addEventListener('mousedown', (e) => {
      if (e.button < 3) {
        this.mouse[e.button] = true;
        this.mousePressed[e.button] = true;
      }
    });
    window.addEventListener('mouseup', (e) => {
      if (e.button < 3) this.mouse[e.button] = false;
    });
    window.addEventListener('mousemove', (e) => {
      if (this.locked) {
        // Guard against the rare huge spurious deltas some browsers emit.
        const mx = !Number.isFinite(e.movementX) || Math.abs(e.movementX) > 600 ? 0 : e.movementX;
        const my = !Number.isFinite(e.movementY) || Math.abs(e.movementY) > 600 ? 0 : e.movementY;
        this.dx += mx;
        this.dy += my;
      }
    });
    window.addEventListener(
      'wheel',
      (e) => {
        this.wheel += Math.sign(e.deltaY);
      },
      { passive: true }
    );
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === canvas;
      if (!this.locked) {
        this.mouse[0] = this.mouse[1] = this.mouse[2] = false;
      }
      if (this.onLockChange) this.onLockChange(this.locked);
    });
  },

  lock() {
    if (!this.canvas || this.locked) return;
    try {
      const p = this.canvas.requestPointerLock({ unadjustedMovement: true });
      if (p && p.catch) p.catch(() => {
        try { this.canvas.requestPointerLock(); } catch (e) { /* ignore */ }
      });
    } catch (e) {
      try { this.canvas.requestPointerLock(); } catch (e2) { /* ignore */ }
    }
  },
  unlock() {
    if (document.pointerLockElement) document.exitPointerLock();
  },

  down(code) {
    return this.keys.has(code);
  },
  hit(code) {
    return this.pressed.has(code);
  },
  endFrame() {
    this.pressed.clear();
    this.mousePressed[0] = this.mousePressed[1] = this.mousePressed[2] = false;
    this.dx = 0;
    this.dy = 0;
    this.wheel = 0;
  },
};
