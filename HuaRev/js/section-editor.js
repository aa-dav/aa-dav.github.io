import { clamp } from './math.js';
import { normalizeSection } from './level.js';

const CANVAS_SIZE = 360;
const PADDING = 26;
const HIT_RADIUS = 12;
const GRID_STEP = 1 / 32;
const ALT_GRID_STEP = GRID_STEP / 8;

const snap = (value, step) => Math.round(value / step) * step;

/**
 * Editor for the unit-square cross-section ("торец") of a profile. The polygon
 * is convex by construction: every edit is validated through normalizeSection
 * and rejected when it would become concave.
 */
export class SectionEditor {
  constructor({ onChange, onOpen, onClose } = {}) {
    this.onChange = onChange || (() => {});
    this.onOpen = onOpen || (() => {});
    this.onClose = onClose || (() => {});
    this.solid = null;
    this.open = false;
    this.selected = -1;
    this.drag = null;
    this.dpr = 1;
    this.mouse = null;
    this.altHeld = false;

    this.panel = document.getElementById('section-editor');
    this.canvas = document.getElementById('section-canvas');
    this.ctx = this.canvas ? this.canvas.getContext('2d') : null;
    this.dom = {
      target: document.getElementById('section-editor-target'),
      note: document.getElementById('section-editor-note'),
      close: document.getElementById('btn-section-close'),
      mirrorX: document.getElementById('btn-section-mirror-x'),
      mirrorY: document.getElementById('btn-section-mirror-y'),
      rotateLeft: document.getElementById('btn-section-rotate-left'),
      rotateRight: document.getElementById('btn-section-rotate-right'),
    };
    if (this.panel && this.canvas) this.bind();
  }

  isOpen() {
    return this.open;
  }

  openFor(solid) {
    if (!this.panel || !solid || solid.type !== 'profile' || !Array.isArray(solid.section)) return false;
    this.solid = solid;
    this.open = true;
    this.selected = -1;
    this.drag = null;
    this.mouse = null;
    this.altHeld = false;
    this.panel.setAttribute('aria-hidden', 'false');
    document.body.classList.add('is-section-editing');
    this.dom.target.textContent = `${solid.name.toUpperCase()} · ${solid.section.length} ВЕРШИН`;
    this.dom.note.textContent = '';
    this.draw();
    this.onOpen(solid);
    return true;
  }

  close() {
    if (!this.open) return;
    this.open = false;
    this.solid = null;
    this.drag = null;
    this.selected = -1;
    this.mouse = null;
    this.panel.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('is-section-editing');
    this.onClose();
  }

  bind() {
    this.dom.close?.addEventListener('click', () => this.close());
    this.dom.mirrorX?.addEventListener('click', () => this.mirror('x'));
    this.dom.mirrorY?.addEventListener('click', () => this.mirror('y'));
    this.dom.rotateLeft?.addEventListener('click', () => this.rotate(1));
    this.dom.rotateRight?.addEventListener('click', () => this.rotate(-1));

    this.canvas.addEventListener('pointerdown', (event) => {
      if (!this.open || !this.solid) return;
      const point = this.eventPoint(event);
      this.mouse = point;
      this.altHeld = event.altKey;
      const index = this.hitPoint(point.x, point.y);
      this.selected = index;
      if (index >= 0) {
        this.drag = { index };
        this.canvas.setPointerCapture(event.pointerId);
      }
      this.draw();
    });

    this.canvas.addEventListener('pointermove', (event) => {
      if (!this.open) return;
      const point = this.eventPoint(event);
      this.mouse = point;
      this.altHeld = event.altKey;
      if (!this.drag || !this.solid) return;
      const local = this.toLocal(point.x, point.y);
      const step = event.altKey ? ALT_GRID_STEP : GRID_STEP;
      const candidate = this.solid.section.map((item) => ({ ...item }));
      candidate[this.drag.index] = { x: snap(local.x, step), y: snap(local.y, step) };
      this.commit(candidate);
    });

    const endDrag = () => {
      this.drag = null;
    };
    this.canvas.addEventListener('pointerup', endDrag);
    this.canvas.addEventListener('pointercancel', endDrag);
    this.canvas.addEventListener('pointerleave', () => {
      this.mouse = null;
    });

    this.canvas.addEventListener('dblclick', (event) => {
      if (!this.open || !this.solid) return;
      const point = this.eventPoint(event);
      this.mouse = point;
      const edge = this.hitEdge(point.x, point.y);
      if (edge < 0) return;
      this.insertOnEdgeAt(edge, point);
    });

    window.addEventListener('keydown', (event) => {
      if (!this.open) return;
      if (event.code === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.close();
      } else if (event.code === 'Insert') {
        event.preventDefault();
        event.stopPropagation();
        this.insertAtMouse();
      } else if (event.code === 'Delete' || event.code === 'Backspace') {
        event.preventDefault();
        event.stopPropagation();
        this.deletePoint();
      }
    }, true);
  }

