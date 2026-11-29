import { clamp, distanceToSegmentSquared, polygonSignedArea } from './math.js';
import { cloneMaterial, edgeKey } from './level.js';

const NODE_HIT_RADIUS = 10;
const MIN_ZOOM = 4;
const MAX_ZOOM = 260;
const SNAP_STEP = 0.25;

const snap = (value, step = SNAP_STEP) => Math.round(value / step) * step;

function segmentsIntersect(a, b, c, d) {
  const cross = (p, q, r) => (q.x - p.x) * (r.z - p.z) - (q.z - p.z) * (r.x - p.x);
  const abC = cross(a, b, c);
  const abD = cross(a, b, d);
  const cdA = cross(c, d, a);
  const cdB = cross(c, d, b);
  return ((abC > 1e-8 && abD < -1e-8) || (abC < -1e-8 && abD > 1e-8))
    && ((cdA > 1e-8 && cdB < -1e-8) || (cdA < -1e-8 && cdB > 1e-8));
}

function isSimplePolygon(points) {
  if (points.length < 3) return false;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    for (let j = i + 1; j < points.length; j++) {
      if (Math.abs(i - j) <= 1 || (i === 0 && j === points.length - 1)) continue;
      const c = points[j];
      const d = points[(j + 1) % points.length];
      if (segmentsIntersect(a, b, c, d)) return false;
    }
  }
  return true;
}

export class LevelEditor {
  constructor({ canvas, level, camera, texturePack, onChanged, onReset, onStatus }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.level = level;
    this.camera = camera;
    this.texturePack = texturePack;
    this.onChanged = onChanged || (() => {});
    this.onReset = onReset || (() => {});
    this.onStatus = onStatus || (() => {});

    this.active = false;
    this.tool = 'select';
    this.selection = null;
    this.selectedVertices = new Map();
    this.selectedSectors = new Set();
    this.hover = null;
    this.pan = { x: 0, z: 0 };
    this.zoom = 36;
    this.width = 1;
    this.height = 1;
    this.dpr = 1;
    this.hasFitted = false;
    this.drag = null;
    this.panDrag = null;
    this.marquee = null;
    this.draftPolygon = [];
    this.mouse = { x: 0, y: 0, worldX: 0, worldZ: 0 };
    this._dirty = false;

    this.dom = {
      empty: document.getElementById('inspector-empty'),
      fields: document.getElementById('inspector-fields'),
      name: document.getElementById('sector-name-input'),
      floor: document.getElementById('floor-height-input'),
      ceiling: document.getElementById('ceiling-height-input'),
      floorTexture: document.getElementById('floor-texture-input'),
      ceilingTexture: document.getElementById('ceiling-texture-input'),
      wallTexture: document.getElementById('wall-texture-input'),
      wallUpperTexture: document.getElementById('wall-upper-texture-input'),
      wallLowerTexture: document.getElementById('wall-lower-texture-input'),
      summary: document.getElementById('inspector-summary'),
      coords: document.getElementById('editor-coords'),
      status: document.getElementById('editor-status'),
      selectTool: document.getElementById('tool-select'),
      polygonTool: document.getElementById('tool-polygon'),
      deleteButton: document.getElementById('btn-delete-sector'),
      fitButton: document.getElementById('btn-fit-view'),
      exportButton: document.getElementById('btn-export-level'),
      resetButton: document.getElementById('btn-reset-level'),
    };

    this.populateTextureSelects();
    this.bindUi();
    this.bindPointer();
    this.refreshInspector();
    this.resize();
  }

  vertexKey(sectorId, vertexIndex) {
    return `${sectorId}:${vertexIndex}`;
  }

  isVertexSelected(sectorId, vertexIndex) {
    return this.selectedVertices.has(this.vertexKey(sectorId, vertexIndex));
  }

  getAffectedSectorIds() {
    const ids = new Set(this.selectedSectors);
    for (const vertex of this.selectedVertices.values()) ids.add(vertex.sectorId);
    return ids;
  }

  getAffectedSectors() {
    return [...this.getAffectedSectorIds()]
      .map((id) => this.level.getSectorById(id))
      .filter(Boolean);
  }

  getPrimarySector() {
    return this.getAffectedSectors()[0] || null;
  }

  getSingleSector() {
    const sectors = this.getAffectedSectors();
    return sectors.length === 1 ? sectors[0] : null;
  }

  syncSelectionSnapshot() {
    const sectors = this.getAffectedSectors();
    if (this.selectedVertices.size === 1 && sectors.length === 1) {
      const vertex = this.selectedVertices.values().next().value;
      this.selection = { sectorId: vertex.sectorId, vertexIndex: vertex.vertexIndex };
    } else if (this.selectedVertices.size > 0) {
      this.selection = {
        sectorId: sectors[0]?.id || null,
        vertexIndex: null,
        multi: true,
      };
    } else if (this.selectedSectors.size > 0) {
      this.selection = {
        sectorId: sectors[0]?.id || null,
        vertexIndex: null,
        multi: sectors.length > 1,
      };
    } else {
      this.selection = null;
    }
  }

  clearSelection() {
    this.selectedVertices.clear();
    this.selectedSectors.clear();
    this.selection = null;
  }

  selectSector(sectorId, additive = false) {
    if (!additive) {
      this.selectedVertices.clear();
      this.selectedSectors.clear();
    }
    if (!sectorId) {
      this.syncSelectionSnapshot();
      this.refreshInspector();
      return;
    }
    this.selectedSectors.add(sectorId);
    this.syncSelectionSnapshot();
    this.refreshInspector();
  }

  toggleVertexSelection(sectorId, vertexIndex) {
    const key = this.vertexKey(sectorId, vertexIndex);
    this.selectedSectors.clear();
    if (this.selectedVertices.has(key)) {
      this.selectedVertices.delete(key);
    } else {
      this.selectedVertices.set(key, { sectorId, vertexIndex });
    }
    this.syncSelectionSnapshot();
    this.refreshInspector();
  }

  selectVertices(entries, additive = false) {
    if (!additive) {
      this.selectedVertices.clear();
      this.selectedSectors.clear();
    }
    if (entries.length > 0) this.selectedSectors.clear();
    for (const entry of entries) {
      this.selectedVertices.set(
        this.vertexKey(entry.sectorId, entry.vertexIndex),
        { sectorId: entry.sectorId, vertexIndex: entry.vertexIndex },
      );
    }
    this.syncSelectionSnapshot();
    this.refreshInspector();
  }

