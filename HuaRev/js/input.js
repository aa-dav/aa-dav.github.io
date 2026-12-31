/**
 * Keyboard / pointer input. The camera only receives mouse deltas while the
 * game canvas owns the pointer lock, so the top-down editor can use the mouse
 * normally.
 */
export class Input {
  constructor(canvas) {
    this.canvas = canvas;
    this.keys = new Set();
    this.pressed = new Set();
    this.mouseDX = 0;
    this.mouseDY = 0;
    this.locked = false;
    this.mode = 'game';
    this.clicked = false;
    this.onKeyDown = null;
    this.onLockChange = null;

    window.addEventListener('keydown', (event) => {
      const target = event.target;
      const isEditable = target instanceof HTMLElement
        && (target.matches('input, select, textarea') || target.isContentEditable);
      if (isEditable) return;
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(event.code)) {
        event.preventDefault();
      }
      this.keys.add(event.code);
      if (!event.repeat) {
        this.pressed.add(event.code);
        if (this.onKeyDown) this.onKeyDown(event);
      }
    });

    window.addEventListener('keyup', (event) => {
      this.keys.delete(event.code);
    });

    window.addEventListener('blur', () => {
      this.keys.clear();
      this.pressed.clear();
      this.clicked = false;
    });

    document.addEventListener('mousemove', (event) => {
      if (!this.locked) return;
      this.mouseDX += event.movementX || 0;
      this.mouseDY += event.movementY || 0;
    });

    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === this.canvas;
      this.mouseDX = 0;
      this.mouseDY = 0;
      if (this.onLockChange) this.onLockChange(this.locked);
    });

    document.addEventListener('pointerlockerror', () => {
      this.locked = false;
      if (this.onLockChange) this.onLockChange(false);
    });

    this.canvas.addEventListener('mousedown', (event) => {
      if (event.button !== 0 || !this.canCapturePointer()) return;
      if (this.locked) {
        this.clicked = true;
        event.preventDefault();
        return;
      }
      event.preventDefault();
      this.requestLock();
    });

    this.canvas.addEventListener('contextmenu', (event) => event.preventDefault());
  }

  canCapturePointer() {
    return this.mode === 'game' || this.mode === 'editor3d';
  }

  setMode(mode) {
    this.mode = mode;
    this.clearMouse();
    this.clearPressed();
    this.clicked = false;
    if (!this.canCapturePointer()) this.exitLock();
  }

  isDown(code) {
    return this.keys.has(code);
  }

  consumePressed(code) {
    if (!this.pressed.has(code)) return false;
    this.pressed.delete(code);
    return true;
  }

  consumeClick() {
    if (!this.clicked) return false;
    this.clicked = false;
    return true;
  }

  clearPressed() {
    this.pressed.clear();
  }

  consumeMouse() {
    const result = { dx: this.mouseDX, dy: this.mouseDY };
    this.mouseDX = 0;
    this.mouseDY = 0;
    return result;
  }

  clearMouse() {
    this.mouseDX = 0;
    this.mouseDY = 0;
  }

  requestLock() {
    if (this.locked || !this.canCapturePointer()) return;
    try {
      const request = this.canvas.requestPointerLock({ unadjustedMovement: true });
      if (request && typeof request.catch === 'function') {
        request.catch(() => {
          if (this.locked || !this.canCapturePointer()) return;
          try {
            const fallback = this.canvas.requestPointerLock();
            if (fallback && typeof fallback.catch === 'function') fallback.catch(() => {});
          } catch {
            /* Pointer lock can be unavailable in embedded previews. */
          }
        });
      }
    } catch {
      try {
        const fallback = this.canvas.requestPointerLock();
        if (fallback && typeof fallback.catch === 'function') fallback.catch(() => {});
      } catch {
        /* Ignore; a second canvas click will retry. */
      }
    }
  }

  exitLock() {
    if (document.pointerLockElement) {
      try {
        document.exitPointerLock();
      } catch {
        /* Ignore. */
      }
    }
  }
}
