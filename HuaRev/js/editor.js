import { clamp, distanceToSegmentSquared, pointInPolygon, polygonSignedArea } from './math.js';
import {
  ENEMY_TYPE_IDS,
  ENEMY_TYPES,
  cloneMaterial,
  defaultProfileSection,
  edgeKey,
  isConvexPolygon,
} from './level.js';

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
  constructor({
    canvas, level, camera, texturePack, panoramaPack, texturePicker, sounds, sectionEditor,
    onChanged, onReset, onStatus, onBeforeExport, onMovePlayer,
  }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.level = level;
    this.camera = camera;
    this.texturePack = texturePack;
    this.panoramaPack = panoramaPack;
    this.texturePicker = texturePicker;
    this.sounds = Array.isArray(sounds) ? sounds : [];
    this.sectionEditor = sectionEditor || null;
    this.onChanged = onChanged || (() => {});
    this.onReset = onReset || (() => {});
    this.onStatus = onStatus || (() => {});
    this.onBeforeExport = onBeforeExport || (() => {});
    this.onMovePlayer = onMovePlayer || (() => false);

    this.active = false;
    this.tool = 'select';
    this.selection = null;
    this.selectedVertices = new Map();
    this.selectedSolidPoints = new Map();
    this.selectedSectors = new Set();
    this.selectedPolyhedra = new Set();
    this.selectedEmitterId = null;
    this.selectedEnemyId = null;
    this.hover = null;
    this.pan = { x: 0, z: 0 };
    this.zoom = 36;
    this.width = 1;
    this.height = 1;
    this.dpr = 1;
    this.hasFitted = false;
    this.drag = null;
    this.bodyDrag = null;
    this.emitterDrag = null;
    this.enemyDrag = null;
    this.panDrag = null;
    this.marquee = null;
    this.draftPolygon = [];
    this.draftSolid = [];
    this.draftProfile = [];
    this.clipboard = null;
    this.solidDrawType = null;
    this.solidOwnerSectorId = null;
    this.mouse = { x: 0, y: 0, worldX: 0, worldZ: 0 };
    this.altHeld = false;
    this._dirty = false;

    this.dom = {
      empty: document.getElementById('inspector-empty'),
      fields: document.getElementById('inspector-fields'),
      name: document.getElementById('sector-name-input'),
      group: document.getElementById('sector-group-input'),
      floor: document.getElementById('floor-height-input'),
      ceiling: document.getElementById('ceiling-height-input'),
      floorTexture: document.getElementById('floor-texture-input'),
      ceilingTexture: document.getElementById('ceiling-texture-input'),
      wallTexture: document.getElementById('wall-texture-input'),
      wallUpperTexture: document.getElementById('wall-upper-texture-input'),
      wallLowerTexture: document.getElementById('wall-lower-texture-input'),
      panorama: document.getElementById('sector-panorama-input'),
      solidInspector: document.getElementById('solid-inspector'),
      solidSummary: document.getElementById('solid-summary'),
      solidName: document.getElementById('solid-name-input'),
      solidType: document.getElementById('solid-type-input'),
      solidBottom: document.getElementById('solid-bottom-height'),
      solidTop: document.getElementById('solid-top-height'),
      solidHeight: document.getElementById('solid-height-input'),
      solidAttachFloor: document.getElementById('solid-attach-floor'),
      solidAttachCeiling: document.getElementById('solid-attach-ceiling'),
      solidApexX: document.getElementById('solid-apex-x'),
      solidApexZ: document.getElementById('solid-apex-z'),
      genericHeights: document.getElementById('solid-generic-heights'),
      profileEnds: document.getElementById('profile-ends'),
      profileABottom: document.getElementById('profile-a-bottom'),
      profileATop: document.getElementById('profile-a-top'),
      profileAHeight: document.getElementById('profile-a-height'),
      profileAFloor: document.getElementById('profile-a-floor'),
      profileACeiling: document.getElementById('profile-a-ceiling'),
      profileBBottom: document.getElementById('profile-b-bottom'),
      profileBTop: document.getElementById('profile-b-top'),
      profileBHeight: document.getElementById('profile-b-height'),
      profileBFloor: document.getElementById('profile-b-floor'),
      profileBCeiling: document.getElementById('profile-b-ceiling'),
      solidTexture: document.getElementById('solid-texture-input'),
      solidDelete: document.getElementById('btn-delete-solid'),
      addPrism: document.getElementById('btn-add-prism'),
      addPyramidUp: document.getElementById('btn-add-pyramid-up'),
      addPyramidDown: document.getElementById('btn-add-pyramid-down'),
      addProfile: document.getElementById('btn-add-profile'),
      emitterTool: document.getElementById('tool-emitter'),
      emitterInspector: document.getElementById('emitter-inspector'),
      emitterSummary: document.getElementById('emitter-summary'),
      emitterName: document.getElementById('emitter-name-input'),
      emitterSound: document.getElementById('emitter-sound-input'),
      emitterHeight: document.getElementById('emitter-height-input'),
      emitterDistance: document.getElementById('emitter-distance-input'),
      emitterRadius: document.getElementById('emitter-radius-input'),
      emitterVolume: document.getElementById('emitter-volume-input'),
      emitterDelete: document.getElementById('btn-delete-emitter'),
      enemyTool: document.getElementById('tool-enemy'),
      enemyInspector: document.getElementById('enemy-inspector'),
      enemySummary: document.getElementById('enemy-summary'),
      enemyName: document.getElementById('enemy-name-input'),
      enemyType: document.getElementById('enemy-type-input'),
      enemyHealth: document.getElementById('enemy-health-input'),
      enemySpeed: document.getElementById('enemy-speed-input'),
      enemyDamage: document.getElementById('enemy-damage-input'),
      enemyRange: document.getElementById('enemy-range-input'),
      enemyCooldown: document.getElementById('enemy-cooldown-input'),
      enemyRadius: document.getElementById('enemy-radius-input'),
      enemyHeight: document.getElementById('enemy-height-input'),
      enemyDelete: document.getElementById('btn-delete-enemy'),
      summary: document.getElementById('inspector-summary'),
      coords: document.getElementById('editor-coords'),
      status: document.getElementById('editor-status'),
      selectTool: document.getElementById('tool-select'),
      polygonTool: document.getElementById('tool-polygon'),
      profileTool: document.getElementById('tool-profile'),
      sectionEdit: document.getElementById('btn-edit-profile-section'),
      sectionSummary: document.getElementById('profile-section-summary'),
      deleteButton: document.getElementById('btn-delete-sector'),
      fitButton: document.getElementById('btn-fit-view'),
      exportButton: document.getElementById('btn-export-level'),
      resetButton: document.getElementById('btn-reset-level'),
    };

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
    for (const key of this.selectedPolyhedra) ids.add(key.split('/')[0]);
    for (const point of this.selectedSolidPoints.values()) ids.add(point.sectorId);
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

  toggleSelectedGroup() {
    const sectors = this.getAffectedSectors();
    if (sectors.length === 0) {
      this.setStatus('СНАЧАЛА ВЫДЕЛИТЕ КОМНАТЫ');
      return;
    }
    const groups = new Set(sectors.map((sector) => sector.group).filter(Boolean));
    if (groups.size > 1) {
      this.setStatus('НЕЛЬЗЯ: В ВЫДЕЛЕНИИ РАЗНЫЕ ГРУППЫ');
      return;
    }

    let message;
    if (groups.size === 0) {
      const group = this.level.nextGroupId();
      for (const sector of sectors) sector.group = group;
      message = 'КОМНАТЫ ОБЪЕДИНЕНЫ В НОВУЮ ГРУППУ';
    } else {
      const group = [...groups][0];
      const ungrouped = sectors.filter((sector) => !sector.group);
      if (ungrouped.length === 0) {
        for (const sector of sectors) sector.group = null;
        message = 'ГРУППА СБРОШЕНА';
      } else {
        for (const sector of ungrouped) sector.group = group;
        message = `КОМНАТЫ ПРИСОЕДИНЕНЫ К ${group}`;
      }
    }
    this.level.rebuildTopology();
    this.refreshInspector();
    this.markModified(message);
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
    } else if (this.selectedSolidPoints.size > 0) {
      const first = this.getAffectedSolidPoints()[0];
      this.selection = {
        sectorId: first?.sectorId || null,
        polyhedronId: first?.solidId || null,
        vertexIndex: null,
        multi: this.selectedSolidPoints.size > 1,
      };
    } else if (this.selectedPolyhedra.size > 0) {
      const first = this.getAffectedPolyhedra()[0];
      this.selection = {
        sectorId: first?.sector.id || null,
        polyhedronId: first?.solid.id || null,
        vertexIndex: null,
        multi: this.selectedPolyhedra.size > 1,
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
    this.selectedSolidPoints.clear();
    this.selectedSectors.clear();
    this.selectedPolyhedra.clear();
    this.selectedEmitterId = null;
    this.selectedEnemyId = null;
    this.selection = null;
  }

  getSelectedEmitter() {
    if (!this.selectedEmitterId) return null;
    return this.level.getEmitterById(this.selectedEmitterId);
  }

  selectEmitter(emitterId) {
    const emitter = this.level.getEmitterById(emitterId);
    if (!emitter) return;
    this.selectedVertices.clear();
    this.selectedSolidPoints.clear();
    this.selectedSectors.clear();
    this.selectedPolyhedra.clear();
    this.selectedEmitterId = emitter.id;
    this.selectedEnemyId = null;
    this.selection = null;
    this.syncSelectionSnapshot();
    this.refreshInspector();
    this.setStatus(`ИЗЛУЧАТЕЛЬ ВЫБРАН · ${emitter.name.toUpperCase()}`);
  }

  createEmitterAt(x, z) {
    const sectorIndex = this.level.findSectorIndexAt(x, z);
    if (sectorIndex < 0) {
      this.setStatus('ИЗЛУЧАТЕЛЬ СТАВИТСЯ ВНУТРИ КОМНАТЫ');
      return null;
    }
    const sector = this.level.sectors[sectorIndex];
    const emitter = this.level.createEmitter({
      x: snap(x),
      z: snap(z),
      y: clamp(sector.floorHeight + 1.6, sector.floorHeight + 0.25, sector.ceilingHeight - 0.25),
    });
    this.selectEmitter(emitter.id);
    this.markEmitterModified('ИЗЛУЧАТЕЛЬ СОЗДАН', 'emitter-create');
    this.setStatus(`ИЗЛУЧАТЕЛЬ ДОБАВЛЕН · ${emitter.name.toUpperCase()}`);
    return emitter;
  }

  applyEmitterFields() {
    const emitter = this.getSelectedEmitter();
    if (!emitter) return;
    const name = this.dom.emitterName?.value.trim();
    if (name) emitter.name = name.slice(0, 64);
    if (this.dom.emitterSound?.value) emitter.sound = this.dom.emitterSound.value;
    const height = Number(this.dom.emitterHeight?.value);
    if (Number.isFinite(height)) emitter.y = clamp(height, -200, 400);
    const distance = Number(this.dom.emitterDistance?.value);
    if (Number.isFinite(distance)) emitter.distance = clamp(distance, 0.1, 500);
    const radius = Number(this.dom.emitterRadius?.value);
    if (Number.isFinite(radius)) emitter.radius = clamp(radius, 0, emitter.distance);
    const volume = Number(this.dom.emitterVolume?.value);
    if (Number.isFinite(volume)) emitter.volume = clamp(volume, 0, 100);
    this.refreshEmitterInspector();
    this.markEmitterModified('ИЗЛУЧАТЕЛЬ ИЗМЕНЁН', 'emitter-fields');
  }

  refreshEmitterInspector() {
    const emitter = this.getSelectedEmitter();
    const panel = this.dom.emitterInspector;
    if (!panel) return;
    if (!emitter) {
      panel.style.display = 'none';
      return;
    }
    panel.style.display = 'flex';
    if (this.dom.emitterSummary) {
      const soundLabel = this.sounds.find((sound) => sound.id === emitter.sound)?.label
        || emitter.sound.toUpperCase();
      this.dom.emitterSummary.textContent = `X ${emitter.x.toFixed(2)} · Y ${emitter.y.toFixed(2)} · Z ${emitter.z.toFixed(2)} · ${soundLabel.toUpperCase()}`;
    }
    if (document.activeElement !== this.dom.emitterName) {
      this.dom.emitterName.value = emitter.name;
    }
    if (this.dom.emitterSound) this.dom.emitterSound.value = emitter.sound;
    if (document.activeElement !== this.dom.emitterHeight) {
      this.dom.emitterHeight.value = String(Math.round(emitter.y * 100) / 100);
    }
    if (document.activeElement !== this.dom.emitterDistance) {
      this.dom.emitterDistance.value = String(Math.round(emitter.distance * 100) / 100);
    }
    if (document.activeElement !== this.dom.emitterRadius) {
      this.dom.emitterRadius.value = String(Math.round(emitter.radius * 100) / 100);
    }
    if (document.activeElement !== this.dom.emitterVolume) {
      this.dom.emitterVolume.value = String(Math.round(emitter.volume));
    }
  }

  deleteSelectedEmitter() {
    const emitter = this.getSelectedEmitter();
    if (!emitter) return;
    this.level.removeEmitterById(emitter.id);
    this.selectedEmitterId = null;
    this.selectedEnemyId = null;
    this.refreshInspector();
    this.markEmitterModified('ИЗЛУЧАТЕЛЬ УДАЛЁН', 'emitter-delete');
    this.setStatus('ИЗЛУЧАТЕЛЬ УДАЛЁН');
  }

  getSelectedEnemy() {
    if (!this.selectedEnemyId) return null;
    return this.level.getEnemyById(this.selectedEnemyId);
  }

  selectEnemy(enemyId) {
    const enemy = this.level.getEnemyById(enemyId);
    if (!enemy) return;
    this.selectedVertices.clear();
    this.selectedSolidPoints.clear();
    this.selectedSectors.clear();
    this.selectedPolyhedra.clear();
    this.selectedEmitterId = null;
    this.selectedEnemyId = enemy.id;
    this.selection = null;
    this.syncSelectionSnapshot();
    this.refreshInspector();
    this.setStatus(`ВРАГ ВЫБРАН · ${enemy.name.toUpperCase()}`);
  }

  createEnemyAt(x, z) {
    const sectorIndex = this.level.findSectorIndexAt(x, z);
    if (sectorIndex < 0) {
      this.setStatus('ВРАГ СТАВИТСЯ ВНУТРИ КОМНАТЫ');
      return null;
    }
    const sector = this.level.sectors[sectorIndex];
    const type = ENEMY_TYPES[this.dom.enemyType?.value] ? this.dom.enemyType.value : 'sentry';
    const enemy = this.level.createEnemy({
      x: snap(x),
      z: snap(z),
      y: sector.floorHeight,
      type,
    });
    this.selectEnemy(enemy.id);
    this.markEnemyModified('ВРАГ СОЗДАН', 'enemy-create');
    this.setStatus(`ВРАГ ДОБАВЛЕН · ${enemy.name.toUpperCase()}`);
    return enemy;
  }

  applyEnemyFields() {
    const enemy = this.getSelectedEnemy();
    if (!enemy) return;
    const name = this.dom.enemyName?.value.trim();
    if (name) enemy.name = name.slice(0, 64);
    if (ENEMY_TYPES[this.dom.enemyType?.value]) enemy.type = this.dom.enemyType.value;
    const applyNumber = (input, key, min, max) => {
      const value = Number(input?.value);
      if (Number.isFinite(value)) enemy[key] = clamp(value, min, max);
    };
    applyNumber(this.dom.enemyHealth, 'health', 1, 100000);
    applyNumber(this.dom.enemySpeed, 'speed', 0.1, 20);
    applyNumber(this.dom.enemyDamage, 'damage', 0, 1000);
    applyNumber(this.dom.enemyRange, 'attackRange', 0.2, 20);
    applyNumber(this.dom.enemyCooldown, 'attackCooldown', 0.05, 30);
    applyNumber(this.dom.enemyRadius, 'radius', 0.1, 3);
    applyNumber(this.dom.enemyHeight, 'height', 0.4, 8);
    this.refreshEnemyInspector();
    this.markEnemyModified('ВРАГ ИЗМЕНЁН', 'enemy-fields');
  }

  refreshEnemyInspector() {
    const enemy = this.getSelectedEnemy();
    const panel = this.dom.enemyInspector;
    if (!panel) return;
    if (!enemy) {
      panel.style.display = 'none';
      return;
    }
    panel.style.display = 'flex';
    if (this.dom.enemySummary) {
      const typeLabel = ENEMY_TYPES[enemy.type]?.label || enemy.type;
      this.dom.enemySummary.textContent = `X ${enemy.x.toFixed(2)} · Z ${enemy.z.toFixed(2)} · ${typeLabel.toUpperCase()} · HP ${Math.round(enemy.health)}`;
    }
    if (this.dom.enemyName && document.activeElement !== this.dom.enemyName) {
      this.dom.enemyName.value = enemy.name;
    }
    if (this.dom.enemyType && document.activeElement !== this.dom.enemyType) {
      this.dom.enemyType.value = enemy.type;
    }
    const fields = [
      [this.dom.enemyHealth, enemy.health],
      [this.dom.enemySpeed, enemy.speed],
      [this.dom.enemyDamage, enemy.damage],
      [this.dom.enemyRange, enemy.attackRange],
      [this.dom.enemyCooldown, enemy.attackCooldown],
      [this.dom.enemyRadius, enemy.radius],
      [this.dom.enemyHeight, enemy.height],
    ];
    for (const [input, value] of fields) {
      if (input && document.activeElement !== input) {
        input.value = String(Math.round(value * 100) / 100);
      }
    }
  }

  deleteSelectedEnemy() {
    const enemy = this.getSelectedEnemy();
    if (!enemy) return;
    this.level.removeEnemyById(enemy.id);
    this.selectedEnemyId = null;
    this.refreshInspector();
    this.markEnemyModified('ВРАГ УДАЛЁН', 'enemy-delete');
    this.setStatus('ВРАГ УДАЛЁН');
  }

  selectSector(sectorId, additive = false) {
    if (!additive) {
      this.selectedVertices.clear();
      this.selectedSolidPoints.clear();
      this.selectedSectors.clear();
      this.selectedPolyhedra.clear();
      this.selectedEmitterId = null;
    this.selectedEnemyId = null;
    }
    this.selectedPolyhedra.clear();
    this.selectedSolidPoints.clear();
    if (!sectorId) {
      this.syncSelectionSnapshot();
      this.refreshInspector();
      return;
    }
    this.selectedSectors.add(sectorId);
    this.syncSelectionSnapshot();
    this.refreshInspector();
  }

  polyhedronKey(sectorId, polyhedronId) {
    return `${sectorId}/${polyhedronId}`;
  }

  solidPointKey(point) {
    return `solid:${point.sectorId}:${point.solidId}:${point.kind}:${point.index}`;
  }

  getAffectedSolidPoints() {
    return [...this.selectedSolidPoints.values()];
  }

  selectSolidPoint(point, additive = false) {
    if (!additive) {
      this.selectedVertices.clear();
      this.selectedSolidPoints.clear();
      this.selectedSectors.clear();
      this.selectedPolyhedra.clear();
      this.selectedEmitterId = null;
    this.selectedEnemyId = null;
    }
    this.selectedSolidPoints.set(this.solidPointKey(point), point);
    this.syncSelectionSnapshot();
    this.refreshInspector();
  }

  selectPoints(sectorEntries, solidEntries, additive = false) {
    if (!additive) {
      this.selectedVertices.clear();
      this.selectedSolidPoints.clear();
      this.selectedSectors.clear();
      this.selectedPolyhedra.clear();
      this.selectedEmitterId = null;
    this.selectedEnemyId = null;
    }
    if (sectorEntries.length > 0 || solidEntries.length > 0) this.selectedSectors.clear();
    for (const entry of sectorEntries) {
      this.selectedVertices.set(this.vertexKey(entry.sectorId, entry.vertexIndex), entry);
    }
    for (const point of solidEntries) {
      this.selectedSolidPoints.set(this.solidPointKey(point), point);
    }
    this.syncSelectionSnapshot();
    this.refreshInspector();
  }

  getAffectedPolyhedra() {
    const result = [];
    for (const key of this.selectedPolyhedra) {
      const [sectorId, polyhedronId] = key.split('/');
      const sector = this.level.getSectorById(sectorId);
      const solid = sector?.polyhedra?.find((item) => item.id === polyhedronId);
      if (solid) result.push({ sector, solid });
    }
    return result;
  }

  selectPolyhedron(sectorId, polyhedronId, additive = false) {
    const sector = this.level.getSectorById(sectorId);
    if (!sector?.polyhedra?.some((solid) => solid.id === polyhedronId)) return;
    if (!additive) {
      this.selectedVertices.clear();
      this.selectedSectors.clear();
      this.selectedPolyhedra.clear();
      this.selectedEmitterId = null;
    this.selectedEnemyId = null;
    }
    this.selectedPolyhedra.add(this.polyhedronKey(sectorId, polyhedronId));
    this.selectedSolidPoints.clear();
    this.syncSelectionSnapshot();
    this.refreshInspector();
  }

  toggleVertexSelection(sectorId, vertexIndex) {
    const key = this.vertexKey(sectorId, vertexIndex);
    this.selectedSectors.clear();
    this.selectedPolyhedra.clear();
    this.selectedSolidPoints.clear();
    this.selectedEmitterId = null;
    this.selectedEnemyId = null;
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
      this.selectedSolidPoints.clear();
      this.selectedSectors.clear();
      this.selectedPolyhedra.clear();
      this.selectedEmitterId = null;
    this.selectedEnemyId = null;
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

  textureLabel(textureId) {
    if (!textureId) return 'Без текстуры';
    return this.texturePack.get(textureId)?.label || textureId;
  }

  panoramaLabel(panoramaId) {
    return this.panoramaPack?.get(panoramaId)?.label || (panoramaId ? panoramaId : 'НЕТ');
  }

  bindUi() {
    this.dom.selectTool.addEventListener('click', () => this.setTool('select'));
    this.dom.polygonTool.addEventListener('click', () => this.setTool('polygon'));
    this.dom.profileTool?.addEventListener('click', () => this.setTool('profile'));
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
    const textureSlots = [
      ['floor', this.dom.floorTexture, 'ТЕКСТУРА ПОЛА'],
      ['ceiling', this.dom.ceilingTexture, 'ТЕКСТУРА ПОТОЛКА'],
      ['wall', this.dom.wallTexture, 'ТЕКСТУРА СТЕН'],
      ['wallUpper', this.dom.wallUpperTexture, 'ТЕКСТУРА НАД ДВЕРЬЮ'],
      ['wallLower', this.dom.wallLowerTexture, 'ТЕКСТУРА ПОД ДВЕРЬЮ'],
    ];
    for (const [surface, button, title] of textureSlots) {
      button.addEventListener('click', () => {
        if (!this.texturePicker) return;
        const sectors = this.getAffectedSectors();
        if (sectors.length === 0) return;
        const values = this.getSurfaceTextures(surface, sectors);
        const common = values.length > 0 && values.every((value) => value === values[0]) ? values[0] : null;
        const panoramaValues = sectors.map((sector) => sector.panorama || null);
        const panoramaCommon = panoramaValues.every((value) => value === panoramaValues[0])
          ? panoramaValues[0]
          : null;
        this.texturePicker.open({
          title,
          target: sectors.length === 1 ? sectors[0].name : `СЕКТОРОВ: ${sectors.length}`,
          current: common,
          panoramaCurrent: panoramaCommon,
          initialTab: 'normal',
          allowPanorama: true,
          allowEmptyTexture: true,
          onSelect: (type, id) => {
            if (type === 'texture') this.applyTexture(surface, id);
            else if (type === 'empty') this.applyTexture(surface, null);
            else if (type === 'panorama') this.applySurfacePanorama(surface, id);
          },
        });
      });
    }
    this.dom.panorama.addEventListener('click', () => {
      if (!this.texturePicker) return;
      const sectors = this.getAffectedSectors();
      if (sectors.length === 0) return;
      const values = sectors.map((sector) => sector.panorama || null);
      const common = values.every((value) => value === values[0]) ? values[0] : null;
      this.texturePicker.open({
        title: 'ОКРУЖЕНИЕ СЕКТОРА',
        target: sectors.length === 1 ? sectors[0].name : `СЕКТОРОВ: ${sectors.length}`,
        current: common,
        panoramaCurrent: common,
        initialTab: 'panorama',
        allowPanorama: true,
        panoramaOnly: true,
        allowClear: true,
        onSelect: (type, id) => {
          if (type === 'panorama') this.applyPanorama(id);
        },
      });
    });
    this.dom.name.addEventListener('input', () => {
      const sector = this.getSingleSector();
      if (!sector || !this.dom.name.value.trim()) return;
      sector.name = this.dom.name.value.slice(0, 64) || sector.id;
      this.onChanged({ topology: false, structure: false, reason: 'name' });
    });

    this.dom.addPrism?.addEventListener('click', () => this.beginSolidDraw('prism'));
    this.dom.addPyramidUp?.addEventListener('click', () => this.beginSolidDraw('pyramid_up'));
    this.dom.addPyramidDown?.addEventListener('click', () => this.beginSolidDraw('pyramid_down'));
    this.dom.addProfile?.addEventListener('click', () => this.beginProfileDraw());
    for (const input of [
      this.dom.solidName,
      this.dom.solidType,
      this.dom.solidBottom,
      this.dom.solidTop,
      this.dom.solidAttachFloor,
      this.dom.solidAttachCeiling,
      this.dom.solidApexX,
      this.dom.solidApexZ,
      this.dom.profileABottom,
      this.dom.profileATop,
      this.dom.profileAFloor,
      this.dom.profileACeiling,
      this.dom.profileBBottom,
      this.dom.profileBTop,
      this.dom.profileBFloor,
      this.dom.profileBCeiling,
    ]) {
      input?.addEventListener('change', () => this.applySolidFields());
    }
    this.dom.solidHeight?.addEventListener('change', () => this.applySolidFields('height'));
    this.dom.profileAHeight?.addEventListener('change', () => this.applyProfileEndHeight('a'));
    this.dom.profileBHeight?.addEventListener('change', () => this.applyProfileEndHeight('b'));
    this.dom.solidDelete?.addEventListener('click', () => this.deleteSelectedSolids());
    this.dom.sectionEdit?.addEventListener('click', () => {
      const entry = this.selectedSolids().find(({ solid }) => solid.type === 'profile');
      if (!entry || !this.sectionEditor) return;
      this.sectionEditor.openFor(entry.solid);
    });
    this.dom.solidTexture?.addEventListener('click', () => {
      const solids = this.selectedSolids();
      if (solids.length === 0 || !this.texturePicker) return;
      const first = solids[0].solid;
      this.texturePicker.open({
        title: 'ТЕКСТУРА ТЕЛА',
        target: solids.length === 1 ? first.name : `ТЕЛ: ${solids.length}`,
        current: first.wallMaterials[0]?.texture || null,
        initialTab: 'normal',
        allowPanorama: false,
        onSelect: (type, id) => {
          if (type === 'texture') this.applySolidTexture(id);
        },
      });
    });

    this.dom.emitterTool?.addEventListener('click', () => this.setTool('emitter'));
    this.populateEmitterSounds();
    for (const input of [
      this.dom.emitterName,
      this.dom.emitterHeight,
      this.dom.emitterDistance,
      this.dom.emitterRadius,
      this.dom.emitterVolume,
    ]) {
      input?.addEventListener('change', () => this.applyEmitterFields());
    }
    this.dom.emitterSound?.addEventListener('change', () => this.applyEmitterFields());
    this.dom.emitterDelete?.addEventListener('click', () => this.deleteSelectedEmitter());

    this.dom.enemyTool?.addEventListener('click', () => this.setTool('enemy'));
    this.populateEnemyTypes();
    for (const input of [
      this.dom.enemyName,
      this.dom.enemyHealth,
      this.dom.enemySpeed,
      this.dom.enemyDamage,
      this.dom.enemyRange,
      this.dom.enemyCooldown,
      this.dom.enemyRadius,
      this.dom.enemyHeight,
    ]) {
      input?.addEventListener('change', () => this.applyEnemyFields());
    }
    this.dom.enemyType?.addEventListener('change', () => this.applyEnemyFields());
    this.dom.enemyDelete?.addEventListener('click', () => this.deleteSelectedEnemy());
  }

  populateEmitterSounds() {
    const select = this.dom.emitterSound;
    if (!select) return;
    const list = this.sounds.length > 0
      ? this.sounds
      : [{ id: 'wind', label: 'Завывающий ветер' }];
    select.replaceChildren();
    for (const sound of list) {
      const option = document.createElement('option');
      option.value = sound.id;
      option.textContent = sound.label || sound.id;
      select.append(option);
    }
  }

  populateEnemyTypes() {
    const select = this.dom.enemyType;
    if (!select) return;
    select.replaceChildren();
    for (const id of ENEMY_TYPE_IDS) {
      const option = document.createElement('option');
      option.value = id;
      option.textContent = ENEMY_TYPES[id].label;
      select.append(option);
    }
  }

  getSurfaceTextures(surface, sectors) {
    if (surface === 'floor') return sectors.map((sector) => sector.floorMaterial.texture);
    if (surface === 'ceiling') return sectors.map((sector) => sector.ceilingMaterial.texture);
    if (surface === 'wall') return sectors.flatMap((sector) => sector.wallMaterials.map((material) => material.texture));
    if (surface === 'wallUpper') return sectors.flatMap((sector) => sector.wallUpperMaterials.map((material) => material.texture));
    if (surface === 'wallLower') return sectors.flatMap((sector) => sector.wallLowerMaterials.map((material) => material.texture));
    return [];
  }

  applyMaterialBySurface(sector, surface, apply) {
    if (surface === 'floor') {
      apply(sector.floorMaterial);
    } else if (surface === 'ceiling') {
      apply(sector.ceilingMaterial);
    } else if (surface === 'wall') {
      for (const material of sector.wallMaterials) apply(material);
    } else if (surface === 'wallUpper') {
      for (const material of sector.wallUpperMaterials) apply(material);
    } else if (surface === 'wallLower') {
      for (const material of sector.wallLowerMaterials) apply(material);
    }
  }

  applyTexture(surface, value) {
    const sectors = this.getAffectedSectors();
    if (sectors.length === 0) return;
    const animated = value ? Boolean(this.texturePack.get(value)?.animated) : false;
    for (const sector of sectors) {
      this.applyMaterialBySurface(sector, surface, (material) => {
        material.texture = value || null;
        material.animated = animated;
      });
    }
    this.markModified(value
      ? `ТЕКСТУРА ИЗМЕНЕНА · СЕКТОРОВ: ${sectors.length}`
      : `ТЕКСТУРА СНЯТА · СЕКТОРОВ: ${sectors.length}`);
    this.refreshInspector();
  }

  applySurfacePanorama(surface, value) {
    const sectors = this.getAffectedSectors();
    if (sectors.length === 0) return;
    for (const sector of sectors) {
      sector.panorama = value || null;
      this.applyMaterialBySurface(sector, surface, (material) => {
        material.texture = null;
        material.animated = false;
      });
    }
    this.markModified(`ПАНОРАМА НАЗНАЧЕНА · СЕКТОРОВ: ${sectors.length}`);
    this.refreshInspector();
  }

  applyPanorama(value) {
    const sectors = this.getAffectedSectors();
    if (sectors.length === 0) return;
    for (const sector of sectors) sector.panorama = value || null;
    this.markModified(`ОКРУЖЕНИЕ ИЗМЕНЕНО · СЕКТОРОВ: ${sectors.length}`);
    this.refreshInspector();
  }

  beginSolidDraw(type) {
    const sector = this.getSingleSector() || this.getAffectedSectors()[0];
    if (!sector) {
      this.setStatus('СНАЧАЛА ВЫБЕРИТЕ СЕКТОР');
      return;
    }
    this.tool = 'solid';
    this.solidDrawType = type;
    this.solidOwnerSectorId = sector.id;
    this.draftSolid = [];
    this.draftPolygon = [];
    this.draftProfile = [];
    this.marquee = null;
    this.drag = null;
    this.bodyDrag = null;
    this.dom.selectTool.classList.remove('is-active');
    this.dom.polygonTool.classList.remove('is-active');
    this.dom.emitterTool?.classList.remove('is-active');
    this.dom.addProfile?.classList.remove('is-active');
    this.dom.addPrism?.classList.toggle('is-active', type === 'prism');
    this.dom.addPyramidUp?.classList.toggle('is-active', type === 'pyramid_up');
    this.dom.addPyramidDown?.classList.toggle('is-active', type === 'pyramid_down');
    this.setStatus(`КОНТУР ${type.toUpperCase()} · ТОЧКИ ТОЛЬКО ВНУТРИ «${sector.name.toUpperCase()}»`);
  }

  beginProfileDraw() {
    const sector = this.getSingleSector() || this.getAffectedSectors()[0];
    if (!sector) {
      this.setStatus('СНАЧАЛА ВЫБЕРИТЕ СЕКТОР');
      return;
    }
    this.setTool('profile');
    this.solidOwnerSectorId = sector.id;
    this.dom.addProfile?.classList.add('is-active');
    this.setStatus('ПРОФИЛЬ: ТОЧКА 1 → ТОЧКА 2 (ТОРЕЦ) → ТОЧКИ 3–4 (АНТИТОРЕЦ)');
  }

  solidOwnerSector() {
    return this.level.getSectorById(this.solidOwnerSectorId);
  }

  isPointInsideSector(point, sector, epsilon = 1e-3) {
    if (!sector) return false;
    if (pointInPolygon(point.x, point.z, sector.polygon)) return true;
    const epsilonSq = epsilon * epsilon;
    for (let i = 0; i < sector.polygon.length; i++) {
      const a = sector.polygon[i];
      const b = sector.polygon[(i + 1) % sector.polygon.length];
      if (distanceToSegmentSquared(point.x, point.z, a.x, a.z, b.x, b.z) <= epsilonSq) {
        return true;
      }
    }
    return false;
  }

  isPointInsideSolidOwner(point) {
    return this.isPointInsideSector(point, this.solidOwnerSector());
  }

  isPolygonInsideSector(points, sector) {
    if (!sector) return false;
    for (let i = 0; i < points.length; i++) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      if (!this.isPointInsideSector(a, sector)) return false;
      // Sampling edge midpoints catches concave rooms where both endpoints
      // are inside but the connecting side cuts through a wall.
      for (let sample = 1; sample < 12; sample++) {
        const t = sample / 12;
        if (!this.isPointInsideSector({
          x: a.x + (b.x - a.x) * t,
          z: a.z + (b.z - a.z) * t,
        }, sector)) {
          return false;
        }
      }
    }
    return true;
  }

  isPolygonInsideSolidOwner(points) {
    return this.isPolygonInsideSector(points, this.solidOwnerSector());
  }

  addDraftSolidPoint(point) {
    if (!this.isPointInsideSolidOwner(point)) {
      this.setStatus('ТОЧКА ВНЕ ВЫДЕЛЕННОЙ КОМНАТЫ');
      return false;
    }
    const previous = this.draftSolid[this.draftSolid.length - 1];
    if (previous && Math.hypot(previous.x - point.x, previous.z - point.z) < 1e-4) return false;
    this.draftSolid.push({ x: point.x, z: point.z });
    this.setStatus(`ТОЧЕК ТЕЛА: ${this.draftSolid.length} · ENTER — ЗАВЕРШИТЬ`);
    return true;
  }

  removeLastDraftSolidPoint() {
    if (this.draftSolid.length === 0) return;
    this.draftSolid.pop();
    this.setStatus(this.draftSolid.length
      ? `ТОЧЕК ТЕЛА: ${this.draftSolid.length} · ENTER — ЗАВЕРШИТЬ`
      : 'ТОЧКА НАЧАЛА ТЕЛА');
  }

  cancelSolidDraw() {
    this.draftSolid = [];
    this.solidDrawType = null;
    this.solidOwnerSectorId = null;
    this.setTool('select');
  }

  /** Profile footprint: three clicks define the parallelogram, the fourth derives. */
  addProfilePoint(point) {
    if (this.draftProfile.length === 0) {
      const sector = this.getSingleSector() || this.getAffectedSectors()[0];
      if (!sector) {
        this.setStatus('СНАЧАЛА ВЫБЕРИТЕ СЕКТОР');
        return;
      }
      this.solidOwnerSectorId = sector.id;
    }
    const owner = this.level.getSectorById(this.solidOwnerSectorId);
    if (!owner || !this.isPointInsideSector(point, owner)) {
      this.setStatus('ТОЧКА ПРОФИЛЯ ВНЕ ВЫДЕЛЕННОЙ КОМНАТЫ');
      return;
    }
    const previous = this.draftProfile[this.draftProfile.length - 1];
    if (previous && Math.hypot(previous.x - point.x, previous.z - point.z) < 1e-4) return;
    this.draftProfile.push({ x: point.x, z: point.z });
    if (this.draftProfile.length >= 4) {
      this.finishProfile();
      return;
    }
    const labels = [
      'ТОЧКА 2 — ВТОРОЙ КРАЙ ТОРЦА',
      'ТОЧКА 3 — АНТИТОРЕЦ СО СТОРОНЫ ТОЧКИ 2',
      'ТОЧКА 4 — АНТИТОРЕЦ СО СТОРОНЫ ТОЧКИ 1',
    ];
    this.setStatus(labels[this.draftProfile.length - 1]);
  }

  /** Four clicks: the torец edge, then the two antitorец corners. */
  finishProfile() {
    const [p0, p1, p2, p3] = this.draftProfile;
    if (!p0 || !p1 || !p2 || !p3) return;
    const polygon = [p0, p1, p2, p3];
    if (Math.abs(polygonSignedArea(polygon)) < 0.05) {
      this.setStatus('ПРОФИЛЬ СЛИШКОМ МАЛ: НУЖНЫ ШИРИНА И ДЛИНА');
      return;
    }
    if (!isConvexPolygon(polygon)) {
      this.setStatus('ПРОФИЛЬ ДОЛЖЕН БЫТЬ ВЫПУКЛЫМ ЧЕТЫРЁХУГОЛЬНИКОМ');
      return;
    }
    const owner = this.level.getSectorById(this.solidOwnerSectorId)
      || this.getSingleSector();
    if (!owner) {
      this.setStatus('НЕ НАЙДЕН СЕКТОР ДЛЯ ПРОФИЛЯ');
      return;
    }
    if (!this.isPolygonInsideSector(polygon, owner)) {
      this.setStatus('ПРОФИЛЬ ВЫХОДИТ ЗА ВЫДЕЛЕННУЮ КОМНАТУ');
      return;
    }
    const height = {
      bottomHeight: owner.floorHeight,
      topHeight: Math.min(owner.ceilingHeight, owner.floorHeight + 2.5),
      attachFloor: true,
      attachCeiling: false,
    };
    const solid = this.level.createPolyhedron(owner.id, 'profile', {
      polygon,
      section: defaultProfileSection(),
      ...height,
      endA: { ...height },
      endB: { ...height },
    });
    this.draftProfile = [];
    this.solidOwnerSectorId = null;
    this.selectPolyhedron(owner.id, solid.id, false);
    this.setTool('select');
    this.markModified(`СОЗДАН ПРОФИЛЬ · ${solid.name}`);
    this.setStatus(`ПРОФИЛЬ СОЗДАН · ${solid.name}`);
  }

  finishSolidPolygon() {
    const points = this.draftSolid.map((point) => ({ ...point }));
    if (points.length > 1) {
      const first = points[0];
      const last = points[points.length - 1];
      if (Math.hypot(first.x - last.x, first.z - last.z) < 1e-4) points.pop();
    }
    if (points.length < 3) {
      this.setStatus('ТЕЛУ НУЖНО МИНИМУМ 3 ВЕРШИНЫ');
      return;
    }
    if (Math.abs(polygonSignedArea(points)) < 0.05) {
      this.setStatus('ПЛОЩАДЬ ТЕЛА СЛИШКОМ МАЛА');
      return;
    }
    if (!isConvexPolygon(points)) {
      this.setStatus('КОНТУР ТЕЛА ДОЛЖЕН БЫТЬ ВЫПУКЛЫМ');
      return;
    }
    if (!this.isPolygonInsideSolidOwner(points)) {
      this.setStatus('КОНТУР ВЫХОДИТ ЗА ВЫДЕЛЕННУЮ КОМНАТУ');
      return;
    }
    const owner = this.level.getSectorById(this.solidOwnerSectorId)
      || this.level.findSectorAt(points[0].x, points[0].z)
      || this.getSingleSector();
    if (!owner) {
      this.setStatus('НЕ НАЙДЕН СЕКТОР ДЛЯ ТЕЛА');
      return;
    }
    const center = points.reduce((acc, point) => {
      acc.x += point.x;
      acc.z += point.z;
      return acc;
    }, { x: 0, z: 0 });
    center.x /= points.length;
    center.z /= points.length;
    const floor = owner.floorHeight;
    const ceiling = owner.ceilingHeight;
    const options = { polygon: points, apex: center };
    if (this.solidDrawType === 'prism') {
      Object.assign(options, { attachFloor: true, attachCeiling: false, bottomHeight: floor, topHeight: Math.min(ceiling, floor + 2.5) });
    } else if (this.solidDrawType === 'pyramid_up') {
      Object.assign(options, { attachFloor: true, attachCeiling: false, bottomHeight: floor, topHeight: Math.min(ceiling, floor + 3) });
    } else {
      Object.assign(options, { attachFloor: false, attachCeiling: true, bottomHeight: Math.max(floor, ceiling - 3), topHeight: ceiling });
    }
    const solid = this.level.createPolyhedron(owner.id, this.solidDrawType || 'prism', options);
    this.solidDrawType = null;
    this.solidOwnerSectorId = null;
    this.draftSolid = [];
    this.selectPolyhedron(owner.id, solid.id, false);
    this.setTool('select');
    this.setStatus(`СОЗДАНО ТЕЛО · ${solid.name}`);
    this.markModified(`СОЗДАНО ТЕЛО · ${solid.name}`);
  }

  createSolid(type) {
    const sector = this.getSingleSector() || this.getAffectedSectors()[0];
    if (!sector) {
      this.setStatus('СНАЧАЛА ВЫБЕРИТЕ СЕКТОР');
      return;
    }
    const center = this.level.getSectorCenter(sector);
    const polygon = sector.polygon.map((point) => ({
      x: center.x + (point.x - center.x) * 0.62,
      z: center.z + (point.z - center.z) * 0.62,
    }));
    if (!isConvexPolygon(polygon)) {
      this.setStatus('АВТОМАТИЧЕСКИЙ КОНТУР НЕВЫПУКЛЫЙ — НАРИСУЙТЕ ТЕЛО ВРУЧНУЮ');
      return;
    }
    if (!this.isPolygonInsideSector(polygon, sector)) {
      this.setStatus('КОНТУР ВЫХОДИТ ЗА ВЫДЕЛЕННУЮ КОМНАТУ');
      return;
    }
    const floor = sector.floorHeight;
    const ceiling = sector.ceilingHeight;
    const options = { polygon, apex: { ...center } };
    if (type === 'prism') {
      Object.assign(options, {
        attachFloor: true,
        attachCeiling: false,
        bottomHeight: floor,
        topHeight: Math.min(ceiling, floor + 2.5),
      });
    } else if (type === 'pyramid_up') {
      Object.assign(options, {
        attachFloor: true,
        attachCeiling: false,
        bottomHeight: floor,
        topHeight: Math.min(ceiling, floor + 3),
      });
    } else {
      Object.assign(options, {
        attachFloor: false,
        attachCeiling: true,
        bottomHeight: Math.max(floor, ceiling - 3),
        topHeight: ceiling,
      });
    }
    const solid = this.level.createPolyhedron(sector.id, type, options);
    this.selectPolyhedron(sector.id, solid.id, false);
    this.markModified(`СОЗДАНО ТЕЛО · ${solid.name}`);
    this.setStatus(`СОЗДАНО ТЕЛО · ${solid.name}`);
  }

  selectedSolids() {
    return this.getAffectedPolyhedra();
  }

  reassignSolidByFirstPoint(solid) {
    if (!solid?.polygon?.[0]) return null;
    const current = this.level.sectors.find((sector) => sector.polyhedra?.includes(solid));
    if (!current) return null;
    const x = solid.polygon[0].x;
    const z = solid.polygon[0].z;
    const targetIndex = this.level.findSectorIndexAt(x, z);
    const target = this.level.sectors[targetIndex];
    if (!target || target.id === current.id) return null;
    const moved = this.level.movePolyhedronToSector(current.id, solid.id, target.id);
    if (!moved) return null;

    const oldKey = this.polyhedronKey(current.id, moved.oldId);
    const newKey = this.polyhedronKey(target.id, moved.newId);
    if (this.selectedPolyhedra.delete(oldKey)) this.selectedPolyhedra.add(newKey);
    if (this.selectedSectors.delete(current.id)) this.selectedSectors.add(target.id);

    const nextPoints = new Map();
    for (const [key, point] of this.selectedSolidPoints) {
      if (point.sectorId === current.id && point.solidId === moved.oldId) {
        const updated = {
          ...point,
          sectorId: target.id,
          solidId: moved.newId,
        };
        nextPoints.set(this.solidPointKey(updated), updated);
      } else {
        nextPoints.set(key, point);
      }
    }
    this.selectedSolidPoints = nextPoints;
    this.syncSelectionSnapshot();
    this.refreshInspector();
    return moved;
  }

  applySolidFields(source = 'all') {
    const solids = this.selectedSolids();
    if (solids.length === 0) return;

    if (source === 'height') {
      const heightInput = Number(this.dom.solidHeight.value);
      if (!Number.isFinite(heightInput)) return;
      for (const { sector, solid } of solids) {
        if (solid.type === 'profile') continue;
        if (solid.attachFloor && solid.attachCeiling) continue;
        const current = this.level.getPolyhedronHeights(solid, sector);
        const maxHeight = Math.max(0, sector.ceilingHeight - sector.floorHeight);
        const height = clamp(heightInput, 0, maxHeight);
        if (solid.attachFloor) {
          solid.topHeight = clamp(current.bottom + height, sector.floorHeight, sector.ceilingHeight);
        } else if (solid.attachCeiling) {
          solid.bottomHeight = clamp(current.top - height, sector.floorHeight, sector.ceilingHeight);
        } else {
          solid.topHeight = clamp(current.bottom + height, sector.floorHeight, sector.ceilingHeight);
        }
        if (solid.topHeight < solid.bottomHeight) solid.topHeight = solid.bottomHeight;
      }
      this.markModified('ВЫСОТА ТЕЛА ИЗМЕНЕНА');
      this.refreshSolidInspector();
      return;
    }

    const type = this.dom.solidType.value;
    const name = this.dom.solidName.value.trim();
    const bottomInput = this.dom.solidBottom.value.trim();
    const topInput = this.dom.solidTop.value.trim();
    const bottomValue = bottomInput === '' ? null : Number(bottomInput);
    const topValue = topInput === '' ? null : Number(topInput);
    const apexX = Number(this.dom.solidApexX.value);
    const apexZ = Number(this.dom.solidApexZ.value);
    const attachFloor = this.dom.solidAttachFloor.checked;
    const attachCeiling = this.dom.solidAttachCeiling.checked;

    for (const { sector, solid } of solids) {
      if (['prism', 'pyramid_up', 'pyramid_down', 'profile'].includes(type)) {
        this.switchSolidType(solid, type);
      }
      if (name) solid.name = name.slice(0, 64);
      if (solid.type === 'profile' && solid.endA && solid.endB) {
        this.applyProfileEndFields(solid, sector);
        continue;
      }
      const current = this.level.getPolyhedronHeights(solid, sector);
      if (Number.isFinite(bottomValue)) solid.bottomHeight = clamp(bottomValue, sector.floorHeight, sector.ceilingHeight);
      else solid.bottomHeight = current.bottom;
      if (Number.isFinite(topValue)) solid.topHeight = clamp(topValue, sector.floorHeight, sector.ceilingHeight);
      else solid.topHeight = current.top;
      solid.attachFloor = attachFloor;
      solid.attachCeiling = attachCeiling;
      if (solid.topHeight < solid.bottomHeight) solid.topHeight = solid.bottomHeight;
      if (Number.isFinite(apexX)) solid.apex.x = apexX;
      if (Number.isFinite(apexZ)) solid.apex.z = apexZ;
    }
    this.markModified('МНОГОГРАННИК ИЗМЕНЁН');
    this.refreshSolidInspector();
  }

  refreshSolidInspector() {
    if (!this.dom.solidInspector) return;
    const solids = this.selectedSolids();
    if (solids.length === 0) {
      this.dom.solidInspector.style.display = 'none';
      return;
    }
    this.dom.solidInspector.style.display = '';
    const first = solids[0];
    this.dom.solidSummary.textContent = solids.length === 1
      ? `${first.solid.name.toUpperCase()} · ${first.solid.polygon.length} ВЕРШИН · ${first.solid.type.toUpperCase()}`
      : `ТЕЛ: ${solids.length}`;
    this.dom.solidName.value = solids.every(({ solid }) => solid.name === first.solid.name) ? first.solid.name : '';
    this.dom.solidType.value = solids.every(({ solid }) => solid.type === first.solid.type) ? first.solid.type : 'prism';
    const heights = solids.map(({ sector, solid }) => this.level.getPolyhedronHeights(solid, sector));
    const firstHeights = heights[0];
    const allBottom = solids.every(({ solid }) => solid.attachFloor);
    const allCeiling = solids.every(({ solid }) => solid.attachCeiling);
    this.dom.solidAttachFloor.checked = allBottom;
    this.dom.solidAttachCeiling.checked = allCeiling;
    this.dom.solidBottom.value = String(Number(firstHeights.bottom.toFixed(3)));
    this.dom.solidTop.value = String(Number(firstHeights.top.toFixed(3)));
    this.dom.solidBottom.disabled = allBottom;
    this.dom.solidTop.disabled = allCeiling;
    this.dom.solidHeight.value = String(Number(Math.max(0, firstHeights.top - firstHeights.bottom).toFixed(3)));
    this.dom.solidHeight.disabled = allBottom && allCeiling;
    this.dom.solidApexX.value = String(Number(first.solid.apex.x.toFixed(3)));
    this.dom.solidApexZ.value = String(Number(first.solid.apex.z.toFixed(3)));
    const apexDisabled = solids.every(({ solid }) => (
      solid.type !== 'pyramid_up' && solid.type !== 'pyramid_down'
    ));
    this.dom.solidApexX.disabled = apexDisabled;
    this.dom.solidApexZ.disabled = apexDisabled;
    const profile = solids.length === 1 && first.solid.type === 'profile' ? first.solid : null;
    if (this.dom.sectionEdit) {
      this.dom.sectionEdit.style.display = profile ? '' : 'none';
      this.dom.sectionEdit.disabled = !profile;
    }
    if (this.dom.sectionSummary) {
      this.dom.sectionSummary.textContent = profile
        ? `СЕЧЕНИЕ: ${profile.section.length} ВЕРШИН`
        : '';
    }
    if (this.dom.genericHeights) {
      this.dom.genericHeights.style.display = profile ? 'none' : 'contents';
    }
    if (this.dom.profileEnds) {
      this.dom.profileEnds.style.display = profile ? 'flex' : 'none';
    }
    if (profile) this.refreshProfileEndInputs(profile, first.sector);
    const labels = solids.flatMap(({ solid }) => [
      ...solid.wallMaterials.map((material) => this.textureLabel(material.texture)),
      ...(Array.isArray(solid.endMaterials)
        ? solid.endMaterials.map((material) => this.textureLabel(material.texture))
        : []),
      this.textureLabel(solid.topMaterial.texture),
      this.textureLabel(solid.bottomMaterial.texture),
    ]);
    const common = labels.length > 0 && labels.every((label) => label === labels[0]) ? labels[0] : '—';
    this.dom.solidTexture.textContent = common;
    this.dom.solidTexture.title = common;
  }

  /** Fills the torец/antitorец height fields from the resolved profile ends. */
  refreshProfileEndInputs(solid, sector) {
    if (!solid?.endA || !solid?.endB) return;
    const ends = this.level.getProfileEnds(solid, sector);
    const rows = [
      [solid.endA, ends.a, this.dom.profileABottom, this.dom.profileATop, this.dom.profileAHeight, this.dom.profileAFloor, this.dom.profileACeiling],
      [solid.endB, ends.b, this.dom.profileBBottom, this.dom.profileBTop, this.dom.profileBHeight, this.dom.profileBFloor, this.dom.profileBCeiling],
    ];
    for (const [end, resolved, bottomInput, topInput, heightInput, floorInput, ceilingInput] of rows) {
      if (!bottomInput || !topInput) continue;
      floorInput.checked = end.attachFloor;
      ceilingInput.checked = end.attachCeiling;
      bottomInput.value = String(Number(resolved.bottom.toFixed(3)));
      topInput.value = String(Number(resolved.top.toFixed(3)));
      bottomInput.disabled = end.attachFloor;
      topInput.disabled = end.attachCeiling;
      if (heightInput) {
        heightInput.value = String(Number(Math.max(0, resolved.top - resolved.bottom).toFixed(3)));
        heightInput.disabled = end.attachFloor && end.attachCeiling;
      }
    }
  }

  /** Changes only one end's thickness, keeping its attachment fixed. */
  applyProfileEndHeight(which) {
    const solids = this.selectedSolids();
    if (solids.length !== 1) return;
    const { sector, solid } = solids[0];
    if (solid.type !== 'profile' || !solid.endA || !solid.endB) return;
    const input = which === 'a' ? this.dom.profileAHeight : this.dom.profileBHeight;
    const end = which === 'a' ? solid.endA : solid.endB;
    if (!input || (end.attachFloor && end.attachCeiling)) return;
    const requested = Number(input.value);
    if (!Number.isFinite(requested)) return;
    const floor = sector.floorHeight;
    const ceiling = sector.ceilingHeight;
    const room = Math.max(0, ceiling - floor);
    const height = clamp(requested, 0, room);
    if (end.attachFloor) {
      end.bottomHeight = floor;
      end.topHeight = clamp(floor + height, floor, ceiling);
    } else if (end.attachCeiling) {
      end.topHeight = ceiling;
      end.bottomHeight = clamp(ceiling - height, floor, ceiling);
    } else {
      end.bottomHeight = clamp(Math.min(end.bottomHeight, ceiling - height), floor, ceiling);
      end.topHeight = end.bottomHeight + height;
    }
    this.refreshSolidInspector();
    this.markModified('ВЫСОТА КОНЦА ПРОФИЛЯ ИЗМЕНЕНА', 'profile-height');
  }

  applyProfileEndFields(solid, sector) {
    const floor = sector.floorHeight;
    const ceiling = sector.ceilingHeight;
    const rows = [
      [solid.endA, this.dom.profileABottom, this.dom.profileATop, this.dom.profileAFloor, this.dom.profileACeiling],
      [solid.endB, this.dom.profileBBottom, this.dom.profileBTop, this.dom.profileBFloor, this.dom.profileBCeiling],
    ];
    for (const [end, bottomInput, topInput, floorInput, ceilingInput] of rows) {
      if (!bottomInput || !topInput) continue;
      end.attachFloor = floorInput.checked;
      end.attachCeiling = ceilingInput.checked;
      const bottom = Number(bottomInput.value);
      const top = Number(topInput.value);
      if (Number.isFinite(bottom)) end.bottomHeight = clamp(bottom, floor, ceiling);
      if (Number.isFinite(top)) end.topHeight = clamp(top, floor, ceiling);
      if (end.topHeight < end.bottomHeight) end.topHeight = end.bottomHeight;
    }
  }

  /** Converts a solid to/from the profile type without losing its materials. */
  switchSolidType(solid, type) {
    if (solid.type === type) return;
    if (type === 'profile') {
      const raw = solid.polygon.map((point) => ({ x: point.x, z: point.z }));
      let quad = raw;
      if (raw.length !== 4) {
        const [a, b, c] = raw;
        if (!a || !b || !c) return;
        quad = [a, b, c, { x: a.x + c.x - b.x, z: a.z + c.z - b.z }];
      }
      solid.polygon = quad;
      solid.type = 'profile';
      solid.section = Array.isArray(solid.section) && solid.section.length >= 3
        ? solid.section
        : defaultProfileSection();
      solid.endMaterials = Array.isArray(solid.endMaterials) && solid.endMaterials.length === 2
        ? solid.endMaterials
        : [cloneMaterial(solid.topMaterial), cloneMaterial(solid.bottomMaterial)];
      const base = {
        bottomHeight: solid.bottomHeight,
        topHeight: solid.topHeight,
        attachFloor: solid.attachFloor,
        attachCeiling: solid.attachCeiling,
      };
      solid.endA = solid.endA || { ...base };
      solid.endB = solid.endB || { ...base };
      solid.wallMaterials = solid.section.map((_, index) => (
        cloneMaterial(solid.wallMaterials[index] || solid.wallMaterials[0] || this.level.defaults.wallMaterial)
      ));
      return;
    }
    solid.type = type;
    while (solid.wallMaterials.length < solid.polygon.length) {
      solid.wallMaterials.push(cloneMaterial(solid.wallMaterials[0] || this.level.defaults.wallMaterial));
    }
    solid.wallMaterials.length = solid.polygon.length;
  }

  applySolidTexture(textureId) {
    const solids = this.selectedSolids();
    if (solids.length === 0) return;
    const animated = Boolean(this.texturePack.get(textureId)?.animated);
    for (const { solid } of solids) {
      for (const material of solid.wallMaterials) {
        material.texture = textureId;
        material.animated = animated;
      }
      solid.topMaterial.texture = textureId;
      solid.topMaterial.animated = animated;
      solid.bottomMaterial.texture = textureId;
      solid.bottomMaterial.animated = animated;
      if (Array.isArray(solid.endMaterials)) {
        for (const material of solid.endMaterials) {
          material.texture = textureId;
          material.animated = animated;
        }
      }
    }
    this.markModified('ТЕКСТУРА ТЕЛА ИЗМЕНЕНА');
    this.refreshSolidInspector();
  }

  deleteSelectedSolids() {
    const solids = this.selectedSolids();
    if (solids.length === 0) return;
    for (const { sector, solid } of solids) {
      this.level.removePolyhedronById(sector.id, solid.id);
    }
    this.selectedPolyhedra.clear();
    this.selectedSolidPoints.clear();
    this.refreshInspector();
    this.markModified(`УДАЛЕНО ТЕЛ: ${solids.length}`);
  }

  cloneRaw(value) {
    return JSON.parse(JSON.stringify(value));
  }

  copyRoomsToClipboard(sectorIds) {
    const raw = this.level.toJSON();
    const ids = new Set(sectorIds);
    const items = raw.sectors
      .filter((sector) => ids.has(sector.id))
      .map((sector) => this.cloneRaw(sector));
    if (items.length === 0) return false;
    this.clipboard = { kind: 'rooms', items, pasteCount: 0 };
    return true;
  }

  createSolidFromRaw(sector, raw, offsetX, offsetZ) {
    return this.level.createPolyhedron(sector.id, raw.type, {
      name: raw.name,
      polygon: raw.polygon.map((point) => ({
        x: (Array.isArray(point) ? point[0] : point.x) + offsetX,
        z: (Array.isArray(point) ? point[1] : point.z) + offsetZ,
      })),
      apex: raw.apex
        ? {
          x: (Array.isArray(raw.apex) ? raw.apex[0] : raw.apex.x) + offsetX,
          z: (Array.isArray(raw.apex) ? raw.apex[1] : raw.apex.z) + offsetZ,
        }
        : undefined,
      bottomHeight: raw.bottomHeight,
      topHeight: raw.topHeight,
      attachFloor: raw.attachFloor,
      attachCeiling: raw.attachCeiling,
      wallMaterials: raw.wallMaterials,
      topMaterial: raw.topMaterial,
      bottomMaterial: raw.bottomMaterial,
      section: raw.section,
      endMaterials: raw.endMaterials,
      endA: raw.endA,
      endB: raw.endB,
    });
  }

  copySelection() {
    if (this.selectedVertices.size > 0 || this.selectedSolidPoints.size > 0) {
      const ids = new Set();
      for (const entry of this.selectedVertices.values()) ids.add(entry.sectorId);
      for (const entry of this.selectedSolidPoints.values()) ids.add(entry.sectorId);
      if (this.copyRoomsToClipboard(ids)) {
        this.setStatus(`СКОПИРОВАНО КОМНАТ: ${ids.size}`);
        return true;
      }
    }
    if (this.selectedPolyhedra.size > 0) {
      const items = this.getAffectedPolyhedra().map(({ sector, solid }) => ({
        sectorId: sector.id,
        solid: this.cloneRaw({
          id: solid.id,
          name: solid.name,
          type: solid.type,
          polygon: solid.polygon,
          apex: solid.apex,
          bottomHeight: solid.bottomHeight,
          topHeight: solid.topHeight,
          attachFloor: solid.attachFloor,
          attachCeiling: solid.attachCeiling,
          wallMaterials: solid.wallMaterials,
          topMaterial: solid.topMaterial,
          bottomMaterial: solid.bottomMaterial,
          section: solid.section,
          endMaterials: solid.endMaterials,
          endA: solid.endA,
          endB: solid.endB,
        }),
      }));
      if (items.length > 0) {
        this.clipboard = { kind: 'solids', items, pasteCount: 0 };
        this.setStatus(`СКОПИРОВАНО ТЕЛ: ${items.length}`);
        return true;
      }
    }
    if (this.selectedSectors.size > 0) {
      if (this.copyRoomsToClipboard(this.selectedSectors)) {
        this.setStatus(`СКОПИРОВАНО КОМНАТ: ${this.selectedSectors.size}`);
        return true;
      }
    }
    this.setStatus('НЕЧЕГО КОПИРОВАТЬ');
    return false;
  }

  pasteClipboard() {
    if (!this.clipboard || !this.clipboard.items?.length) {
      this.setStatus('БУФЕР КОПИРОВАНИЯ ПУСТ');
      return false;
    }
    this.clipboard.pasteCount = (this.clipboard.pasteCount || 0) + 1;
    const offset = this.clipboard.pasteCount;
    const newSectorIds = [];
    const newSolidKeys = [];
    const group = `paste:${performance.now()}`;

    if (this.clipboard.kind === 'solids') {
      for (const item of this.clipboard.items) {
        const sector = this.level.getSectorById(item.sectorId);
        if (!sector) continue;
        const solid = this.createSolidFromRaw(sector, item.solid, offset, offset);
        newSolidKeys.push(this.polyhedronKey(sector.id, solid.id));
      }
      this.selectedVertices.clear();
      this.selectedSolidPoints.clear();
      this.selectedSectors.clear();
      this.selectedPolyhedra = new Set(newSolidKeys);
    } else {
      for (const raw of this.clipboard.items) {
        const sector = this.level.createSector({
          name: `${raw.name} · КОПИЯ`,
          polygon: raw.polygon.map((point) => ({
            x: (Array.isArray(point) ? point[0] : point.x) + offset,
            z: (Array.isArray(point) ? point[1] : point.z) + offset,
          })),
          floorHeight: raw.floorHeight,
          ceilingHeight: raw.ceilingHeight,
          floorMaterial: raw.floorMaterial,
          ceilingMaterial: raw.ceilingMaterial,
          wallMaterials: raw.wallMaterials,
          wallUpperMaterials: raw.wallUpperMaterials,
          wallLowerMaterials: raw.wallLowerMaterials,
          panorama: raw.panorama,
        });
        for (const solidRaw of raw.polyhedra || []) {
          this.createSolidFromRaw(sector, solidRaw, offset, offset);
        }
        newSectorIds.push(sector.id);
      }
      this.selectedVertices.clear();
      this.selectedSolidPoints.clear();
      this.selectedPolyhedra.clear();
      this.selectedSectors = new Set(newSectorIds);
    }

    this.syncSelectionSnapshot();
    this.refreshInspector();
    const count = this.clipboard.kind === 'solids' ? newSolidKeys.length : newSectorIds.length;
    this.markModified(`ВСТАВЛЕНО: ${count}`, group);
    return count > 0;
  }

  bindPointer() {
    const canvas = this.canvas;
    canvas.addEventListener('contextmenu', (event) => event.preventDefault());

    canvas.addEventListener('pointerdown', (event) => {
      if (!this.active) return;
      const point = this.eventPoint(event);
      this.updateMouse(point.x, point.y, event.altKey);

      if (event.button === 1) {
        if (this.selectedSectors.size > 0 || this.selectedPolyhedra.size > 0) {
          event.preventDefault();
          const world = this.screenToWorld(point.x, point.y);
          this.startBodyDrag(world.x, world.z);
          canvas.setPointerCapture(event.pointerId);
          canvas.style.cursor = 'grabbing';
          return;
        }
        event.preventDefault();
        this.panDrag = { x: point.x, y: point.y, panX: this.pan.x, panZ: this.pan.z };
        canvas.setPointerCapture(event.pointerId);
        canvas.style.cursor = 'grabbing';
        return;
      }

      if (event.button === 2) {
        event.preventDefault();
        this.panDrag = { x: point.x, y: point.y, panX: this.pan.x, panZ: this.pan.z };
        canvas.setPointerCapture(event.pointerId);
        canvas.style.cursor = 'grabbing';
        return;
      }

      if (event.button !== 0) return;

      if (this.tool === 'profile') {
        const world = this.screenToWorld(point.x, point.y);
        const step = event.altKey ? SNAP_STEP / 8 : SNAP_STEP;
        this.addProfilePoint({ x: snap(world.x, step), z: snap(world.z, step) });
        return;
      }

      if (this.tool === 'emitter') {
        const world = this.screenToWorld(point.x, point.y);
        this.createEmitterAt(world.x, world.z);
        return;
      }

      if (this.tool === 'enemy') {
        const world = this.screenToWorld(point.x, point.y);
        this.createEnemyAt(world.x, world.z);
        return;
      }

      if (this.tool === 'solid') {
        const firstScreen = this.draftSolid.length >= 3
          ? this.worldToScreen(this.draftSolid[0].x, this.draftSolid[0].z)
          : null;
        if (firstScreen && Math.hypot(firstScreen.x - point.x, firstScreen.y - point.y) <= NODE_HIT_RADIUS + 2) {
          this.finishSolidPolygon();
          return;
        }
        const candidates = this.findPointCandidates(point.x, point.y);
        if (candidates.length > 0) {
          this.addDraftSolidPoint({ x: candidates[0].x, z: candidates[0].z });
        } else {
          const world = this.screenToWorld(point.x, point.y);
          this.addDraftSolidPoint({
            x: snap(world.x, event.altKey ? SNAP_STEP / 8 : SNAP_STEP),
            z: snap(world.z, event.altKey ? SNAP_STEP / 8 : SNAP_STEP),
          });
        }
        return;
      }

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
            x: snap(world.x, event.altKey ? SNAP_STEP / 8 : SNAP_STEP),
            z: snap(world.z, event.altKey ? SNAP_STEP / 8 : SNAP_STEP),
          });
        }
        return;
      }

      const candidates = this.findPointCandidates(point.x, point.y);
      if (candidates.length > 0) {
        let chosen = candidates.find((candidate) => this.isPointCandidateSelected(candidate))
          || candidates[0];
        if (event.shiftKey) {
          chosen = candidates[0];
          this.selectPointCandidate(chosen, true);
        } else if (this.selectedVertices.size + this.selectedSolidPoints.size > 1
          && this.isPointCandidateSelected(chosen)) {
          // Keep a multi-point selection and drag the whole group.
        } else {
          const currentKey = this.currentPointKey();
          const currentIndex = currentKey
            ? candidates.findIndex((candidate) => candidate.key === currentKey)
            : -1;
          chosen = candidates[(currentIndex + 1) % candidates.length];
          this.selectPointCandidate(chosen, false);
        }
        const world = this.screenToWorld(point.x, point.y);
        this.startGroupDrag(world.x, world.z, { x: chosen.x, z: chosen.z });
        canvas.setPointerCapture(event.pointerId);
        canvas.style.cursor = 'move';
        this.setStatus(`ПЕРЕТАСКИВАНИЕ ТОЧЕК: ${this.selectedVertices.size + this.selectedSolidPoints.size}`);
        return;
      }

      const emitter = this.findEmitterAt(point.x, point.y);
      if (emitter) {
        this.selectEmitter(emitter.id);
        const world = this.screenToWorld(point.x, point.y);
        this.emitterDrag = {
          id: emitter.id,
          startWorldX: world.x,
          startWorldZ: world.z,
          x: emitter.x,
          z: emitter.z,
          historyGroup: `emitter-drag:${emitter.id}`,
        };
        canvas.setPointerCapture(event.pointerId);
        canvas.style.cursor = 'move';
        this.setStatus(`ПЕРЕТАСКИВАНИЕ ИЗЛУЧАТЕЛЯ · ${emitter.name.toUpperCase()}`);
        return;
      }

      const enemy = this.findEnemyAt(point.x, point.y);
      if (enemy) {
        this.selectEnemy(enemy.id);
        const world = this.screenToWorld(point.x, point.y);
        this.enemyDrag = {
          id: enemy.id,
          startWorldX: world.x,
          startWorldZ: world.z,
          x: enemy.x,
          z: enemy.z,
          y: enemy.y,
          historyGroup: `enemy-drag:${enemy.id}`,
        };
        canvas.setPointerCapture(event.pointerId);
        canvas.style.cursor = 'move';
        this.setStatus(`ПЕРЕТАСКИВАНИЕ ВРАГА · ${enemy.name.toUpperCase()}`);
        return;
      }

      const stack = this.findSelectionStackAt(point.x, point.y);
      if (stack.solids.length > 0) {
        const target = event.shiftKey
          ? this.polyhedronTarget(stack.solids[0])
          : this.nextSelectionTarget(stack);
        if (target?.kind === 'poly') {
          this.selectPolyhedron(target.sectorId, target.solid.id, event.shiftKey);
          this.setStatus(`ВЫБРАНО ТЕЛО · ${target.solid.name}`);
        } else if (target?.kind === 'sector') {
          this.selectSector(target.sector.id, false);
          this.setStatus(`СЕКТОР ВЫБРАН · ${target.sector.name || target.sector.id}`);
        }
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
      this.updateMouse(point.x, point.y, event.altKey);

      if (this.panDrag) {
        this.pan.x = this.panDrag.panX - (point.x - this.panDrag.x) / this.zoom;
        this.pan.z = this.panDrag.panZ - (point.y - this.panDrag.y) / this.zoom;
        return;
      }

      if (this.emitterDrag) {
        const emitter = this.level.getEmitterById(this.emitterDrag.id);
        if (emitter) {
          const world = this.screenToWorld(point.x, point.y);
          const step = event.altKey ? SNAP_STEP / 8 : SNAP_STEP;
          emitter.x = snap(this.emitterDrag.x + world.x - this.emitterDrag.startWorldX, step);
          emitter.z = snap(this.emitterDrag.z + world.z - this.emitterDrag.startWorldZ, step);
          this.refreshEmitterInspector();
        }
        return;
      }

      if (this.enemyDrag) {
        const enemy = this.level.getEnemyById(this.enemyDrag.id);
        if (enemy) {
          const world = this.screenToWorld(point.x, point.y);
          const step = event.altKey ? SNAP_STEP / 8 : SNAP_STEP;
          enemy.x = snap(this.enemyDrag.x + world.x - this.enemyDrag.startWorldX, step);
          enemy.z = snap(this.enemyDrag.z + world.z - this.enemyDrag.startWorldZ, step);
          const sectorIndex = this.level.findSectorIndexAt(enemy.x, enemy.z);
          const sector = this.level.sectors[sectorIndex];
          if (sector) enemy.y = sector.floorHeight;
          this.refreshEnemyInspector();
        }
        return;
      }

      if (this.tool === 'polygon' || this.tool === 'solid') {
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

      if (this.bodyDrag) {
        const world = this.screenToWorld(point.x, point.y);
        let dx = world.x - this.bodyDrag.startWorldX;
        let dz = world.z - this.bodyDrag.startWorldZ;
        const step = event.altKey ? SNAP_STEP / 8 : SNAP_STEP;
        dx = snap(this.bodyDrag.anchorX + dx, step) - this.bodyDrag.anchorX;
        dz = snap(this.bodyDrag.anchorZ + dz, step) - this.bodyDrag.anchorZ;
        for (const item of this.bodyDrag.sectors) {
          for (const entry of item.points) {
            entry.point.x = entry.x + dx;
            entry.point.z = entry.z + dz;
          }
        }
        for (const item of this.bodyDrag.solids) {
          for (const entry of item.points) {
            entry.point.x = entry.x + dx;
            entry.point.z = entry.z + dz;
          }
          item.solid.apex.x = item.apex.x + dx;
          item.solid.apex.z = item.apex.z + dz;
        }
        for (const item of this.bodyDrag.solids) {
          if (item.explicit) this.reassignSolidByFirstPoint(item.solid);
        }
        this.level.rebuildTopology();
        this.markModified('ПЕРЕМЕЩЕНИЕ ОБЪЕКТОВ', this.bodyDrag.historyGroup);
        this.refreshInspector(false);
        return;
      }

      if (this.drag) {
        const world = this.screenToWorld(point.x, point.y);
        let dx = world.x - this.drag.startWorldX;
        let dz = world.z - this.drag.startWorldZ;
        {
          // Snap the grabbed vertex to the visible grid instead of snapping
          // only the mouse delta. This re-aligns points inserted into angled
          // edges, which otherwise keep a permanent fractional offset.
          const step = event.altKey ? SNAP_STEP / 8 : SNAP_STEP;
          const targetX = snap(this.drag.anchorX + dx, step);
          const targetZ = snap(this.drag.anchorZ + dz, step);
          dx = targetX - this.drag.anchorX;
          dz = targetZ - this.drag.anchorZ;
        }
        if (this.drag.originals.length > 0) {
          this.level.moveVertices(this.drag.originals, dx, dz);
        }
        for (const item of this.drag.solidOriginals || []) {
          item.point.x = item.x + dx;
          item.point.z = item.z + dz;
        }
        const touchedSolids = new Set((this.drag.solidOriginals || []).map((item) => item.solid));
        if ([...touchedSolids].some((solid) => !isConvexPolygon(solid.polygon))) {
          if (this.drag.originals.length > 0) this.level.moveVertices(this.drag.originals, 0, 0);
          for (const item of this.drag.solidOriginals || []) {
            item.point.x = item.x;
            item.point.z = item.z;
          }
          this.setStatus('КОНТУР ТЕЛА ДОЛЖЕН БЫТЬ ВЫПУКЛЫМ');
          return;
        }
        for (const solid of touchedSolids) this.reassignSolidByFirstPoint(solid);
        this.markModified('ГЕОМЕТРИЯ ИЗМЕНЕНА', this.drag.historyGroup);
        this.refreshInspector(false);
        if (this.drag.solidOriginals?.length) this.refreshSolidInspector();
        return;
      }

      this.hover = this.findHover(point.x, point.y);
      this.canvas.style.cursor = this.hover?.kind === 'point'
        ? 'move'
        : (this.findEmitterAt(point.x, point.y) || this.findEnemyAt(point.x, point.y)
          ? 'pointer'
          : (this.hover?.kind === 'poly' ? 'pointer' : 'crosshair'));
    });

    const endPointer = (event) => {
      if (!this.active) return;
      if (this.panDrag) {
        this.panDrag = null;
        this.canvas.style.cursor = 'crosshair';
        return;
      }
      if (this.emitterDrag) {
        const historyGroup = this.emitterDrag.historyGroup;
        this.emitterDrag = null;
        this.canvas.style.cursor = 'crosshair';
        this.markEmitterModified('ИЗЛУЧАТЕЛЬ ПЕРЕМЕЩЁН', historyGroup);
        return;
      }
      if (this.enemyDrag) {
        const historyGroup = this.enemyDrag.historyGroup;
        this.enemyDrag = null;
        this.canvas.style.cursor = 'crosshair';
        this.markEnemyModified('ВРАГ ПЕРЕМЕЩЁН', historyGroup);
        return;
      }
      if (this.bodyDrag) {
        const historyGroup = this.bodyDrag.historyGroup;
        this.bodyDrag = null;
        this.canvas.style.cursor = 'crosshair';
        this.markModified('ОБЪЕКТЫ ПЕРЕМЕЩЕНЫ', historyGroup);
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
        const historyGroup = this.drag.historyGroup;
        this.drag = null;
        this.canvas.style.cursor = 'crosshair';
        const cleanup = this.level.cleanupDegenerateSectors();
        const solidCleanup = this.level.cleanupDegeneratePolyhedra();
        if (cleanup.changed || solidCleanup.changed) {
          if (cleanup.changed) {
            this.clearSelection();
          } else {
            this.selectedSolidPoints.clear();
            for (const removedId of solidCleanup.removedSolidIds) {
              for (const key of [...this.selectedPolyhedra]) {
                if (key.endsWith(`/${removedId}`)) this.selectedPolyhedra.delete(key);
              }
            }
            this.syncSelectionSnapshot();
          }
          this.refreshInspector();
          this.markModified(cleanup.removedSectorIds.length > 0 || solidCleanup.removedSolidIds.length > 0
            ? 'ВЫРОДИВШАЯСЯ ГЕОМЕТРИЯ УДАЛЕНА'
            : 'СОВПАВШИЕ ТОЧКИ УДАЛЕНЫ', historyGroup);
        } else {
          this.markModified('ГЕОМЕТРИЯ ИЗМЕНЕНА', historyGroup);
        }
      }
    };

    canvas.addEventListener('pointerup', endPointer);
    canvas.addEventListener('pointercancel', () => {
      this.panDrag = null;
      this.bodyDrag = null;
      this.emitterDrag = null;
      this.enemyDrag = null;
      this.drag = null;
      this.marquee = null;
      this.canvas.style.cursor = 'crosshair';
    });

    canvas.addEventListener('dblclick', (event) => {
      if (!this.active) return;
      if (this.tool === 'solid' && this.draftSolid.length >= 3) {
        event.preventDefault();
        this.finishSolidPolygon();
      } else if (this.tool === 'polygon' && this.draftPolygon.length >= 3) {
        event.preventDefault();
        this.finishPolygon();
      }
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

  updateMouse(x, y, altKey = false) {
    this.mouse.x = x;
    this.mouse.y = y;
    this.altHeld = Boolean(altKey);
    const world = this.screenToWorld(x, y);
    this.mouse.worldX = world.x;
    this.mouse.worldZ = world.z;
    if (this.dom.coords) {
      this.dom.coords.textContent = `X ${world.x.toFixed(2)} / Z ${world.z.toFixed(2)}`;
    }
  }

  startBodyDrag(startWorldX, startWorldZ) {
    const sectors = [];
    const solids = new Map();
    for (const sectorId of this.selectedSectors) {
      const sector = this.level.getSectorById(sectorId);
      if (!sector) continue;
      sectors.push({
        sector,
        points: sector.polygon.map((point) => ({ point, x: point.x, z: point.z })),
      });
      for (const solid of sector.polyhedra || []) {
        solids.set(this.polyhedronKey(sector.id, solid.id), {
          sectorId: sector.id,
          solid,
          explicit: false,
          points: solid.polygon.map((point) => ({ point, x: point.x, z: point.z })),
          apex: { x: solid.apex.x, z: solid.apex.z },
        });
      }
    }
    for (const { sector, solid } of this.getAffectedPolyhedra()) {
      const key = this.polyhedronKey(sector.id, solid.id);
      if (solids.has(key)) {
        solids.get(key).explicit = true;
        continue;
      }
      solids.set(key, {
        sectorId: sector.id,
        solid,
        explicit: true,
        points: solid.polygon.map((point) => ({ point, x: point.x, z: point.z })),
        apex: { x: solid.apex.x, z: solid.apex.z },
      });
    }
    const anchorSector = sectors[0];
    const anchorSolid = [...solids.values()][0];
    const anchorPoint = anchorSector?.points[0]?.point
      || anchorSolid?.points[0]?.point
      || anchorSolid?.solid.apex
      || null;
    this.bodyDrag = {
      startWorldX,
      startWorldZ,
      anchorX: anchorPoint?.x ?? startWorldX,
      anchorZ: anchorPoint?.z ?? startWorldZ,
      historyGroup: `body-drag:${performance.now()}`,
      sectors,
      solids: [...solids.values()],
    };
    this.setStatus(this.selectedSectors.size > 0
      ? `ПЕРЕТАСКИВАНИЕ КОМНАТ: ${this.selectedSectors.size}`
      : `ПЕРЕТАСКИВАНИЕ ТЕЛ: ${this.selectedPolyhedra.size}`);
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
    const solidOriginals = [];
    for (const entry of this.selectedSolidPoints.values()) {
      const sector = this.level.getSectorById(entry.sectorId);
      const solid = sector?.polyhedra?.find((item) => item.id === entry.solidId);
      const point = entry.kind === 'apex' ? solid?.apex : solid?.polygon?.[entry.index];
      if (!point) continue;
      solidOriginals.push({
        sectorId: entry.sectorId,
        solidId: entry.solidId,
        kind: entry.kind,
        index: entry.index,
        x: point.x,
        z: point.z,
        point,
        solid,
      });
    }
    this.drag = {
      startWorldX,
      startWorldZ,
      anchorX: anchorPoint?.x ?? startWorldX,
      anchorZ: anchorPoint?.z ?? startWorldZ,
      historyGroup: `point-drag:${performance.now()}`,
      originals,
      solidOriginals,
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
    const solidEntries = [];

    for (const sector of this.level.sectors) {
      for (let vertexIndex = 0; vertexIndex < sector.polygon.length; vertexIndex++) {
        const point = sector.polygon[vertexIndex];
        const screen = this.worldToScreen(point.x, point.z);
        if (screen.x >= minX && screen.x <= maxX && screen.y >= minY && screen.y <= maxY) {
          entries.push({ sectorId: sector.id, vertexIndex });
        }
      }
      for (const solid of sector.polyhedra || []) {
        solid.polygon.forEach((point, index) => {
          const screen = this.worldToScreen(point.x, point.z);
          if (screen.x >= minX && screen.x <= maxX && screen.y >= minY && screen.y <= maxY) {
            solidEntries.push({
              sectorId: sector.id,
              solidId: solid.id,
              kind: 'vertex',
              index,
            });
          }
        });
        if (solid.type === 'pyramid_up' || solid.type === 'pyramid_down') {
          const screen = this.worldToScreen(solid.apex.x, solid.apex.z);
          if (screen.x >= minX && screen.x <= maxX && screen.y >= minY && screen.y <= maxY) {
            solidEntries.push({ sectorId: sector.id, solidId: solid.id, kind: 'apex', index: -1 });
          }
        }
      }
    }

    this.selectPoints(entries, solidEntries, marquee.additive);
    const total = entries.length + solidEntries.length;
    if (total === 0 && !marquee.additive) {
      this.setStatus('НИЧЕГО НЕ ВЫБРАНО');
    } else {
      this.setStatus(`ВЫДЕЛЕНО ТОЧЕК: ${this.selectedVertices.size + this.selectedSolidPoints.size} · СЕКТОРОВ: ${this.getAffectedSectors().length}`);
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
    this.dom.profileTool?.classList.toggle('is-active', tool === 'profile');
    this.dom.addProfile?.classList.toggle('is-active', tool === 'profile');
    this.dom.emitterTool?.classList.toggle('is-active', tool === 'emitter');
    this.dom.enemyTool?.classList.toggle('is-active', tool === 'enemy');
    this.dom.addPrism?.classList.remove('is-active');
    this.dom.addPyramidUp?.classList.remove('is-active');
    this.dom.addPyramidDown?.classList.remove('is-active');
    this.draftPolygon = [];
    this.draftSolid = [];
    this.draftProfile = [];
    this.solidDrawType = null;
    this.solidOwnerSectorId = null;
    this.marquee = null;
    this.drag = null;
    this.emitterDrag = null;
    this.enemyDrag = null;
    this.setStatus(tool === 'polygon'
      ? 'КЛИКАМИ ЗАДАЙТЕ ВЕРШИНЫ · ENTER — ЗАВЕРШИТЬ'
      : tool === 'profile'
        ? 'ПРОФИЛЬ: ТОРЕЦ ×2, ЗАТЕМ АНТИТОРЕЦ ×2'
        : tool === 'emitter'
          ? 'КЛИКНИТЕ В КОМНАТЕ, ЧТОБЫ ПОСТАВИТЬ ИЗЛУЧАТЕЛЬ ЗВУКА'
          : tool === 'enemy'
            ? 'КЛИКНИТЕ В КОМНАТЕ, ЧТОБЫ ПОСТАВИТЬ ВРАГА'
            : 'ВЫБОР И ПЕРЕТАСКИВАНИЕ УЗЛОВ');
  }

  handleKeyDown(event) {
    if (!this.active) return;
    const target = event.target;
    if (target instanceof HTMLElement && (target.matches('input, select, textarea') || target.isContentEditable)) return;

    if ((event.ctrlKey || event.metaKey) && event.code === 'KeyC') {
      this.copySelection();
      event.preventDefault();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.code === 'KeyV') {
      this.pasteClipboard();
      event.preventDefault();
      return;
    }

    if (event.code === 'KeyV') {
      this.setTool('select');
      event.preventDefault();
    } else if (event.code === 'KeyG') {
      this.toggleSelectedGroup();
      event.preventDefault();
    } else if (event.code === 'KeyR') {
      this.setTool('polygon');
      event.preventDefault();
    } else if (event.code === 'KeyL') {
      this.setTool('emitter');
      event.preventDefault();
    } else if (event.code === 'KeyE') {
      this.setTool('enemy');
      event.preventDefault();
    } else if (event.code === 'KeyO') {
      this.setTool('profile');
      event.preventDefault();
    } else if (event.code === 'Insert') {
      this.insertPointAtMouse(event.altKey ? SNAP_STEP / 8 : SNAP_STEP);
      event.preventDefault();
    } else if (event.code === 'KeyP') {
      if (this.onMovePlayer(this.mouse.worldX, this.mouse.worldZ)) {
        this.setStatus('ПОЗИЦИЯ ИГРОКА ПЕРЕНЕСЕНА');
      }
      event.preventDefault();
    } else if (event.code === 'Enter' && this.tool === 'polygon') {
      this.finishPolygon();
      event.preventDefault();
    } else if (event.code === 'Enter' && this.tool === 'solid') {
      this.finishSolidPolygon();
      event.preventDefault();
    } else if (event.code === 'Backspace' && this.tool === 'polygon') {
      this.removeLastDraftPoint();
      event.preventDefault();
    } else if (event.code === 'Backspace' && this.tool === 'solid') {
      this.removeLastDraftSolidPoint();
      event.preventDefault();
    } else if (event.code === 'Delete' || event.code === 'Backspace') {
      this.deleteSelected();
      event.preventDefault();
    } else if (event.code === 'Escape') {
      if (this.tool === 'solid') {
        this.cancelSolidDraw();
      } else if (this.tool === 'polygon' && this.draftPolygon.length > 0) {
        this.cancelPolygon();
      } else if (this.tool === 'profile') {
        this.draftProfile = [];
        this.solidOwnerSectorId = null;
        this.setTool('select');
        this.setStatus('ПРОФИЛЬ ОТМЕНЁН');
      } else {
        this.clearSelection();
        this.drag = null;
        this.marquee = null;
        this.refreshInspector();
        this.setStatus('ВЫДЕЛЕНИЕ СНЯТО');
      }
    }
  }

  deleteSelectedPoints() {
    const sectorDeletes = new Map();
    for (const entry of this.selectedVertices.values()) {
      if (!sectorDeletes.has(entry.sectorId)) sectorDeletes.set(entry.sectorId, new Set());
      sectorDeletes.get(entry.sectorId).add(entry.vertexIndex);
    }

    const solidDeletes = new Map();
    for (const point of this.selectedSolidPoints.values()) {
      if (!solidDeletes.has(point.sectorId)) solidDeletes.set(point.sectorId, new Map());
      const bySolid = solidDeletes.get(point.sectorId);
      if (!bySolid.has(point.solidId)) bySolid.set(point.solidId, { vertices: new Set(), apex: false });
      const target = bySolid.get(point.solidId);
      if (point.kind === 'apex') target.apex = true;
      else target.vertices.add(point.index);
    }

    let removedRooms = 0;
    let removedSolids = 0;
    const rejected = [];

    for (const [sectorId, indices] of sectorDeletes) {
      const sector = this.level.getSectorById(sectorId);
      if (!sector) continue;
      const remove = [...indices]
        .filter((index) => Number.isInteger(index) && index >= 0 && index < sector.polygon.length)
        .sort((a, b) => b - a);
      if (remove.length === 0) continue;
      if (sector.polygon.length - remove.length < 3) {
        rejected.push('СЕКТОР: ОСТАНЕТСЯ МЕНЬШЕ 3 ВЕРШИН');
        continue;
      }
      const candidate = sector.polygon.filter((_, index) => !indices.has(index));
      if (Math.abs(polygonSignedArea(candidate)) < 1e-4) {
        rejected.push('СЕКТОР: НУЛЕВАЯ ПЛОЩАДЬ');
        continue;
      }
      for (const index of remove) {
        sector.polygon.splice(index, 1);
        sector.wallMaterials.splice(index, 1);
        sector.wallUpperMaterials.splice(index, 1);
        sector.wallLowerMaterials.splice(index, 1);
        removedRooms += 1;
      }
    }

    for (const [sectorId, bySolid] of solidDeletes) {
      const sector = this.level.getSectorById(sectorId);
      if (!sector) continue;
      for (const [solidId, target] of bySolid) {
        const solid = sector.polyhedra?.find((item) => item.id === solidId);
        if (!solid) continue;
        if (solid.type === 'profile') {
          rejected.push('У ПРОФИЛЯ НЕЛЬЗЯ УДАЛИТЬ УГОЛ — УДАЛИТЕ ПРОФИЛЬ ЦЕЛИКОМ');
          continue;
        }
        if (target.apex) {
          rejected.push('ВЕРШИНУ ПИРАМИДЫ (APEX) УДАЛИТЬ НЕЛЬЗЯ');
          continue;
        }
        const remove = [...target.vertices]
          .filter((index) => Number.isInteger(index) && index >= 0 && index < solid.polygon.length)
          .sort((a, b) => b - a);
        if (remove.length === 0) continue;
        if (solid.polygon.length - remove.length < 3) {
          rejected.push('ТЕЛО: ОСТАНЕТСЯ МЕНЬШЕ 3 ВЕРШИН');
          continue;
        }
        const candidate = solid.polygon.filter((_, index) => !target.vertices.has(index));
        if (!isConvexPolygon(candidate)) {
          rejected.push('ТЕЛО: КОНТУР СТАНЕТ НЕВЫПУКЛЫМ');
          continue;
        }
        for (const index of remove) {
          solid.polygon.splice(index, 1);
          solid.wallMaterials.splice(index, 1);
          removedSolids += 1;
        }
      }
    }

    const removed = removedRooms + removedSolids;
    if (removed === 0) {
      this.setStatus(rejected[0] || 'НЕЧЕГО УДАЛЯТЬ');
      return;
    }

    this.level.rebuildTopology();
    this.clearSelection();
    this.refreshInspector();
    const suffix = rejected.length > 0 ? ` · ПРОПУЩЕНО: ${rejected.length}` : '';
    this.markModified(`УДАЛЕНО ТОЧЕК: ${removed}${suffix}`);
  }

  deleteSelected() {
    if (this.getSelectedEnemy()) {
      this.deleteSelectedEnemy();
      return;
    }
    if (this.getSelectedEmitter()) {
      this.deleteSelectedEmitter();
      return;
    }
    // A selected point always takes priority over its room or polyhedron.
    if (this.selectedVertices.size > 0 || this.selectedSolidPoints.size > 0) {
      this.deleteSelectedPoints();
      return;
    }
    if (this.selectedPolyhedra.size > 0) {
      this.deleteSelectedSolids();
      return;
    }

    const ids = [...this.selectedSectors];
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

  surfaceMaterials(surface, sectors) {
    if (surface === 'floor') return sectors.map((sector) => ({ sector, material: sector.floorMaterial }));
    if (surface === 'ceiling') return sectors.map((sector) => ({ sector, material: sector.ceilingMaterial }));
    if (surface === 'wall') {
      return sectors.flatMap((sector) => sector.wallMaterials.map((material) => ({ sector, material })));
    }
    if (surface === 'wallUpper') {
      return sectors.flatMap((sector) => sector.wallUpperMaterials.map((material) => ({ sector, material })));
    }
    if (surface === 'wallLower') {
      return sectors.flatMap((sector) => sector.wallLowerMaterials.map((material) => ({ sector, material })));
    }
    return [];
  }

  effectiveTextureLabel(sector, material) {
    if (material.texture) return this.textureLabel(material.texture);
    if (sector.panorama) return `↳ ${this.panoramaLabel(sector.panorama)}`;
    return 'Без текстуры';
  }

  setTextureButton(button, sectors, surface) {
    const labels = this.surfaceMaterials(surface, sectors)
      .map(({ sector, material }) => this.effectiveTextureLabel(sector, material));
    const first = labels[0];
    const same = labels.length > 0 && labels.every((value) => value === first);
    button.textContent = same ? first : '—';
    button.title = same ? first : 'Разные текстуры';
  }

  setPanoramaButton(button, values) {
    const first = values[0] ?? null;
    const same = values.length > 0 && values.every((value) => (value ?? null) === first);
    button.textContent = same ? this.panoramaLabel(first) : '—';
    button.title = same ? this.panoramaLabel(first) : 'Разные окружения';
  }

  refreshInspector(updateFields = true) {
    if (this.getSelectedEnemy()) {
      this.dom.empty.style.display = 'none';
      this.dom.fields.style.display = 'none';
      if (this.dom.solidInspector) this.dom.solidInspector.style.display = 'none';
      this.refreshEmitterInspector();
      this.refreshEnemyInspector();
      return;
    }
    this.refreshEnemyInspector();
    if (this.getSelectedEmitter()) {
      this.dom.empty.style.display = 'none';
      this.dom.fields.style.display = 'none';
      if (this.dom.solidInspector) this.dom.solidInspector.style.display = 'none';
      this.refreshEmitterInspector();
      return;
    }
    this.refreshEmitterInspector();
    const sectors = this.getAffectedSectors();
    if (sectors.length === 0) {
      this.dom.empty.style.display = '';
      this.dom.fields.style.display = 'none';
      if (this.dom.solidInspector) this.dom.solidInspector.style.display = 'none';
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

    if (this.dom.group) {
      const groups = new Set(sectors.map((sector) => sector.group || null));
      const commonGroup = groups.size === 1 ? [...groups][0] : null;
      this.dom.group.value = groups.size === 1
        ? (commonGroup || 'НЕТ')
        : 'РАЗНЫЕ ГРУППЫ';
      this.dom.group.placeholder = 'НЕТ';
    }

    this.setCommonNumber(this.dom.floor, sectors.map((sector) => sector.floorHeight));
    this.setCommonNumber(this.dom.ceiling, sectors.map((sector) => sector.ceilingHeight));
    this.setTextureButton(this.dom.floorTexture, sectors, 'floor');
    this.setTextureButton(this.dom.ceilingTexture, sectors, 'ceiling');
    this.setTextureButton(this.dom.wallTexture, sectors, 'wall');
    this.setTextureButton(this.dom.wallUpperTexture, sectors, 'wallUpper');
    this.setTextureButton(this.dom.wallLowerTexture, sectors, 'wallLower');
    this.setPanoramaButton(this.dom.panorama, sectors.map((sector) => sector.panorama || null));
    this.refreshSolidInspector();
  }

  markModified(message, historyGroup = null) {
    this._dirty = true;
    this.onChanged({
      topology: true,
      structure: true,
      reason: 'edit',
      historyGroup: historyGroup || message,
    });
    this.setStatus(message, true);
  }

  /** Emitters do not change sector geometry, so the renderer is not rebuilt. */
  markEmitterModified(message, historyGroup = null) {
    this._dirty = true;
    this.onChanged({
      topology: false,
      structure: false,
      reason: 'emitter',
      historyGroup: historyGroup || message,
    });
    this.setStatus(message, true);
  }

  /** Enemy spawns are level entities too; geometry does not change. */
  markEnemyModified(message, historyGroup = null) {
    this._dirty = true;
    this.onChanged({
      topology: false,
      structure: false,
      reason: 'enemy',
      historyGroup: historyGroup || message,
    });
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
    this.onBeforeExport();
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

  /** Emitters are small squares on the plan; the click radius stays constant in px. */
  findEmitterAt(screenX, screenY, radius = 11) {
    let best = null;
    let bestDistance = radius;
    for (const emitter of this.level.emitters) {
      const screen = this.worldToScreen(emitter.x, emitter.z);
      const distance = Math.hypot(screen.x - screenX, screen.y - screenY);
      if (distance < bestDistance) {
        best = emitter;
        bestDistance = distance;
      }
    }
    return best;
  }

  /** Enemy markers are circles on the plan with the same pixel hit radius. */
  findEnemyAt(screenX, screenY, radius = 13) {
    let best = null;
    let bestDistance = radius;
    for (const enemy of this.level.enemies) {
      const screen = this.worldToScreen(enemy.x, enemy.z);
      const distance = Math.hypot(screen.x - screenX, screen.y - screenY);
      if (distance < bestDistance) {
        best = enemy;
        bestDistance = distance;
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

  findPointCandidates(screenX, screenY) {
    const candidates = [];
    const radiusSq = NODE_HIT_RADIUS * NODE_HIT_RADIUS;
    const pushCandidate = (candidate, x, z) => {
      const screen = this.worldToScreen(x, z);
      const distanceSq = (screen.x - screenX) ** 2 + (screen.y - screenY) ** 2;
      if (distanceSq <= radiusSq) candidates.push({ ...candidate, distanceSq, x, z });
    };

    for (const sector of this.level.sectors) {
      sector.polygon.forEach((point, index) => {
        pushCandidate({
          kind: 'sector',
          key: `sector:${sector.id}:${index}`,
          sectorId: sector.id,
          vertexIndex: index,
        }, point.x, point.z);
      });
    }
    for (const sector of this.level.sectors) {
      for (const solid of sector.polyhedra || []) {
        solid.polygon.forEach((point, index) => {
          pushCandidate({
            kind: 'solid',
            key: `solid:${sector.id}:${solid.id}:vertex:${index}`,
            sectorId: sector.id,
            solidId: solid.id,
            pointKind: 'vertex',
            index,
            solid,
          }, point.x, point.z);
        });
        if (solid.type === 'pyramid_up' || solid.type === 'pyramid_down') {
          pushCandidate({
            kind: 'solid',
            key: `solid:${sector.id}:${solid.id}:apex:-1`,
            sectorId: sector.id,
            solidId: solid.id,
            pointKind: 'apex',
            index: -1,
            solid,
          }, solid.apex.x, solid.apex.z);
        }
      }
    }
    // Capture priority: points of the currently selected polyhedron win over
    // points of any other solid or of the room. Without a selected solid, the
    // selected room's own vertices win over points of unselected solids.
    const hasSelectedSolids = this.selectedPolyhedra.size > 0;
    const hasSelectedSectors = !hasSelectedSolids && this.selectedSectors.size > 0;
    if (hasSelectedSolids || hasSelectedSectors) {
      const priority = (candidate) => {
        if (hasSelectedSolids) {
          return candidate.kind === 'solid'
            && this.selectedPolyhedra.has(this.polyhedronKey(candidate.sectorId, candidate.solidId))
            ? 0
            : 1;
        }
        return candidate.kind === 'sector' && this.selectedSectors.has(candidate.sectorId) ? 0 : 1;
      };
      candidates.sort((a, b) => priority(a) - priority(b));
    }
    return candidates;
  }

  currentPointKey() {
    if (this.selectedVertices.size === 1 && this.selectedSolidPoints.size === 0) {
      const vertex = this.selectedVertices.values().next().value;
      return `sector:${vertex.sectorId}:${vertex.vertexIndex}`;
    }
    if (this.selectedSolidPoints.size === 1 && this.selectedVertices.size === 0) {
      return this.selectedSolidPoints.keys().next().value;
    }
    return null;
  }

  isPointCandidateSelected(candidate) {
    return candidate.kind === 'sector'
      ? this.isVertexSelected(candidate.sectorId, candidate.vertexIndex)
      : this.selectedSolidPoints.has(candidate.key);
  }

  selectPointCandidate(candidate, additive = false) {
    if (candidate.kind === 'sector') {
      this.selectVertices([{ sectorId: candidate.sectorId, vertexIndex: candidate.vertexIndex }], additive);
      // Keep the owning room as the object context, so the middle mouse
      // button can move it as a whole after a point was clicked.
      this.selectedSectors.add(candidate.sectorId);
    } else {
      this.selectSolidPoint({
        sectorId: candidate.sectorId,
        solidId: candidate.solidId,
        kind: candidate.pointKind,
        index: candidate.index,
      }, additive);
      this.selectedPolyhedra.add(this.polyhedronKey(candidate.sectorId, candidate.solidId));
    }
    this.syncSelectionSnapshot();
    this.refreshInspector();
  }

  collectPolyhedronHitsAt(screenX, screenY) {
    const world = this.screenToWorld(screenX, screenY);
    const hits = [];
    const thresholdSq = 7 * 7;
    for (const sector of this.level.sectors) {
      for (const solid of sector.polyhedra || []) {
        let hit = pointInPolygon(world.x, world.z, solid.polygon);
        if (!hit) {
          for (let edgeIndex = 0; edgeIndex < solid.polygon.length; edgeIndex++) {
            const a = solid.polygon[edgeIndex];
            const b = solid.polygon[(edgeIndex + 1) % solid.polygon.length];
            const pa = this.worldToScreen(a.x, a.z);
            const pb = this.worldToScreen(b.x, b.z);
            if (distanceToSegmentSquared(screenX, screenY, pa.x, pa.y, pb.x, pb.y) <= thresholdSq) {
              hit = true;
              break;
            }
          }
        }
        if (hit) hits.push({ sectorId: sector.id, solid });
      }
    }
    // Polyhedra are drawn in collection order, so the last hit is the one
    // visually on top. The stack is ordered topmost first to match clicks.
    return hits.reverse();
  }

  findPolyhedronAt(screenX, screenY) {
    return this.collectPolyhedronHitsAt(screenX, screenY)[0] || null;
  }

  polyhedronTarget(hit) {
    return {
      kind: 'poly',
      key: `poly:${this.polyhedronKey(hit.sectorId, hit.solid.id)}`,
      sectorId: hit.sectorId,
      solid: hit.solid,
    };
  }

  sectorTarget(sector) {
    return { kind: 'sector', key: `sector:${sector.id}`, sector };
  }

  findSelectionStackAt(screenX, screenY) {
    const solids = this.collectPolyhedronHitsAt(screenX, screenY);
    let sector = null;
    if (solids.length > 0) {
      sector = this.level.getSectorById(solids[0].sectorId);
    } else {
      const world = this.screenToWorld(screenX, screenY);
      const sectorIndex = this.level.findSectorIndexAt(world.x, world.z);
      if (sectorIndex >= 0) sector = this.level.sectors[sectorIndex];
    }
    return { solids, sector };
  }

  currentSelectionTargetKey() {
    if (this.selectedVertices.size > 0 || this.selectedSolidPoints.size > 0) return null;
    if (this.selectedPolyhedra.size === 1 && this.selectedSectors.size === 0) {
      return `poly:${[...this.selectedPolyhedra][0]}`;
    }
    if (this.selectedSectors.size === 1 && this.selectedPolyhedra.size === 0) {
      return `sector:${[...this.selectedSectors][0]}`;
    }
    return null;
  }

  nextSelectionTarget(stack) {
    const targets = stack.solids.map((hit) => this.polyhedronTarget(hit));
    if (stack.sector) targets.push(this.sectorTarget(stack.sector));
    if (targets.length === 0) return null;
    const currentKey = this.currentSelectionTargetKey();
    const index = currentKey
      ? targets.findIndex((target) => target.key === currentKey)
      : -1;
    return targets[(index + 1) % targets.length];
  }

  findSolidEdgeAt(screenX, screenY, threshold = 8) {
    let best = null;
    const thresholdSq = threshold * threshold;
    for (const sector of this.level.sectors) {
      for (const solid of sector.polyhedra || []) {
        for (let edgeIndex = 0; edgeIndex < solid.polygon.length; edgeIndex++) {
          const a = solid.polygon[edgeIndex];
          const b = solid.polygon[(edgeIndex + 1) % solid.polygon.length];
          const pa = this.worldToScreen(a.x, a.z);
          const pb = this.worldToScreen(b.x, b.z);
          const distanceSq = distanceToSegmentSquared(screenX, screenY, pa.x, pa.y, pb.x, pb.y);
          if (distanceSq > thresholdSq) continue;
          if (!best || distanceSq < best.distanceSq) {
            best = { sector, solid, edgeIndex, distanceSq };
          }
        }
      }
    }
    return best;
  }

  remapSolidSelectionAfterInsert(sectorId, solidId, insertIndex) {
    const next = new Map();
    for (const [key, point] of this.selectedSolidPoints) {
      let index = point.index;
      if (point.sectorId === sectorId && point.solidId === solidId
        && point.kind === 'vertex' && index >= insertIndex) {
        index += 1;
      }
      const updated = { ...point, index };
      next.set(this.solidPointKey(updated), updated);
    }
    this.selectedSolidPoints = next;
    this.syncSelectionSnapshot();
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
    const sectorEdge = this.findEdgeAt(this.mouse.x, this.mouse.y);
    const solidEdge = this.findSolidEdgeAt(this.mouse.x, this.mouse.y);
    if (!sectorEdge && !solidEdge) {
      this.setStatus('НАВЕДИТЕСЬ НА ЛИНИЮ, КУДА ВСТАВИТЬ ТОЧКУ');
      return;
    }

    if (solidEdge && (!sectorEdge || solidEdge.distanceSq < sectorEdge.distanceSq)) {
      const { solid, edgeIndex } = solidEdge;
      if (solid.type === 'profile') {
        this.setStatus('У ПРОФИЛЯ НЕЛЬЗЯ ВСТАВИТЬ ТОЧКУ — ПРАВЬТЕ УГЛЫ ИЛИ ТОРЕЦ');
        return;
      }
      const a = solid.polygon[edgeIndex];
      const b = solid.polygon[(edgeIndex + 1) % solid.polygon.length];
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
      const insertIndex = edgeIndex + 1;
      solid.polygon.splice(insertIndex, 0, {
        x: a.x + (ex / length) * distance,
        z: a.z + (ez / length) * distance,
      });
      solid.wallMaterials.splice(insertIndex, 0, cloneMaterial(solid.wallMaterials[edgeIndex]));
      this.remapSolidSelectionAfterInsert(solidEdge.sector.id, solid.id, insertIndex);
      this.refreshInspector();
      this.markModified('ТОЧКА ВСТАВЛЕНА В ТЕЛО');
      return;
    }

    const edge = sectorEdge;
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
    const candidates = this.findPointCandidates(screenX, screenY);
    if (candidates.length > 0) return { kind: 'point', candidates };
    const edge = this.findEdgeAt(screenX, screenY);
    if (edge) return { kind: 'edge', ...edge };
    const poly = this.findPolyhedronAt(screenX, screenY);
    if (poly) return { kind: 'poly', ...poly };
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

    this.drawPolyhedra(ctx);
    this.drawEmitters(ctx);
    this.drawEnemies(ctx);
    this.drawNodes(ctx, selectedIds);
    this.drawSectorLabels(ctx);
    this.drawPlayerMarker(ctx);

    if (this.tool === 'polygon' && this.draftPolygon.length > 0) {
      this.drawDraftPolygon(ctx);
    }
    if (this.tool === 'solid' && this.draftSolid.length > 0) {
      this.drawDraftSolid(ctx);
    }
    if (this.tool === 'profile' && this.draftProfile.length > 0) {
      this.drawDraftProfile(ctx);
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

  drawPolyhedra(ctx) {
    for (const sector of this.level.sectors) {
      for (const solid of sector.polyhedra || []) {
        const selected = this.selectedPolyhedra.has(this.polyhedronKey(sector.id, solid.id));
        const hovered = this.hover?.kind === 'poly' && this.hover.solid === solid;
        const isProfile = solid.type === 'profile';
        this.polygonPath(ctx, solid.polygon);
        ctx.fillStyle = selected
          ? (isProfile ? 'rgba(70, 210, 175, 0.22)' : 'rgba(62, 128, 255, 0.2)')
          : (hovered
            ? (isProfile ? 'rgba(70, 210, 175, 0.14)' : 'rgba(62, 128, 255, 0.13)')
            : (isProfile ? 'rgba(40, 180, 150, 0.09)' : 'rgba(40, 90, 190, 0.08)'));
        ctx.fill();
        ctx.strokeStyle = selected
          ? (isProfile ? '#8ef0d5' : '#8fc7ff')
          : (isProfile ? '#3fbf9e' : '#3f7fdf');
        ctx.lineWidth = selected ? 2.6 : 1.5;
        ctx.setLineDash(selected ? [] : [7, 4]);
        ctx.stroke();
        ctx.setLineDash([]);

        if (isProfile) {
          const a = this.worldToScreen(solid.polygon[0].x, solid.polygon[0].z);
          const b = this.worldToScreen(solid.polygon[1].x, solid.polygon[1].z);
          ctx.save();
          ctx.strokeStyle = '#9cf7df';
          ctx.lineWidth = 4;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
          ctx.fillStyle = '#9cf7df';
          ctx.font = '8px "Cascadia Mono", Consolas, monospace';
          ctx.fillText('ТОРЕЦ', (a.x + b.x) / 2 + 5, (a.y + b.y) / 2 - 5);

          const c = this.worldToScreen(solid.polygon[2].x, solid.polygon[2].z);
          const d = this.worldToScreen(solid.polygon[3].x, solid.polygon[3].z);
          ctx.strokeStyle = 'rgba(120, 215, 255, 0.85)';
          ctx.lineWidth = 2.4;
          ctx.setLineDash([6, 4]);
          ctx.beginPath();
          ctx.moveTo(c.x, c.y);
          ctx.lineTo(d.x, d.y);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = 'rgba(150, 225, 255, 0.9)';
          ctx.fillText('АНТИТОРЕЦ', (c.x + d.x) / 2 + 5, (c.y + d.y) / 2 + 12);
          ctx.restore();
        }

        solid.polygon.forEach((point, index) => {
          const screen = this.worldToScreen(point.x, point.z);
          const pointSelected = this.selectedSolidPoints.has(this.solidPointKey({
            sectorId: sector.id,
            solidId: solid.id,
            kind: 'vertex',
            index,
          }));
          ctx.fillStyle = pointSelected ? '#f2f8ff' : (isProfile ? '#bff7e9' : (selected ? '#b9ddff' : '#4f8cdf'));
          const size = pointSelected ? 8 : 5;
          ctx.fillRect(screen.x - size / 2, screen.y - size / 2, size, size);
          if (pointSelected) {
            ctx.strokeStyle = isProfile ? '#3fbf9e' : '#3f7fdf';
            ctx.lineWidth = 1;
            ctx.strokeRect(screen.x - size / 2, screen.y - size / 2, size, size);
          }
        });

        if (solid.type === 'pyramid_up' || solid.type === 'pyramid_down') {
          const apex = this.worldToScreen(solid.apex.x, solid.apex.z);
          ctx.save();
          ctx.strokeStyle = selected ? 'rgba(143, 199, 255, 0.7)' : 'rgba(63, 127, 223, 0.45)';
          ctx.lineWidth = 1;
          ctx.setLineDash([4, 4]);
          for (const point of solid.polygon) {
            const base = this.worldToScreen(point.x, point.z);
            ctx.beginPath();
            ctx.moveTo(apex.x, apex.y);
            ctx.lineTo(base.x, base.y);
            ctx.stroke();
          }
          ctx.setLineDash([]);
          const apexSelected = this.selectedSolidPoints.has(this.solidPointKey({
            sectorId: sector.id,
            solidId: solid.id,
            kind: 'apex',
            index: -1,
          }));
          ctx.beginPath();
          ctx.arc(apex.x, apex.y, apexSelected ? 7 : (selected ? 5 : 3.5), 0, Math.PI * 2);
          ctx.fillStyle = apexSelected ? '#f2f8ff' : (selected ? '#cfe9ff' : '#5b9df0');
          ctx.fill();
          ctx.strokeStyle = '#0b1830';
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.restore();
        }
      }
    }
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
      const internal = this.level.isInternalEdge(sectorIndex, edgeIndex);

      if (internal) {
        ctx.save();
        ctx.strokeStyle = 'rgba(232, 198, 90, 0.38)';
        ctx.lineWidth = 8;
        ctx.shadowColor = 'rgba(232, 198, 90, 0.62)';
        ctx.shadowBlur = 10;
        ctx.beginPath();
        ctx.moveTo(pa.x, pa.y);
        ctx.lineTo(pb.x, pb.y);
        ctx.stroke();
        ctx.restore();

        ctx.strokeStyle = '#e8c65a';
        ctx.lineWidth = 3;
      } else if (shared) {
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

      if (shared || internal) {
        // A tiny dash in the middle makes portal/group edges readable at low zoom.
        const mx = (pa.x + pb.x) * 0.5;
        const my = (pa.y + pb.y) * 0.5;
        ctx.fillStyle = internal ? '#ffe08a' : '#ffb39e';
        ctx.beginPath();
        ctx.arc(mx, my, internal ? 2.4 : 2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  drawEmitters(ctx) {
    if (!this.level.emitters.length) return;
    ctx.save();
    ctx.font = '9px "Cascadia Mono", Consolas, monospace';
    ctx.textBaseline = 'middle';
    for (const emitter of this.level.emitters) {
      const screen = this.worldToScreen(emitter.x, emitter.z);
      if (screen.x < -30 || screen.x > this.width + 30
        || screen.y < -30 || screen.y > this.height + 30) continue;
      const selected = emitter.id === this.selectedEmitterId;
      const size = selected ? 16 : 12;
      ctx.save();
      if (selected) {
        ctx.shadowColor = 'rgba(190, 140, 255, 0.9)';
        ctx.shadowBlur = 12;
      }
      ctx.fillStyle = selected ? 'rgba(214, 180, 255, 0.95)' : 'rgba(166, 118, 255, 0.85)';
      ctx.strokeStyle = selected ? '#f2e6ff' : '#b78cff';
      ctx.lineWidth = selected ? 2 : 1.2;
      ctx.fillRect(screen.x - size / 2, screen.y - size / 2, size, size);
      ctx.strokeRect(screen.x - size / 2, screen.y - size / 2, size, size);
      ctx.fillStyle = '#2a1240';
      ctx.fillRect(screen.x - 1.5, screen.y - 1.5, 3, 3);
      ctx.restore();

      if (selected) {
        ctx.fillStyle = '#e0ccff';
        ctx.fillText(
          `${emitter.name} · Y ${emitter.y.toFixed(2)} · ${Math.round(emitter.volume)}% · ${emitter.distance.toFixed(1)} м`,
          screen.x + size / 2 + 6,
          screen.y - 12,
        );
      }
    }
    ctx.restore();
  }

  drawEnemies(ctx) {
    if (!this.level.enemies.length) return;
    ctx.save();
    ctx.font = '9px "Cascadia Mono", Consolas, monospace';
    ctx.textBaseline = 'middle';
    for (const enemy of this.level.enemies) {
      const screen = this.worldToScreen(enemy.x, enemy.z);
      if (screen.x < -40 || screen.x > this.width + 40
        || screen.y < -40 || screen.y > this.height + 40) continue;
      const selected = enemy.id === this.selectedEnemyId;
      const type = ENEMY_TYPES[enemy.type] || ENEMY_TYPES.sentry;
      const color = `rgb(${Math.round(type.color[0] * 255)}, ${Math.round(type.color[1] * 255)}, ${Math.round(type.color[2] * 255)})`;
      const radius = selected ? 11 : 9;
      ctx.save();
      if (selected) {
        ctx.shadowColor = 'rgba(255, 120, 80, 0.9)';
        ctx.shadowBlur = 14;
      }
      ctx.beginPath();
      ctx.arc(screen.x, screen.y, radius, 0, Math.PI * 2);
      ctx.fillStyle = selected ? 'rgba(255, 176, 120, 0.95)' : color;
      ctx.fill();
      ctx.lineWidth = selected ? 2 : 1.2;
      ctx.strokeStyle = selected ? '#ffe0c0' : '#4a1610';
      ctx.stroke();
      ctx.restore();

      const forwardX = Math.sin(enemy.yaw);
      const forwardZ = -Math.cos(enemy.yaw);
      ctx.beginPath();
      ctx.moveTo(screen.x + forwardX * radius, screen.y + forwardZ * radius);
      ctx.lineTo(screen.x + forwardX * (radius + 9), screen.y + forwardZ * (radius + 9));
      ctx.strokeStyle = selected ? '#ffe0c0' : color;
      ctx.lineWidth = selected ? 2 : 1.4;
      ctx.stroke();

      if (selected) {
        ctx.fillStyle = '#ffd8bf';
        ctx.fillText(
          `${enemy.name} · ${type.label.toUpperCase()} · HP ${Math.round(enemy.health)}`,
          screen.x + radius + 7,
          screen.y - 13,
        );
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

  drawDraftSolid(ctx) {
    const points = this.draftSolid;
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
      ctx.fillStyle = 'rgba(62, 128, 255, 0.12)';
      ctx.fill();
    }
    ctx.strokeStyle = '#8fc7ff';
    ctx.lineWidth = 1.6;
    ctx.setLineDash([6, 4]);
    ctx.stroke();
    ctx.setLineDash([]);

    if (points.length > 0) {
      const last = this.worldToScreen(points[points.length - 1].x, points[points.length - 1].z);
      const mouse = this.worldToScreen(mouseWorld.x, mouseWorld.z);
      ctx.strokeStyle = 'rgba(143, 199, 255, 0.6)';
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
      ctx.fillStyle = nearFirst ? '#8fc7ff' : isFirst ? '#e8f4ff' : '#0d1a2e';
      ctx.strokeStyle = isFirst ? '#8fc7ff' : '#5b9df0';
      ctx.lineWidth = isFirst ? 2 : 1.2;
      const size = isFirst ? 7 : 5;
      ctx.fillRect(screen.x - size / 2, screen.y - size / 2, size, size);
      ctx.strokeRect(screen.x - size / 2, screen.y - size / 2, size, size);
    }

    const hintPosition = this.worldToScreen(mouseWorld.x, mouseWorld.z);
    ctx.fillStyle = 'rgba(180, 220, 255, 0.95)';
    ctx.font = '10px "Cascadia Mono", Consolas, monospace';
    ctx.fillText(`ТОЧЕК ТЕЛА: ${points.length} · ENTER — ЗАВЕРШИТЬ`, hintPosition.x + 14, hintPosition.y - 12);
    ctx.restore();
  }

  drawDraftProfile(ctx) {
    const points = this.draftProfile;
    if (points.length === 0) return;
    const step = this.altHeld ? SNAP_STEP / 8 : SNAP_STEP;
    const mouseWorld = {
      x: snap(this.mouse.worldX, step),
      z: snap(this.mouse.worldZ, step),
    };
    const mouse = this.worldToScreen(mouseWorld.x, mouseWorld.z);
    ctx.save();

    if (points.length >= 2) {
      const a = this.worldToScreen(points[0].x, points[0].z);
      const b = this.worldToScreen(points[1].x, points[1].z);
      ctx.strokeStyle = '#9cf7df';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.fillStyle = '#9cf7df';
      ctx.font = '8px "Cascadia Mono", Consolas, monospace';
      ctx.fillText('ТОРЕЦ', (a.x + b.x) / 2 + 5, (a.y + b.y) / 2 - 5);
    }

    ctx.strokeStyle = 'rgba(110, 230, 200, 0.75)';
    ctx.lineWidth = 1.4;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    const first = this.worldToScreen(points[0].x, points[0].z);
    ctx.moveTo(first.x, first.y);
    if (points.length === 1) {
      ctx.lineTo(mouse.x, mouse.y);
    } else if (points.length === 2) {
      const second = this.worldToScreen(points[1].x, points[1].z);
      ctx.lineTo(second.x, second.y);
      ctx.lineTo(mouse.x, mouse.y);
    } else {
      const second = this.worldToScreen(points[1].x, points[1].z);
      const third = this.worldToScreen(points[2].x, points[2].z);
      ctx.lineTo(second.x, second.y);
      ctx.lineTo(third.x, third.y);
      ctx.lineTo(mouse.x, mouse.y);
      ctx.closePath();
    }
    ctx.stroke();
    ctx.setLineDash([]);

    points.forEach((point, index) => {
      const screen = this.worldToScreen(point.x, point.z);
      ctx.fillStyle = index === 0 ? '#e9fff9' : '#0d2a24';
      ctx.strokeStyle = '#9cf7df';
      ctx.lineWidth = index === 0 ? 2 : 1.2;
      const size = index === 0 ? 7 : 5;
      ctx.fillRect(screen.x - size / 2, screen.y - size / 2, size, size);
      ctx.strokeRect(screen.x - size / 2, screen.y - size / 2, size, size);
    });

    ctx.fillStyle = 'rgba(180, 255, 238, 0.95)';
    ctx.font = '10px "Cascadia Mono", Consolas, monospace';
    const label = points.length === 1
      ? 'ТОЧКА 2 — КРАЙ ТОРЦА'
      : points.length === 2
        ? 'ТОЧКА 3 — АНТИТОРЕЦ СО СТОРОНЫ 2'
        : 'ТОЧКА 4 — ЗАМКНУТЬ АНТИТОРЕЦ';
    ctx.fillText(label, mouse.x + 14, mouse.y - 26);
    ctx.fillStyle = 'rgba(140, 200, 185, 0.85)';
    ctx.font = '8px "Cascadia Mono", Consolas, monospace';
    ctx.fillText(`СЕТКА ${step.toFixed(3)} М`, mouse.x + 14, mouse.y - 14);

    ctx.strokeStyle = 'rgba(200, 255, 240, 0.7)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(mouse.x - 6, mouse.y);
    ctx.lineTo(mouse.x + 6, mouse.y);
    ctx.moveTo(mouse.x, mouse.y - 6);
    ctx.lineTo(mouse.x, mouse.y + 6);
    ctx.stroke();
    ctx.restore();
  }
}