  eventPoint(event) {
    const rect = this.canvas.getBoundingClientRect();
    const scaleX = CANVAS_SIZE / Math.max(1, rect.width);
    const scaleY = CANVAS_SIZE / Math.max(1, rect.height);
    return {
      x: (event.clientX - rect.left) * scaleX,
      y: (event.clientY - rect.top) * scaleY,
    };
  }

  toLocal(screenX, screenY) {
    const span = CANVAS_SIZE - PADDING * 2;
    return {
      x: clamp((screenX - PADDING) / span, 0, 1),
      y: clamp(1 - (screenY - PADDING) / span, 0, 1),
    };
  }

  toScreen(point) {
    const span = CANVAS_SIZE - PADDING * 2;
    return {
      x: PADDING + point.x * span,
      y: PADDING + (1 - point.y) * span,
    };
  }

  hitPoint(screenX, screenY) {
    let best = -1;
    let bestDistance = HIT_RADIUS;
    this.solid.section.forEach((point, index) => {
      const screen = this.toScreen(point);
      const distance = Math.hypot(screen.x - screenX, screen.y - screenY);
      if (distance < bestDistance) {
        best = index;
        bestDistance = distance;
      }
    });
    return best;
  }

  hitEdge(screenX, screenY) {
    const local = this.toLocal(screenX, screenY);
    let best = -1;
    let bestDistance = 0.12;
    this.solid.section.forEach((a, index) => {
      const b = this.solid.section[(index + 1) % this.solid.section.length];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const lengthSq = dx * dx + dy * dy;
      if (lengthSq < 1e-8) return;
      const t = clamp(((local.x - a.x) * dx + (local.y - a.y) * dy) / lengthSq, 0, 1);
      const px = a.x + dx * t;
      const py = a.y + dy * t;
      const distance = Math.hypot(local.x - px, local.y - py);
      if (distance < bestDistance) {
        best = index;
        bestDistance = distance;
      }
    });
    return best;
  }

  /** Validates and applies a candidate section; returns false when concave. */
  commit(candidate) {
    const normalized = normalizeSection(candidate);
    if (!normalized) {
      this.dom.note.textContent = 'СЕЧЕНИЕ ДОЛЖНО БЫТЬ ВЫПУКЛЫМ';
      return false;
    }
    this.solid.section = normalized;
    this.syncMaterials();
    this.selected = Math.min(this.selected, normalized.length - 1);
    this.dom.note.textContent = '';
    this.dom.target.textContent = `${this.solid.name.toUpperCase()} · ${normalized.length} ВЕРШИН`;
    this.draw();
    this.onChange(this.solid);
    return true;
  }

  syncMaterials() {
    const materials = this.solid.wallMaterials;
    const fallback = materials[0];
    while (materials.length < this.solid.section.length) {
      materials.push(fallback ? { ...fallback } : { texture: 'concrete', scale: 1, offsetU: 0, offsetV: 0, rotation: 0 });
    }
    materials.length = this.solid.section.length;
  }

  /** INS: inserts a point on the edge under the mouse, snapped along the edge. */
  insertAtMouse() {
    if (!this.open || !this.solid) return;
    if (!this.mouse) {
      this.dom.note.textContent = 'НАВЕДИТЕСЬ НА ГРАНЬ';
      return;
    }
    const edge = this.hitEdge(this.mouse.x, this.mouse.y);
    if (edge < 0) {
      this.dom.note.textContent = 'НАВЕДИТЕСЬ НА ГРАНЬ';
      return;
    }
    this.insertOnEdgeAt(edge, this.mouse);
  }

  insertOnEdgeAt(edgeIndex, screenPoint) {
    const section = this.solid.section;
    const a = section[edgeIndex];
    const b = section[(edgeIndex + 1) % section.length];
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const lengthSq = ex * ex + ey * ey;
    if (lengthSq < 1e-9) return;
    const local = this.toLocal(screenPoint.x, screenPoint.y);
    const length = Math.sqrt(lengthSq);
    const tRaw = clamp(((local.x - a.x) * ex + (local.y - a.y) * ey) / lengthSq, 0, 1);
    const step = this.altHeld ? ALT_GRID_STEP : GRID_STEP;
    const distance = clamp(
      Math.round((tRaw * length) / step) * step,
      step,
      Math.max(step, length - step),
    );
    const t = distance / length;
    this.insertOnEdge(edgeIndex, { x: a.x + ex * t, y: a.y + ey * t });
  }

  insertOnEdge(edgeIndex, point) {
    const candidate = this.solid.section.map((item) => ({ ...item }));
    candidate.splice(edgeIndex + 1, 0, { x: point.x, y: point.y });
    if (this.commit(candidate)) {
      this.selected = edgeIndex + 1;
      this.draw();
    }
  }

  /** Mirrors the section across the vertical ('x') or horizontal ('y') axis. */
  mirror(axis) {
    if (!this.open || !this.solid) return;
    const candidate = this.solid.section.map((point) => (
      axis === 'x'
        ? { x: 1 - point.x, y: point.y }
        : { x: point.x, y: 1 - point.y }
    ));
    this.selected = -1;
    this.commit(candidate);
  }