  setLevel(level) {
    this.level = level;
    this.clearSelection();
    const firstSector = level.sectors[0];
    if (firstSector) {
      this.selectedSectors.add(firstSector.id);
      this.syncSelectionSnapshot();
    }
    this.hover = null;
    this.draftPolygon = [];
    this.drag = null;
    this.marquee = null;
    if (this.active) {
      this.fitView();
      this.hasFitted = true;
    }
    this.refreshInspector();
  }

  populateTextureSelects() {
    const textures = this.texturePack.manifest.textures;
    for (const select of [
      this.dom.floorTexture,
      this.dom.ceilingTexture,
      this.dom.wallTexture,
      this.dom.wallUpperTexture,
      this.dom.wallLowerTexture,
    ]) {
      select.innerHTML = '';
      for (const texture of textures) {
        const option = document.createElement('option');
        option.value = texture.id;
        option.textContent = texture.label || texture.id;
        select.appendChild(option);
      }
    }
  }

  bindUi() {
    this.dom.selectTool.addEventListener('click', () => this.setTool('select'));
    this.dom.polygonTool.addEventListener('click', () => this.setTool('polygon'));
    this.dom.deleteButton.addEventListener('click', () => this.deleteSelected());
    this.dom.fitButton.addEventListener('click', () => {
      this.fitView();
      this.setStatus('ВИД СОВМЕЩЁН С УРОВНЕМ');
    });
    this.dom.exportButton.addEventListener('click', () => this.exportLevel());
    this.dom.resetButton.addEventListener('click', () => {
      if (window.confirm('Сбросить все изменения и загрузить исходный уровень?')) {
        this.onReset();
      }
    });

    const applySector = () => {
      const sectors = this.getAffectedSectors();
      if (sectors.length === 0) return;
      const floorText = this.dom.floor.value.trim();
      const ceilingText = this.dom.ceiling.value.trim();
      const floor = floorText === '' ? null : Number(floorText);
      const ceiling = ceilingText === '' ? null : Number(ceilingText);
      if ((floor === null || !Number.isFinite(floor)) && (ceiling === null || !Number.isFinite(ceiling))) return;

      for (const sector of sectors) {
        if (floor !== null && Number.isFinite(floor)) sector.floorHeight = floor;
        if (ceiling !== null && Number.isFinite(ceiling)) sector.ceilingHeight = ceiling;
        if (sector.ceilingHeight <= sector.floorHeight + 0.1) {
          sector.ceilingHeight = sector.floorHeight + 0.25;
        }
      }
      this.level.rebuildTopology();
      this.refreshInspector();
      this.markModified(`ВЫСОТЫ ИЗМЕНЕНЫ · СЕКТОРОВ: ${sectors.length}`);
    };

    this.dom.floor.addEventListener('change', applySector);
    this.dom.ceiling.addEventListener('change', applySector);
    this.dom.floorTexture.addEventListener('change', () => this.applyTexture('floor', this.dom.floorTexture.value));
    this.dom.ceilingTexture.addEventListener('change', () => this.applyTexture('ceiling', this.dom.ceilingTexture.value));
    this.dom.wallTexture.addEventListener('change', () => this.applyTexture('wall', this.dom.wallTexture.value));
    this.dom.wallUpperTexture.addEventListener('change', () => this.applyTexture('wallUpper', this.dom.wallUpperTexture.value));
    this.dom.wallLowerTexture.addEventListener('change', () => this.applyTexture('wallLower', this.dom.wallLowerTexture.value));
    this.dom.name.addEventListener('input', () => {
      const sector = this.getSingleSector();
      if (!sector || !this.dom.name.value.trim()) return;
      sector.name = this.dom.name.value.slice(0, 64) || sector.id;
      this.onChanged({ topology: false, structure: false, reason: 'name' });
    });
  }

  applyTexture(surface, value) {
    const sectors = this.getAffectedSectors();
    if (sectors.length === 0 || !value) return;
    for (const sector of sectors) {
      if (surface === 'floor') {
        sector.floorMaterial.texture = value;
      } else if (surface === 'ceiling') {
        sector.ceilingMaterial.texture = value;
      } else if (surface === 'wall') {
        for (const material of sector.wallMaterials) material.texture = value;
      } else if (surface === 'wallUpper') {
        for (const material of sector.wallUpperMaterials) material.texture = value;
      } else if (surface === 'wallLower') {
        for (const material of sector.wallLowerMaterials) material.texture = value;
      }
    }
    this.markModified(`ТЕКСТУРА ИЗМЕНЕНА · СЕКТОРОВ: ${sectors.length}`);
  }