  /**
   * Rotates the section by 90 degrees around the centre of the unit square.
   * `direction` is +1 for counter-clockwise and -1 for clockwise; a square maps
   * onto itself, so no fitting or rescaling is required.
   */
  rotate(direction) {
    if (!this.open || !this.solid) return;
    const angle = direction * (Math.PI / 2);
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const candidate = this.solid.section.map((point) => {
      const dx = point.x - 0.5;
      const dy = point.y - 0.5;
      return {
        x: 0.5 + dx * cos - dy * sin,
        y: 0.5 + dx * sin + dy * cos,
      };
    });
    this.selected = -1;
    this.commit(candidate);
  }

  deletePoint() {
    if (!this.open || !this.solid) return;
    if (this.selected < 0) {
      this.dom.note.textContent = 'ВЫБЕРИТЕ ТОЧКУ СЕЧЕНИЯ';
      return;
    }
    if (this.solid.section.length <= 3) {
      this.dom.note.textContent = 'МИНИМУМ 3 ТОЧКИ';
      return;
    }
    const candidate = this.solid.section
      .filter((_, index) => index !== this.selected)
      .map((item) => ({ ...item }));
    if (this.commit(candidate)) {
      this.selected = -1;
      this.draw();
    }
  }

  draw() {
    if (!this.ctx || !this.solid) return;
    this.resize();
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, CANVAS_SIZE, CANVAS_SIZE);

    ctx.fillStyle = 'rgba(5, 10, 8, 0.96)';
    ctx.fillRect(0, 0, CANVAS_SIZE, CANVAS_SIZE);

    const span = CANVAS_SIZE - PADDING * 2;
    for (let i = 0; i <= 32; i++) {
      const major = i % 8 === 0;
      ctx.strokeStyle = major ? 'rgba(150, 220, 200, 0.3)' : 'rgba(120, 190, 170, 0.11)';
      ctx.lineWidth = major ? 1.2 : 1;
      const x = PADDING + (span * i) / 32;
      const y = PADDING + (span * i) / 32;
      ctx.beginPath();
      ctx.moveTo(x, PADDING);
      ctx.lineTo(x, PADDING + span);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(PADDING, y);
      ctx.lineTo(PADDING + span, y);
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(180, 240, 225, 0.65)';
    ctx.lineWidth = 1.4;
    ctx.strokeRect(PADDING, PADDING, span, span);

    const points = this.solid.section;
    ctx.beginPath();
    const first = this.toScreen(points[0]);
    ctx.moveTo(first.x, first.y);
    for (let i = 1; i < points.length; i++) {
      const screen = this.toScreen(points[i]);
      ctx.lineTo(screen.x, screen.y);
    }
    ctx.closePath();
    ctx.fillStyle = 'rgba(80, 220, 180, 0.22)';
    ctx.fill();
    ctx.strokeStyle = '#8ef0d5';
    ctx.lineWidth = 2;
    ctx.stroke();

    points.forEach((point, index) => {
      const screen = this.toScreen(point);
      const selected = index === this.selected;
      ctx.fillStyle = selected ? '#f4fffb' : '#12231e';
      ctx.strokeStyle = selected ? '#ffffff' : '#79dcc4';
      ctx.lineWidth = selected ? 2.4 : 1.4;
      const size = selected ? 10 : 7;
      ctx.fillRect(screen.x - size / 2, screen.y - size / 2, size, size);
      ctx.strokeRect(screen.x - size / 2, screen.y - size / 2, size, size);
      ctx.fillStyle = 'rgba(210, 255, 244, 0.75)';
      ctx.font = '9px "Cascadia Mono", Consolas, monospace';
      ctx.fillText(String(index + 1), screen.x + 7, screen.y - 7);
    });

    ctx.fillStyle = 'rgba(140, 170, 160, 0.8)';
    ctx.font = '9px "Cascadia Mono", Consolas, monospace';
    ctx.fillText('0,1', 4, PADDING - 8);
    ctx.fillText('1,1', CANVAS_SIZE - PADDING - 12, PADDING - 8);
    ctx.fillText('0,0', 4, CANVAS_SIZE - 7);
    ctx.fillText('1,0', CANVAS_SIZE - PADDING - 12, CANVAS_SIZE - 7);

    if (this.mouse) {
      const local = this.toLocal(this.mouse.x, this.mouse.y);
      const step = this.altHeld ? ALT_GRID_STEP : GRID_STEP;
      const screen = this.toScreen({ x: snap(local.x, step), y: snap(local.y, step) });
      ctx.strokeStyle = 'rgba(220, 255, 245, 0.55)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(screen.x - 5, screen.y);
      ctx.lineTo(screen.x + 5, screen.y);
      ctx.moveTo(screen.x, screen.y - 5);
      ctx.lineTo(screen.x, screen.y + 5);
      ctx.stroke();
    }
  }

  resize() {
    if (!this.canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (this.canvas.width !== CANVAS_SIZE * dpr || this.canvas.height !== CANVAS_SIZE * dpr) {
      this.canvas.width = CANVAS_SIZE * dpr;
      this.canvas.height = CANVAS_SIZE * dpr;
    }
    this.dpr = dpr;
  }
}