  bindPointer() {
    const canvas = this.canvas;
    canvas.addEventListener('contextmenu', (event) => event.preventDefault());

    canvas.addEventListener('pointerdown', (event) => {
      if (!this.active) return;
      const point = this.eventPoint(event);
      this.updateMouse(point.x, point.y);

      if (event.button === 1 || event.button === 2) {
        event.preventDefault();
        this.panDrag = { x: point.x, y: point.y, panX: this.pan.x, panZ: this.pan.z };
        canvas.setPointerCapture(event.pointerId);
        canvas.style.cursor = 'grabbing';
        return;
      }

      if (event.button !== 0) return;

      if (this.tool === 'polygon') {
        const firstScreen = this.draftPolygon.length >= 3
          ? this.worldToScreen(this.draftPolygon[0].x, this.draftPolygon[0].z)
          : null;
        if (firstScreen && Math.hypot(firstScreen.x - point.x, firstScreen.y - point.y) <= NODE_HIT_RADIUS + 2) {
          this.finishPolygon();
          return;
        }

        const node = this.findNodeAt(point.x, point.y);
        if (node) {
          const source = this.level.sectors[node.sectorIndex];
          this.addDraftPoint(source.polygon[node.vertexIndex]);
        } else {
          const world = this.screenToWorld(point.x, point.y);
          this.addDraftPoint({
            x: snap(world.x, event.altKey ? 0.05 : SNAP_STEP),
            z: snap(world.z, event.altKey ? 0.05 : SNAP_STEP),
          });
        }
        return;
      }

      const node = this.findNodeAt(point.x, point.y);
      if (node) {
        const sector = this.level.sectors[node.sectorIndex];
        if (event.shiftKey) {
          this.toggleVertexSelection(sector.id, node.vertexIndex);
          this.setStatus(`ВЫДЕЛЕНО ВЕРШИН: ${this.selectedVertices.size}`);
          return;
        }

        if (!this.isVertexSelected(sector.id, node.vertexIndex)) {
          this.selectVertices([{ sectorId: sector.id, vertexIndex: node.vertexIndex }], false);
        }
        const world = this.screenToWorld(point.x, point.y);
        this.startGroupDrag(world.x, world.z, sector.polygon[node.vertexIndex]);
        canvas.setPointerCapture(event.pointerId);
        canvas.style.cursor = 'move';
        this.refreshInspector();
        this.setStatus(`ПЕРЕТАСКИВАНИЕ: ${this.selectedVertices.size} ВЕРШ.`);
        return;
      }

      this.marquee = {
        startX: point.x,
        startY: point.y,
        currentX: point.x,
        currentY: point.y,
        additive: event.shiftKey,
        activated: false,
        pointerId: event.pointerId,
      };
      canvas.setPointerCapture(event.pointerId);
      canvas.style.cursor = 'crosshair';
    });

    canvas.addEventListener('pointermove', (event) => {
      if (!this.active) return;
      const point = this.eventPoint(event);
      this.updateMouse(point.x, point.y);

      if (this.panDrag) {
        this.pan.x = this.panDrag.panX - (point.x - this.panDrag.x) / this.zoom;
        this.pan.z = this.panDrag.panZ - (point.y - this.panDrag.y) / this.zoom;
        return;
      }

      if (this.tool === 'polygon') {
        this.hover = this.findHover(point.x, point.y);
        this.canvas.style.cursor = 'crosshair';
        return;
      }

      if (this.marquee) {
        this.marquee.currentX = point.x;
        this.marquee.currentY = point.y;
        if (Math.hypot(point.x - this.marquee.startX, point.y - this.marquee.startY) > 4) {
          this.marquee.activated = true;
        }
        return;
      }

      if (this.drag) {
        const world = this.screenToWorld(point.x, point.y);
        let dx = world.x - this.drag.startWorldX;
        let dz = world.z - this.drag.startWorldZ;
        if (!event.altKey) {
          // Snap the grabbed vertex to the visible grid instead of snapping
          // only the mouse delta. This re-aligns points inserted into angled
          // edges, which otherwise keep a permanent fractional offset.
          const targetX = snap(this.drag.anchorX + dx);
          const targetZ = snap(this.drag.anchorZ + dz);
          dx = targetX - this.drag.anchorX;
          dz = targetZ - this.drag.anchorZ;
        }
        this.level.moveVertices(this.drag.originals, dx, dz);
        this.markModified('ГЕОМЕТРИЯ ИЗМЕНЕНА');
        this.refreshInspector(false);
        return;
      }

      this.hover = this.findHover(point.x, point.y);
      this.canvas.style.cursor = this.hover?.kind === 'node' ? 'move' : 'crosshair';
    });

    const endPointer = (event) => {
      if (!this.active) return;
      if (this.panDrag) {
        this.panDrag = null;
        this.canvas.style.cursor = 'crosshair';
        return;
      }
      if (this.marquee) {
        const marquee = this.marquee;
        this.marquee = null;
        if (marquee.activated) {
          this.applyMarqueeSelection(marquee);
        } else {
          this.handleMapClick(marquee.startX, marquee.startY, marquee.additive);
        }
        this.canvas.style.cursor = 'crosshair';
        return;
      }
      if (this.drag) {
        this.drag = null;
        this.canvas.style.cursor = 'crosshair';
        const cleanup = this.level.cleanupDegenerateSectors();
        if (cleanup.changed) {
          this.clearSelection();
          this.refreshInspector();
          this.markModified(cleanup.removedSectorIds.length > 0
            ? 'СЕКТОР ВЫРОДИЛСЯ И УДАЛЁН'
            : 'СОВПАВШИЕ ТОЧКИ УДАЛЕНЫ');
        } else {
          this.markModified('ГЕОМЕТРИЯ ИЗМЕНЕНА');
        }
      }
    };

    canvas.addEventListener('pointerup', endPointer);
    canvas.addEventListener('pointercancel', () => {
      this.panDrag = null;
      this.drag = null;
      this.marquee = null;
      this.canvas.style.cursor = 'crosshair';
    });

    canvas.addEventListener('dblclick', (event) => {
      if (!this.active || this.tool !== 'polygon' || this.draftPolygon.length < 3) return;
      event.preventDefault();
      this.finishPolygon();
    });

    canvas.addEventListener('wheel', (event) => {
      if (!this.active) return;
      event.preventDefault();
      const point = this.eventPoint(event);
      const before = this.screenToWorld(point.x, point.y);
      const factor = Math.exp(-event.deltaY * 0.0014);
      this.zoom = clamp(this.zoom * factor, MIN_ZOOM, MAX_ZOOM);
      const after = this.screenToWorld(point.x, point.y);
      this.pan.x += before.x - after.x;
      this.pan.z += before.z - after.z;
    }, { passive: false });
  }

  eventPoint(event) {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: clamp(event.clientX - rect.left, 0, this.width),
      y: clamp(event.clientY - rect.top, 0, this.height),
    };
  }

  updateMouse(x, y) {
    this.mouse.x = x;
    this.mouse.y = y;
    const world = this.screenToWorld(x, y);
    this.mouse.worldX = world.x;
    this.mouse.worldZ = world.z;
    if (this.dom.coords) {
      this.dom.coords.textContent = `X ${world.x.toFixed(2)} / Z ${world.z.toFixed(2)}`;
    }
  }

  startGroupDrag(startWorldX, startWorldZ, anchorPoint) {
    const seen = new Set();
    const originals = [];
    for (const entry of this.selectedVertices.values()) {
      if (!this.level.getSectorById(entry.sectorId)) continue;
      const coincident = this.level.collectCoincidentVertices(entry.sectorId, entry.vertexIndex);
      for (const item of coincident) {
        const key = `${item.sectorIndex}:${item.vertexIndex}`;
        if (seen.has(key)) continue;
        seen.add(key);
        originals.push(item);
      }
    }
    this.drag = {
      startWorldX,
      startWorldZ,
      anchorX: anchorPoint?.x ?? startWorldX,
      anchorZ: anchorPoint?.z ?? startWorldZ,
      originals,
    };
  }

  handleMapClick(screenX, screenY, additive) {
    const world = this.screenToWorld(screenX, screenY);
    const sectorIndex = this.level.findSectorIndexAt(world.x, world.z);
    if (sectorIndex >= 0) {
      const sector = this.level.sectors[sectorIndex];
      this.selectSector(sector.id, additive);
      this.setStatus(additive ? 'СЕКТОР ДОБАВЛЕН В ВЫДЕЛЕНИЕ' : 'СЕКТОР ВЫБРАН');
    } else if (!additive) {
      this.clearSelection();
      this.refreshInspector();
      this.setStatus('НИЧЕГО НЕ ВЫБРАНО');
    }
  }

  applyMarqueeSelection(marquee) {
    const minX = Math.min(marquee.startX, marquee.currentX);
    const maxX = Math.max(marquee.startX, marquee.currentX);
    const minY = Math.min(marquee.startY, marquee.currentY);
    const maxY = Math.max(marquee.startY, marquee.currentY);
    const entries = [];

    for (const sector of this.level.sectors) {
      for (let vertexIndex = 0; vertexIndex < sector.polygon.length; vertexIndex++) {
        const point = sector.polygon[vertexIndex];
        const screen = this.worldToScreen(point.x, point.z);
        if (screen.x >= minX && screen.x <= maxX && screen.y >= minY && screen.y <= maxY) {
          entries.push({ sectorId: sector.id, vertexIndex });
        }
      }
    }

    this.selectVertices(entries, marquee.additive);
    if (entries.length === 0 && !marquee.additive) {
      this.setStatus('НИЧЕГО НЕ ВЫБРАНО');
    } else {
      this.setStatus(`ВЫДЕЛЕНО ВЕРШИН: ${this.selectedVertices.size} · СЕКТОРОВ: ${this.getAffectedSectors().length}`);
    }
  }

  addDraftPoint(point) {
    const previous = this.draftPolygon[this.draftPolygon.length - 1];
    if (previous && Math.hypot(previous.x - point.x, previous.z - point.z) < 1e-4) return;
    this.draftPolygon.push({ x: point.x, z: point.z });
    this.setStatus(`ВЕРШИН: ${this.draftPolygon.length} · ENTER — ЗАВЕРШИТЬ`);
  }

  removeLastDraftPoint() {
    if (this.draftPolygon.length === 0) return;
    this.draftPolygon.pop();
    this.setStatus(this.draftPolygon.length
      ? `ВЕРШИН: ${this.draftPolygon.length} · ENTER — ЗАВЕРШИТЬ`
      : 'ТОЧКА НАЧАЛА КОМНАТЫ');
  }

  finishPolygon() {
    const points = this.draftPolygon.map((point) => ({ ...point }));
    if (points.length > 1) {
      const first = points[0];
      const last = points[points.length - 1];
      if (Math.hypot(first.x - last.x, first.z - last.z) < 1e-4) points.pop();
    }
    if (points.length < 3) {
      this.setStatus('НУЖНО МИНИМУМ 3 ВЕРШИНЫ');
      return;
    }
    if (Math.abs(polygonSignedArea(points)) < 0.25) {
      this.setStatus('ПЛОЩАДЬ КОМНАТЫ СЛИШКОМ МАЛА');
      return;
    }
    if (!isSimplePolygon(points)) {
      this.setStatus('ПОЛИГОН ПЕРЕСЕКАЕТ САМ СЕБЯ');
      return;
    }

    if (polygonSignedArea(points) < 0) points.reverse();
    const source = this.getPrimarySector();
    const wallMaterial = cloneMaterial(
      source?.wallMaterials?.[0] || this.level.defaults.wallMaterial,
    );
    const wallUpperMaterial = cloneMaterial(source?.wallUpperMaterials?.[0] || wallMaterial);
    const wallLowerMaterial = cloneMaterial(source?.wallLowerMaterials?.[0] || wallMaterial);
    const sector = this.level.createSector({
      polygon: points,
      floorHeight: source?.floorHeight ?? this.level.defaults.floorHeight,
      ceilingHeight: source?.ceilingHeight ?? this.level.defaults.ceilingHeight,
      floorMaterial: cloneMaterial(source?.floorMaterial || this.level.defaults.floorMaterial),
      ceilingMaterial: cloneMaterial(source?.ceilingMaterial || this.level.defaults.ceilingMaterial),
      wallMaterials: points.map(() => cloneMaterial(wallMaterial)),
      wallUpperMaterials: points.map(() => cloneMaterial(wallUpperMaterial)),
      wallLowerMaterials: points.map(() => cloneMaterial(wallLowerMaterial)),
    });
    this.draftPolygon = [];
    this.selectedVertices.clear();
    this.selectedSectors.clear();
    this.selectedSectors.add(sector.id);
    this.syncSelectionSnapshot();
    this.setTool('select');
    this.markModified('СЕКТОР СОЗДАН');
    this.refreshInspector();
  }

  cancelPolygon() {
    this.draftPolygon = [];
    this.setStatus('СОЗДАНИЕ КОМНАТЫ ОТМЕНЕНО');
  }

  setActive(active) {
    this.active = active;
    if (active) {
      this.resize();
      if (!this.hasFitted) {
        this.fitView();
        this.hasFitted = true;
      }
      if (this.getAffectedSectorIds().size === 0 && this.level.sectors.length > 0) {
        const currentIndex = this.level.findSectorIndexAt(this.camera.position[0], this.camera.position[2]);
        const sector = this.level.sectors[currentIndex >= 0 ? currentIndex : 0];
        this.selectedSectors.add(sector.id);
        this.syncSelectionSnapshot();
      }
      this.refreshInspector();
      this.setStatus(this._dirty ? 'ЕСТЬ НЕСОХРАНЁННЫЕ ИЗМЕНЕНИЯ' : 'ПЛАН ЗАГРУЖЕН');
    } else {
      this.draftPolygon = [];
      this.drag = null;
      this.panDrag = null;
      this.marquee = null;
    }
  }

  setTool(tool) {
    this.tool = tool;
    this.dom.selectTool.classList.toggle('is-active', tool === 'select');
    this.dom.polygonTool.classList.toggle('is-active', tool === 'polygon');
    this.draftPolygon = [];
    this.marquee = null;
    this.drag = null;
    this.setStatus(tool === 'polygon'
      ? 'КЛИКАМИ ЗАДАЙТЕ ВЕРШИНЫ · ENTER — ЗАВЕРШИТЬ'
      : 'ВЫБОР И ПЕРЕТАСКИВАНИЕ УЗЛОВ');
  }

  handleKeyDown(event) {
    if (!this.active) return;
    const target = event.target;
    if (target instanceof HTMLElement && (target.matches('input, select, textarea') || target.isContentEditable)) return;

    if (event.code === 'KeyV') {
      this.setTool('select');
      event.preventDefault();
    } else if (event.code === 'KeyR') {
      this.setTool('polygon');
      event.preventDefault();
    } else if (event.code === 'Insert') {
      this.insertPointAtMouse(event.altKey ? 0.05 : SNAP_STEP);
      event.preventDefault();
    } else if (event.code === 'Enter' && this.tool === 'polygon') {
      this.finishPolygon();
      event.preventDefault();
    } else if (event.code === 'Backspace' && this.tool === 'polygon') {
      this.removeLastDraftPoint();
      event.preventDefault();
    } else if (event.code === 'Delete' || event.code === 'Backspace') {
      this.deleteSelected();
      event.preventDefault();
    } else if (event.code === 'Escape') {
      if (this.tool === 'polygon' && this.draftPolygon.length > 0) {
        this.cancelPolygon();
      } else {
        this.clearSelection();
        this.drag = null;
        this.marquee = null;
        this.refreshInspector();
        this.setStatus('ВЫДЕЛЕНИЕ СНЯТО');
      }
    }
  }

  deleteSelected() {
    const ids = [...this.getAffectedSectorIds()];
    if (ids.length === 0) return;
    if (ids.length >= this.level.sectors.length) {
      this.setStatus('НЕЛЬЗЯ УДАЛИТЬ ВСЕ СЕКТОРА');
      return;
    }
    if (this.level.removeSectorsByIds(ids)) {
      this.clearSelection();
      this.refreshInspector();
      this.markModified(`УДАЛЕНО СЕКТОРОВ: ${ids.length}`);
    }
  }

  setCommonNumber(input, values) {
    const first = values[0];
    const same = values.every((value) => Math.abs(value - first) < 1e-6);
    input.value = same ? String(first) : '';
    input.placeholder = same ? '' : '—';
  }

  setCommonSelect(select, values) {
    const first = values[0];
    const same = values.every((value) => value === first);
    if (same && [...select.options].some((option) => option.value === first)) {
      select.value = first;
    } else {
      select.selectedIndex = -1;
    }
  }

  refreshInspector(updateFields = true) {
    const sectors = this.getAffectedSectors();
    if (sectors.length === 0) {
      this.dom.empty.style.display = '';
      this.dom.fields.style.display = 'none';
      return;
    }
    this.dom.empty.style.display = 'none';
    this.dom.fields.style.display = '';
    if (this.dom.summary) {
      this.dom.summary.textContent = `СЕКТОРОВ: ${sectors.length} · ВЕРШИН: ${this.selectedVertices.size}`;
    }
    if (!updateFields) return;

    const single = sectors.length === 1 ? sectors[0] : null;
    this.dom.name.disabled = !single;
    this.dom.name.value = single ? single.name : '';
    this.dom.name.placeholder = single ? '' : 'НЕСКОЛЬКО СЕКТОРОВ';

    this.setCommonNumber(this.dom.floor, sectors.map((sector) => sector.floorHeight));
    this.setCommonNumber(this.dom.ceiling, sectors.map((sector) => sector.ceilingHeight));
    this.setCommonSelect(this.dom.floorTexture, sectors.map((sector) => sector.floorMaterial.texture));
    this.setCommonSelect(this.dom.ceilingTexture, sectors.map((sector) => sector.ceilingMaterial.texture));
    const wallTextures = sectors.flatMap((sector) => sector.wallMaterials.map((material) => material.texture));
    this.setCommonSelect(this.dom.wallTexture, wallTextures);
    const upperTextures = sectors.flatMap((sector) => sector.wallUpperMaterials.map((material) => material.texture));
    const lowerTextures = sectors.flatMap((sector) => sector.wallLowerMaterials.map((material) => material.texture));
    this.setCommonSelect(this.dom.wallUpperTexture, upperTextures);
    this.setCommonSelect(this.dom.wallLowerTexture, lowerTextures);
  }

  markModified(message) {
    this._dirty = true;
    this.onChanged({ topology: true, structure: true, reason: 'edit' });
    this.setStatus(message, true);
  }

  setStatus(message, dirty = this._dirty) {
    this.onStatus(message, dirty);
    if (this.dom.status) {
      this.dom.status.textContent = message;
      this.dom.status.classList.toggle('is-dirty', dirty);
    }
  }

  markSaved() {
    this._dirty = false;
    this.setStatus('ПЛАН СИНХРОНИЗИРОВАН', false);
  }

  markDirty(message = 'ЕСТЬ НЕСОХРАНЁННЫЕ ИЗМЕНЕНИЯ') {
    this._dirty = true;
    this.setStatus(message, true);
  }

  exportLevel() {
    const json = JSON.stringify(this.level.toJSON(), null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const safeName = this.level.name.toLowerCase().replace(/[^a-z0-9а-яё_-]+/giu, '-').replace(/^-+|-+$/g, '') || 'level';
    link.href = url;
    link.download = `${safeName}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    this.markSaved();
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const width = Math.max(1, Math.round(rect.width || window.innerWidth));
    const height = Math.max(1, Math.round(rect.height || window.innerHeight));
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.width = width;
    this.height = height;
    this.canvas.width = Math.max(1, Math.round(width * this.dpr));
    this.canvas.height = Math.max(1, Math.round(height * this.dpr));
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    if (!this.hasFitted) this.fitView();
  }

  fitView() {
    const bounds = this.level.getBounds();
    const width = Math.max(1, bounds.maxX - bounds.minX);
    const depth = Math.max(1, bounds.maxZ - bounds.minZ);
    const padding = 80;
    const zoomX = (this.width - padding * 2) / Math.max(1, width);
    const zoomZ = (this.height - padding * 2) / Math.max(1, depth);
    this.zoom = clamp(Math.min(zoomX, zoomZ), MIN_ZOOM, MAX_ZOOM);
    this.pan.x = (bounds.minX + bounds.maxX) * 0.5;
    this.pan.z = (bounds.minZ + bounds.maxZ) * 0.5;
  }

  worldToScreen(x, z) {
    return {
      x: this.width * 0.5 + (x - this.pan.x) * this.zoom,
      y: this.height * 0.5 + (z - this.pan.z) * this.zoom,
    };
  }

  screenToWorld(x, y) {
    return {
      x: this.pan.x + (x - this.width * 0.5) / this.zoom,
      z: this.pan.z + (y - this.height * 0.5) / this.zoom,
    };
  }

  findNodeAt(screenX, screenY) {
    let best = null;
    let bestDistance = NODE_HIT_RADIUS;
    const selectedIds = this.getAffectedSectorIds();

    for (let sectorIndex = 0; sectorIndex < this.level.sectors.length; sectorIndex++) {
      const sector = this.level.sectors[sectorIndex];
      for (let vertexIndex = 0; vertexIndex < sector.polygon.length; vertexIndex++) {
        const point = sector.polygon[vertexIndex];
        const screen = this.worldToScreen(point.x, point.z);
        const distance = Math.hypot(screen.x - screenX, screen.y - screenY);
        if (distance > bestDistance) continue;
        const favored = selectedIds.has(sector.id) ? -0.5 : 0;
        if (!best || distance + favored < best.distance) {
          best = {
            sectorIndex,
            vertexIndex,
            distance: distance + favored,
          };
          bestDistance = Math.min(NODE_HIT_RADIUS, distance);
        }
      }
    }
    return best;
  }

  findEdgeAt(screenX, screenY, threshold = 8) {
    let best = null;
    const thresholdSq = threshold * threshold;
    for (let sectorIndex = 0; sectorIndex < this.level.sectors.length; sectorIndex++) {
      const sector = this.level.sectors[sectorIndex];
      for (let edgeIndex = 0; edgeIndex < sector.polygon.length; edgeIndex++) {
        const a = sector.polygon[edgeIndex];
        const b = sector.polygon[(edgeIndex + 1) % sector.polygon.length];
        const pa = this.worldToScreen(a.x, a.z);
        const pb = this.worldToScreen(b.x, b.z);
        const distanceSq = distanceToSegmentSquared(screenX, screenY, pa.x, pa.y, pb.x, pb.y);
        if (distanceSq > thresholdSq) continue;
        if (!best || distanceSq < best.distanceSq) {
          best = { sectorIndex, edgeIndex, distanceSq };
        }
      }
    }
    return best;
  }

  remapSelectionAfterInsert(sectorId, insertIndex) {
    const next = new Map();
    for (const entry of this.selectedVertices.values()) {
      const vertexIndex = entry.sectorId === sectorId && entry.vertexIndex >= insertIndex
        ? entry.vertexIndex + 1
        : entry.vertexIndex;
      next.set(this.vertexKey(entry.sectorId, vertexIndex), {
        sectorId: entry.sectorId,
        vertexIndex,
      });
    }
    this.selectedVertices = next;
    this.syncSelectionSnapshot();
  }

  insertPointAtMouse(snapStep = SNAP_STEP) {
    if (this.tool !== 'select') {
      this.setStatus('ВСТАВКА ТОЧКИ ДОСТУПНА В РЕЖИМЕ ВЫБОРА');
      return;
    }
    const edge = this.findEdgeAt(this.mouse.x, this.mouse.y);
    if (!edge) {
      this.setStatus('НАВЕДИТЕСЬ НА ЛИНИЮ, КУДА ВСТАВИТЬ ТОЧКУ');
      return;
    }

    const sector = this.level.sectors[edge.sectorIndex];
    const a = sector.polygon[edge.edgeIndex];
    const b = sector.polygon[(edge.edgeIndex + 1) % sector.polygon.length];
    const ex = b.x - a.x;
    const ez = b.z - a.z;
    const length = Math.hypot(ex, ez);
    if (length < 1e-4) return;

    const world = this.screenToWorld(this.mouse.x, this.mouse.y);
    const projection = ((world.x - a.x) * ex + (world.z - a.z) * ez) / (length * length);
    let distance = clamp(projection, 0, 1) * length;
    distance = Math.round(distance / snapStep) * snapStep;
    if (distance <= 0.2 || distance >= length - 0.2) {
      this.setStatus('ТОЧКА СЛИШКОМ БЛИЗКО К КОНЦУ ЛИНИИ');
      return;
    }

    const point = {
      x: a.x + (ex / length) * distance,
      z: a.z + (ez / length) * distance,
    };
    const key = edgeKey(a.x, a.z, b.x, b.z);
    const matches = [];
    for (let sectorIndex = 0; sectorIndex < this.level.sectors.length; sectorIndex++) {
      const candidate = this.level.sectors[sectorIndex];
      for (let edgeIndex = 0; edgeIndex < candidate.polygon.length; edgeIndex++) {
        const ca = candidate.polygon[edgeIndex];
        const cb = candidate.polygon[(edgeIndex + 1) % candidate.polygon.length];
        if (edgeKey(ca.x, ca.z, cb.x, cb.z) === key) {
          matches.push({ sectorIndex, edgeIndex });
        }
      }
    }
    if (matches.length === 0) return;

    for (const match of matches) {
      const target = this.level.sectors[match.sectorIndex];
      const insertIndex = match.edgeIndex + 1;
      target.polygon.splice(insertIndex, 0, { x: point.x, z: point.z });
      target.wallMaterials.splice(insertIndex, 0, cloneMaterial(target.wallMaterials[match.edgeIndex]));
      target.wallUpperMaterials.splice(insertIndex, 0, cloneMaterial(target.wallUpperMaterials[match.edgeIndex]));
      target.wallLowerMaterials.splice(insertIndex, 0, cloneMaterial(target.wallLowerMaterials[match.edgeIndex]));
      this.remapSelectionAfterInsert(target.id, insertIndex);
    }

    this.level.rebuildTopology();
    this.refreshInspector();
    this.markModified('ТОЧКА ВСТАВЛЕНА В ЛИНИЮ');
  }

  findHover(screenX, screenY) {
    const node = this.findNodeAt(screenX, screenY);
    if (node) return { kind: 'node', ...node };
    const edge = this.findEdgeAt(screenX, screenY);
    if (edge) return { kind: 'edge', ...edge };
    const world = this.screenToWorld(screenX, screenY);
    const sectorIndex = this.level.findSectorIndexAt(world.x, world.z);
    if (sectorIndex >= 0) return { kind: 'sector', sectorIndex };
    return null;
  }

  update() {
    if (!this.active) return;
    this.draw();
  }

  draw() {
    const ctx = this.ctx;
    const level = this.level;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);

    this.drawBackground(ctx);
    this.drawGrid(ctx);

    const selectedIds = this.getAffectedSectorIds();

    for (let i = 0; i < level.sectors.length; i++) {
      const sector = level.sectors[i];
      this.drawSectorFill(ctx, sector, i, selectedIds);
    }

    for (let i = 0; i < level.sectors.length; i++) {
      const sector = level.sectors[i];
      this.drawSectorWalls(ctx, sector, i, selectedIds);
    }

    this.drawNodes(ctx, selectedIds);
    this.drawSectorLabels(ctx);
    this.drawPlayerMarker(ctx);

    if (this.tool === 'polygon' && this.draftPolygon.length > 0) {
      this.drawDraftPolygon(ctx);
    }

    if (this.marquee?.activated) {
      this.drawMarquee(ctx);
    }

    if (this.drag) {
      ctx.save();
      ctx.fillStyle = 'rgba(232, 180, 91, 0.92)';
      ctx.font = '10px "Cascadia Mono", Consolas, monospace';
      ctx.fillText(`ПЕРЕТАСКИВАНИЕ: ${this.selectedVertices.size} ВЕРШ.`, 20, this.height - 64);
      ctx.restore();
    }
  }

  drawMarquee(ctx) {
    const marquee = this.marquee;
    if (!marquee) return;
    const x = Math.min(marquee.startX, marquee.currentX);
    const y = Math.min(marquee.startY, marquee.currentY);
    const width = Math.abs(marquee.currentX - marquee.startX);
    const height = Math.abs(marquee.currentY - marquee.startY);
    ctx.save();
    ctx.fillStyle = 'rgba(232, 180, 91, 0.08)';
    ctx.fillRect(x, y, width, height);
    ctx.strokeStyle = '#ffd27d';
    ctx.lineWidth = 1.2;
    ctx.setLineDash([5, 4]);
    ctx.strokeRect(x + 0.5, y + 0.5, width, height);
    ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(255, 210, 125, 0.9)';
    ctx.font = '9px "Cascadia Mono", Consolas, monospace';
    ctx.fillText(`${width.toFixed(0)} × ${height.toFixed(0)} px`, x + 6, y - 5);
    ctx.restore();
  }

  drawBackground(ctx) {
    const gradient = ctx.createRadialGradient(
      this.width * 0.5,
      this.height * 0.45,
      Math.min(this.width, this.height) * 0.1,
      this.width * 0.5,
      this.height * 0.5,
      Math.max(this.width, this.height) * 0.75,
    );
    gradient.addColorStop(0, '#101611');
    gradient.addColorStop(0.7, '#090d0a');
    gradient.addColorStop(1, '#060807');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, this.width, this.height);

    // Faint scanlines fit the retro terminal treatment.
    ctx.save();
    ctx.globalAlpha = 0.08;
    ctx.fillStyle = '#c8bfa7';
    for (let y = 0; y < this.height; y += 3) {
      ctx.fillRect(0, y, this.width, 1);
    }
    ctx.restore();
  }

  drawGrid(ctx) {
    const topLeft = this.screenToWorld(0, 0);
    const bottomRight = this.screenToWorld(this.width, this.height);
    let step = 1;
    if (this.zoom < 13) step = 5;
    if (this.zoom < 6) step = 10;
    if (this.zoom > 90) step = 0.5;
    if (this.zoom > 180) step = 0.25;
    const major = step * 5;

    const startX = Math.floor(topLeft.x / step) * step;
    const endX = Math.ceil(bottomRight.x / step) * step;
    const startZ = Math.floor(topLeft.z / step) * step;
    const endZ = Math.ceil(bottomRight.z / step) * step;

    ctx.save();
    ctx.lineWidth = 1;

    for (let x = startX; x <= endX + 1e-6; x += step) {
      const screen = this.worldToScreen(x, 0).x;
      const isMajor = Math.abs(x / major - Math.round(x / major)) < 1e-5;
      ctx.strokeStyle = isMajor ? 'rgba(196, 214, 190, 0.115)' : 'rgba(196, 214, 190, 0.045)';
      ctx.beginPath();
      ctx.moveTo(Math.round(screen) + 0.5, 0);
      ctx.lineTo(Math.round(screen) + 0.5, this.height);
      ctx.stroke();
    }

    for (let z = startZ; z <= endZ + 1e-6; z += step) {
      const screen = this.worldToScreen(0, z).y;
      const isMajor = Math.abs(z / major - Math.round(z / major)) < 1e-5;
      ctx.strokeStyle = isMajor ? 'rgba(196, 214, 190, 0.115)' : 'rgba(196, 214, 190, 0.045)';
      ctx.beginPath();
      ctx.moveTo(0, Math.round(screen) + 0.5);
      ctx.lineTo(this.width, Math.round(screen) + 0.5);
      ctx.stroke();
    }

    // Axes.
    const origin = this.worldToScreen(0, 0);
    ctx.strokeStyle = 'rgba(120, 155, 120, 0.22)';
    ctx.beginPath();
    ctx.moveTo(origin.x, 0);
    ctx.lineTo(origin.x, this.height);
    ctx.moveTo(0, origin.y);
    ctx.lineTo(this.width, origin.y);
    ctx.stroke();

    ctx.restore();
  }

  polygonPath(ctx, polygon) {
    ctx.beginPath();
    const first = this.worldToScreen(polygon[0].x, polygon[0].z);
    ctx.moveTo(first.x, first.y);
    for (let i = 1; i < polygon.length; i++) {
      const point = this.worldToScreen(polygon[i].x, polygon[i].z);
      ctx.lineTo(point.x, point.y);
    }
    ctx.closePath();
  }

  drawSectorFill(ctx, sector, sectorIndex, selectedIds) {
    const selected = selectedIds.has(sector.id);
    const hovered = this.hover?.kind === 'sector' && this.hover.sectorIndex === sectorIndex;
    this.polygonPath(ctx, sector.polygon);
    if (selected) {
      ctx.fillStyle = 'rgba(105, 117, 63, 0.25)';
    } else if (hovered) {
      ctx.fillStyle = 'rgba(72, 94, 68, 0.22)';
    } else {
      ctx.fillStyle = 'rgba(45, 62, 47, 0.2)';
    }
    ctx.fill();
  }

  drawSectorWalls(ctx, sector, sectorIndex, selectedIds) {
    const selected = selectedIds.has(sector.id);
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    for (let edgeIndex = 0; edgeIndex < sector.polygon.length; edgeIndex++) {
      const a = sector.polygon[edgeIndex];
      const b = sector.polygon[(edgeIndex + 1) % sector.polygon.length];
      const pa = this.worldToScreen(a.x, a.z);
      const pb = this.worldToScreen(b.x, b.z);
      const shared = this.level.isEdgeShared(sectorIndex, edgeIndex);

      if (shared) {
        ctx.save();
        ctx.strokeStyle = 'rgba(213, 87, 67, 0.35)';
        ctx.lineWidth = 8;
        ctx.shadowColor = 'rgba(213, 87, 67, 0.55)';
        ctx.shadowBlur = 9;
        ctx.beginPath();
        ctx.moveTo(pa.x, pa.y);
        ctx.lineTo(pb.x, pb.y);
        ctx.stroke();
        ctx.restore();

        ctx.strokeStyle = '#e06b55';
        ctx.lineWidth = 3;
      } else {
        ctx.strokeStyle = selected ? '#f3ead5' : 'rgba(232, 225, 207, 0.92)';
        ctx.lineWidth = selected ? 2.4 : 1.7;
      }

      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.stroke();

      if (this.hover?.kind === 'edge'
        && this.hover.sectorIndex === sectorIndex
        && this.hover.edgeIndex === edgeIndex) {
        ctx.save();
        ctx.strokeStyle = 'rgba(255, 210, 125, 0.92)';
        ctx.lineWidth = 4;
        ctx.shadowColor = 'rgba(255, 210, 125, 0.65)';
        ctx.shadowBlur = 8;
        ctx.beginPath();
        ctx.moveTo(pa.x, pa.y);
        ctx.lineTo(pb.x, pb.y);
        ctx.stroke();
        ctx.restore();
      }

      if (shared) {
        // A tiny dash in the middle makes portal edges readable at low zoom.
        const mx = (pa.x + pb.x) * 0.5;
        const my = (pa.y + pb.y) * 0.5;
        ctx.fillStyle = '#ffb39e';
        ctx.beginPath();
        ctx.arc(mx, my, 2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  drawNodes(ctx, selectedIds) {
    for (let sectorIndex = 0; sectorIndex < this.level.sectors.length; sectorIndex++) {
      const sector = this.level.sectors[sectorIndex];
      for (let vertexIndex = 0; vertexIndex < sector.polygon.length; vertexIndex++) {
        const point = sector.polygon[vertexIndex];
        const screen = this.worldToScreen(point.x, point.z);
        const isSelectedNode = this.isVertexSelected(sector.id, vertexIndex);
        const isHovered = this.hover?.kind === 'node'
          && this.hover.sectorIndex === sectorIndex
          && this.hover.vertexIndex === vertexIndex;
        const sectorAffected = selectedIds.has(sector.id);

        const size = isSelectedNode ? 7 : 5;
        ctx.fillStyle = isSelectedNode
          ? '#ffd27d'
          : isHovered
            ? '#f5e3b1'
            : sectorAffected
              ? '#2b2a20'
              : '#101512';
        ctx.strokeStyle = isSelectedNode ? '#ffcf72' : '#d8d0bd';
        ctx.lineWidth = isSelectedNode ? 2 : 1.2;
        ctx.fillRect(screen.x - size / 2, screen.y - size / 2, size, size);
        ctx.strokeRect(screen.x - size / 2, screen.y - size / 2, size, size);
      }
    }
  }

  drawSectorLabels(ctx) {
    ctx.save();
    ctx.font = '9px "Cascadia Mono", Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const sector of this.level.sectors) {
      const center = this.level.getSectorCenter(sector);
      const screen = this.worldToScreen(center.x, center.z);
      if (screen.x < 20 || screen.x > this.width - 20 || screen.y < 20 || screen.y > this.height - 20) continue;
      ctx.fillStyle = 'rgba(233, 225, 207, 0.5)';
      ctx.fillText(sector.name.toUpperCase(), screen.x, screen.y);
      ctx.fillStyle = 'rgba(142, 147, 136, 0.55)';
      ctx.fillText(`${sector.floorHeight.toFixed(2)} / ${sector.ceilingHeight.toFixed(2)} м`, screen.x, screen.y + 12);
    }
    ctx.restore();
  }

  drawPlayerMarker(ctx) {
    const position = this.camera.position;
    if (!Number.isFinite(position[0])) return;
    const screen = this.worldToScreen(position[0], position[2]);
    if (screen.x < -40 || screen.x > this.width + 40 || screen.y < -40 || screen.y > this.height + 40) return;

    const yaw = this.camera.yaw;
    const dirX = Math.sin(yaw);
    const dirZ = -Math.cos(yaw);
    const length = 20;

    ctx.save();
    ctx.strokeStyle = '#9cd88d';
    ctx.fillStyle = 'rgba(156, 216, 141, 0.14)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(screen.x, screen.y, 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(screen.x + dirX * length, screen.y + dirZ * length);
    ctx.lineTo(screen.x - dirX * 5 - dirZ * 6, screen.y - dirZ * 5 + dirX * 6);
    ctx.lineTo(screen.x - dirX * 5 + dirZ * 6, screen.y - dirZ * 5 - dirX * 6);
    ctx.closePath();
    ctx.fillStyle = 'rgba(156, 216, 141, 0.8)';
    ctx.fill();

    ctx.fillStyle = 'rgba(190, 236, 174, 0.8)';
    ctx.font = '8px "Cascadia Mono", Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.fillText('ИГРОК', screen.x, screen.y + 23);
    ctx.restore();
  }

  drawDraftPolygon(ctx) {
    const points = this.draftPolygon;
    const mouseWorld = { x: this.mouse.worldX, z: this.mouse.worldZ };

    ctx.save();
    ctx.beginPath();
    const first = this.worldToScreen(points[0].x, points[0].z);
    ctx.moveTo(first.x, first.y);
    for (let i = 1; i < points.length; i++) {
      const point = this.worldToScreen(points[i].x, points[i].z);
      ctx.lineTo(point.x, point.y);
    }
    if (points.length >= 3) {
      ctx.closePath();
      ctx.fillStyle = 'rgba(232, 180, 91, 0.09)';
      ctx.fill();
    }
    ctx.strokeStyle = '#ffd27d';
    ctx.lineWidth = 1.6;
    ctx.setLineDash([6, 4]);
    ctx.stroke();
    ctx.setLineDash([]);

    if (points.length > 0) {
      const last = this.worldToScreen(points[points.length - 1].x, points[points.length - 1].z);
      const mouse = this.worldToScreen(mouseWorld.x, mouseWorld.z);
      ctx.strokeStyle = 'rgba(255, 210, 125, 0.55)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(last.x, last.y);
      ctx.lineTo(mouse.x, mouse.y);
      if (points.length >= 2) {
        const start = this.worldToScreen(points[0].x, points[0].z);
        ctx.lineTo(start.x, start.y);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }

    for (let i = 0; i < points.length; i++) {
      const screen = this.worldToScreen(points[i].x, points[i].z);
      const isFirst = i === 0;
      const nearFirst = isFirst
        && points.length >= 3
        && Math.hypot(screen.x - this.mouse.x, screen.y - this.mouse.y) <= NODE_HIT_RADIUS + 2;
      ctx.fillStyle = nearFirst ? '#ffd27d' : isFirst ? '#f3ead5' : '#101512';
      ctx.strokeStyle = isFirst ? '#ffcf72' : '#d8d0bd';
      ctx.lineWidth = isFirst ? 2 : 1.2;
      const size = isFirst ? 7 : 5;
      ctx.fillRect(screen.x - size / 2, screen.y - size / 2, size, size);
      ctx.strokeRect(screen.x - size / 2, screen.y - size / 2, size, size);
    }

    const hintPosition = this.worldToScreen(mouseWorld.x, mouseWorld.z);
    ctx.fillStyle = 'rgba(255, 210, 125, 0.92)';
    ctx.font = '10px "Cascadia Mono", Consolas, monospace';
    ctx.fillText(`ВЕРШИН: ${points.length} · ENTER — ЗАВЕРШИТЬ`, hintPosition.x + 14, hintPosition.y - 12);
    ctx.restore();
  }
}
