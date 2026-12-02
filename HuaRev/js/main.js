import { FlyCamera } from './camera.js';
import { LevelEditor } from './editor.js';
import { Input } from './input.js';
import { Level, validateLevelData } from './level.js';
import { PlayerController } from './player.js';
import { describeHit, raycastSurface } from './raycast.js';
import { Renderer } from './renderer.js';
import { loadTexturePack } from './textures.js';
import { loadPanoramaPack } from './panoramas.js';
import { TexturePicker } from './texture-picker.js';
import { TextureEditor } from './texture-editor.js';

const LEVEL_URL = 'data/levels/first-room.json';
const TEXTURE_PATH = 'data/textures/';
const CAMERA_FORWARD = new Float32Array(3);

const dom = {
  canvas: document.getElementById('game'),
  editorCanvas: document.getElementById('editor-canvas'),
  boot: document.getElementById('boot'),
  bootFill: document.getElementById('boot-fill'),
  bootStatus: document.getElementById('boot-status'),
  sectorName: document.getElementById('sector-name'),
  sectorMeta: document.getElementById('sector-meta'),
  modeBadge: document.getElementById('mode-badge'),
  btnMode: document.getElementById('btn-mode'),
  btnEditor: document.getElementById('btn-editor'),
  btnFullscreen: document.getElementById('btn-fullscreen'),
  bottomHints: document.getElementById('bottom-hints'),
  pointerHint: document.getElementById('pointer-hint'),
  targetInfo: document.getElementById('target-info'),
  toast: document.getElementById('toast'),
  fps: document.getElementById('fps'),
  drawCalls: document.getElementById('draw-calls'),
  triangleCount: document.getElementById('triangle-count'),
  sectorDraws: document.getElementById('sector-draws'),
  portalDraws: document.getElementById('portal-draws'),
  culledPortals: document.getElementById('culled-portals'),
  queryDraws: document.getElementById('query-draws'),
  playerPos: document.getElementById('player-pos'),
};

const state = {
  levelData: null,
  level: null,
  camera: null,
  player: null,
  renderer: null,
  editor: null,
  textureEditor: null,
  texturePicker: null,
  input: null,
  texturePack: null,
  panoramaPack: null,
  mode: 'game',
  returnMode: 'game',
  ready: false,
  activeSectorIndex: 0,
  currentTarget: null,
  targetTimer: 0,
  fps: 0,
  frameCount: 0,
  fpsTimer: 0,
  hudTimer: 0,
  lastFrame: 0,
  time: 0,
  toastHandle: 0,
  brushMaterial: null,
  history: {
    current: null,
    undo: [],
    redo: [],
    lastGroup: null,
    lastTime: 0,
    restoring: false,
  },
};

function setBootProgress(percent, text = null) {
  if (dom.bootFill) dom.bootFill.style.width = `${Math.max(0, Math.min(100, percent))}%`;
  if (text && dom.bootStatus) {
    dom.bootStatus.textContent = text;
    dom.bootStatus.classList.remove('is-error');
  }
}

function showBootError(error) {
  console.error(error);
  if (dom.bootStatus) {
    dom.bootStatus.textContent = `ОШИБКА ЗАПУСКА\n${error?.message || error}`;
    dom.bootStatus.classList.add('is-error');
  }
  if (dom.bootFill) {
    dom.bootFill.style.width = '100%';
    dom.bootFill.style.background = '#d55743';
  }
}

async function fetchLevelData() {
  const response = await fetch(LEVEL_URL, { cache: 'no-cache' });
  if (!response.ok) {
    throw new Error(`Не удалось загрузить ${LEVEL_URL}: HTTP ${response.status}`);
  }
  const data = await response.json();
  const validationError = validateLevelData(data);
  if (validationError) throw new Error(validationError);
  return data;
}

async function boot() {
  try {
    setBootProgress(6, 'ЧТЕНИЕ УРОВНЯ...');
    state.levelData = await fetchLevelData();
    setBootProgress(18, 'ПОСТРОЕНИЕ СЕКТОРОВ...');
    state.level = new Level(state.levelData);

    state.camera = new FlyCamera({
      position: [0, 1.65, 0],
      yaw: 0,
      pitch: 0,
      fov: 74,
    });
    state.player = new PlayerController(state.level, state.camera);

    setBootProgress(24, 'ЗАГРУЗКА ТЕКСТУР 0/8...');
    state.texturePack = await loadTexturePack(TEXTURE_PATH, (done, total, id) => {
      const percent = 24 + (done / total) * 34;
      setBootProgress(percent, `ЗАГРУЗКА ТЕКСТУР ${done}/${total} · ${id.toUpperCase()}`);
    });

    setBootProgress(58, 'ЗАГРУЗКА ПАНОРАМ 0/21...');
    state.panoramaPack = await loadPanoramaPack('data/panoramas/', (done, total, id) => {
      const percent = 58 + (done / total) * 7;
      setBootProgress(percent, `ЗАГРУЗКА ПАНОРАМ ${done}/${total} · ${String(id).toUpperCase()}`);
    });
    applyTextureAnimationDefaults(state.level, state.texturePack);

    setBootProgress(66, 'СОЗДАНИЕ WEBGL2-РЕНДЕРЕРА...');
    state.renderer = new Renderer(dom.canvas, state.texturePack, state.panoramaPack, state.level);

    setBootProgress(80, 'ИНИЦИАЛИЗАЦИЯ РЕДАКТОРОВ...');
    state.input = new Input(dom.canvas);
    state.texturePicker = new TexturePicker({
      texturePack: state.texturePack,
      panoramaPack: state.panoramaPack,
      onOpen: handleTexturePickerOpen,
      onClose: handleTexturePickerClose,
    });
    state.editor = new LevelEditor({
      canvas: dom.editorCanvas,
      level: state.level,
      camera: state.camera,
      texturePack: state.texturePack,
      panoramaPack: state.panoramaPack,
      texturePicker: state.texturePicker,
      onChanged: handleLevelChanged,
      onReset: resetLevel,
      onStatus: handleEditorStatus,
      onBeforeExport: syncPlayerToLevel,
      onMovePlayer: movePlayerToTopdown,
    });
    state.textureEditor = new TextureEditor({
      texturePack: state.texturePack,
      panoramaPack: state.panoramaPack,
      getLevel: () => state.level,
      texturePicker: state.texturePicker,
      onChange: handleTextureChanged,
      onOpen: handleTextureEditorOpen,
      onClose: handleTextureEditorClose,
    });

    bindInterface();
    resize();
    initializeMode();
    state.ready = true;
    resetHistory();
    document.body.classList.add('is-ready');
    setBootProgress(100, 'ГОТОВО');
    dom.canvas.focus({ preventScroll: true });
    requestAnimationFrame(frame);
  } catch (error) {
    showBootError(error);
  }
}

function initializeMode() {
  document.body.classList.remove('is-game', 'is-editor3d', 'is-topdown', 'is-texture-editing', 'is-locked');
  document.body.classList.add('is-game');
  state.input.setMode('game');
  state.player.syncCamera();
  updateModeUi();
  updateHud(true);
}

function bindInterface() {
  state.input.onKeyDown = handleKeyDown;
  state.input.onLockChange = (locked) => {
    document.body.classList.toggle('is-locked', locked);
  };

  dom.btnMode.addEventListener('click', toggle3DMode);
  dom.btnEditor.addEventListener('click', toggleTopdown);
  dom.btnFullscreen.addEventListener('click', toggleFullscreen);

  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', () => setTimeout(resize, 80));
  document.addEventListener('fullscreenchange', () => {
    updateFullscreenButton();
    resize();
  });
}

function handleKeyDown(event) {
  const target = event.target;
  if (target instanceof HTMLElement && (target.matches('input, select, textarea') || target.isContentEditable)) {
    return;
  }
  if (state.texturePicker?.isOpen()) return;

  const modifier = event.ctrlKey || event.metaKey;
  if (modifier && event.code === 'KeyZ') {
    event.preventDefault();
    if (event.shiftKey) redoHistory();
    else undoHistory();
    return;
  }
  if (modifier && event.code === 'KeyY') {
    event.preventDefault();
    redoHistory();
    return;
  }

  if (state.textureEditor?.isOpen()) {
    if (event.code === 'KeyT') {
      event.preventDefault();
      state.textureEditor.close({ requestLock: true });
      return;
    }
    if (event.code === 'F4') {
      event.preventDefault();
      state.textureEditor.close({ requestLock: false });
      toggle3DMode();
      return;
    }
    if (event.code === 'NumpadEnter') {
      event.preventDefault();
      state.textureEditor.close({ requestLock: false });
      toggleTopdown();
      return;
    }
    return;
  }

  if (event.code === 'NumpadEnter') {
    event.preventDefault();
    toggleTopdown();
    return;
  }

  if (event.code === 'F4') {
    event.preventDefault();
    toggle3DMode();
    return;
  }

  if (event.code === 'KeyF' && !event.ctrlKey && !event.metaKey && !event.altKey
    && state.mode !== 'editor3d') {
    event.preventDefault();
    toggleFullscreen();
    return;
  }

  if (state.mode === 'editor3d') {
    if (event.code === 'KeyF' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      applyBrush();
      return;
    }
    if (event.code === 'KeyT') {
      event.preventDefault();
      openTextureEditor();
      return;
    }
    if (event.code === 'PageUp' || event.code === 'PageDown') {
      event.preventDefault();
      const direction = event.code === 'PageUp' ? 1 : -1;
      adjustTargetHeight(direction * (event.altKey ? 0.5 / 8 : 0.5), event.altKey);
      return;
    }
  }

  if (state.mode === 'topdown') {
    state.editor.handleKeyDown(event);
  }
}

function toggleTopdown() {
  if (!state.ready) return;
  if (state.textureEditor?.isOpen()) state.textureEditor.close({ requestLock: false });
  if (state.mode === 'topdown') {
    setMode(state.returnMode, { requestPointerLock: true });
  } else {
    state.returnMode = state.mode;
    setMode('topdown', { requestPointerLock: false });
  }
}

function toggle3DMode() {
  if (!state.ready) return;
  if (state.textureEditor?.isOpen()) state.textureEditor.close({ requestLock: false });

  if (state.mode === 'game') {
    setMode('editor3d', { requestPointerLock: true });
  } else if (state.mode === 'editor3d') {
    setMode('game', { requestPointerLock: true });
  } else {
    setMode('editor3d', { requestPointerLock: true });
  }
}

function setMode(mode, { requestPointerLock = true } = {}) {
  if (!state.editor || mode === state.mode) return;
  const previousMode = state.mode;

  if (state.textureEditor?.isOpen() && mode !== 'editor3d') {
    state.textureEditor.close({ requestLock: false });
  }

  state.mode = mode;
  if (mode === 'game') {
    if (previousMode === 'editor3d') {
      state.player.placeAtCamera(state.camera);
    } else {
      state.player.revalidate();
      state.player.syncCamera();
    }
  }

  document.body.classList.remove('is-game', 'is-editor3d', 'is-topdown');
  document.body.classList.add(`is-${mode}`);
  state.editor.setActive(mode === 'topdown');

  if (mode === 'topdown') {
    state.input.setMode('topdown');
    state.input.exitLock();
    state.editor.resize();
    if (!state.editor.hasFitted) {
      state.editor.fitView();
      state.editor.hasFitted = true;
    }
  } else if (mode === 'editor3d') {
    state.input.setMode('editor3d');
    if (requestPointerLock) state.input.requestLock();
  } else {
    state.input.setMode('game');
    if (requestPointerLock) state.input.requestLock();
  }

  if (mode !== 'topdown') state.returnMode = mode;
  updateModeUi();
  updateHud(true);
  if (mode === 'editor3d') updateTargetInfo(true);
}

function updateModeUi() {
  const mode = state.mode;
  if (dom.modeBadge) {
    dom.modeBadge.textContent = mode === 'game' ? 'ИГРА' : mode === 'editor3d' ? '3D-РЕДАКТОР' : 'ПЛАН';
  }
  if (dom.btnMode) {
    dom.btnMode.innerHTML = mode === 'editor3d'
      ? 'ИГРА <kbd>F4</kbd>'
      : '3D-РЕДАКТОР <kbd>F4</kbd>';
  }
  if (dom.btnEditor) {
    dom.btnEditor.innerHTML = mode === 'topdown'
      ? 'НАЗАД В 3D <kbd>Num ↵</kbd>'
      : 'ПЛАН <kbd>Num ↵</kbd>';
  }
  if (dom.pointerHint) {
    dom.pointerHint.textContent = mode === 'editor3d'
      ? 'КЛИКНИТЕ ДЛЯ ОБЗОРА В РЕДАКТОРЕ'
      : 'КЛИКНИТЕ, ЧТОБЫ ИГРАТЬ';
  }
  if (dom.bottomHints) {
    if (mode === 'game') {
      dom.bottomHints.innerHTML = `
        <div><b>W A S D</b> — движение &nbsp; <b>ПРОБЕЛ</b> — прыжок &nbsp; <b>SHIFT</b> — бег</div>
        <div><b>МЫШЬ</b> — обзор &nbsp; <b>ESC</b> — освободить мышь</div>
        <div><span class="accent">F4</span> — 3D-редактор &nbsp; <span class="accent">NUM ENTER</span> — план &nbsp; <span class="accent">F</span> — полный экран</div>`;
    } else if (mode === 'editor3d') {
      dom.bottomHints.innerHTML = `
        <div><b>W A S D</b> — полёт &nbsp; <b>ПРОБЕЛ / C</b> — вверх / вниз &nbsp; <b>SHIFT</b> — ускорение</div>
        <div><b>T</b> — текстура под прицелом &nbsp; <b>PGUP / PGDN</b> — высота пола / потолка</div>
        <div><span class="accent">F4</span> — игра &nbsp; <span class="accent">NUM ENTER</span> — план &nbsp; <span class="accent">F</span> — полный экран</div>`;
    }
  }
  if (dom.targetInfo) {
    dom.targetInfo.classList.toggle('is-empty', !state.currentTarget);
  }
}

function handleLevelChanged(payload) {
  if (!state.renderer) return;
  if (payload?.topology !== false) {
    state.renderer.buildLevel(state.level);
  }
  updateHud(true);
  recordHistory(payload?.historyGroup || 'edit');
}

function handleEditorStatus(message, dirty) {
  if (!dom.sectorMeta || !state.level) return;
  const suffix = dirty ? ' · ИЗМЕНЕНО' : '';
  const active = state.level.sectors[state.activeSectorIndex] || state.level.sectors[0];
  dom.sectorMeta.textContent = active
    ? `${active.name.toUpperCase()} · ${message}${suffix}`
    : `${state.level.name.toUpperCase()} · ${message}${suffix}`;
}

function applyTextureAnimationDefaults(level, texturePack) {
  if (!level || !texturePack) return;
  const apply = (material) => {
    if (!material || typeof material.animated === 'boolean') return;
    material.animated = Boolean(texturePack.get(material.texture)?.animated);
  };
  apply(level.defaults.floorMaterial);
  apply(level.defaults.ceilingMaterial);
  apply(level.defaults.wallMaterial);
  for (const sector of level.sectors) {
    apply(sector.floorMaterial);
    apply(sector.ceilingMaterial);
    for (const material of sector.wallMaterials) apply(material);
    for (const material of sector.wallUpperMaterials) apply(material);
    for (const material of sector.wallLowerMaterials) apply(material);
  }
}

function handleTexturePickerOpen() {
  state.input.setMode('ui');
  state.input.exitLock();
}

function handleTexturePickerClose() {
  if (state.textureEditor?.isOpen()) {
    state.input.setMode('ui');
    return;
  }
  if (state.mode === 'game') {
    state.input.setMode('game');
    state.input.requestLock();
  } else if (state.mode === 'editor3d') {
    state.input.setMode('editor3d');
    state.input.requestLock();
  } else {
    state.input.setMode('ui');
  }
}

function handleTextureEditorOpen() {
  state.input.setMode('ui');
  state.input.exitLock();
  showToast('РЕЖИМ ТЕКСТУРЫ: T / ESC — ЗАКРЫТЬ');
}

function handleTextureEditorClose({ requestLock, brush }) {
  if (brush) {
    state.brushMaterial = brush;
    showToast('КИСТЬ ЗАПОМНЕНА · F — ПРИМЕНИТЬ');
  }
  if (requestLock && state.mode === 'editor3d') {
    state.input.setMode('editor3d');
    state.input.requestLock();
  } else if (requestLock && state.mode === 'game') {
    state.input.setMode('game');
    state.input.requestLock();
  }
  updateTargetInfo(true);
}

function handleTextureChanged() {
  if (!state.renderer) return;
  state.renderer.buildLevel(state.level);
  updateHud(true);
  recordHistory('texture-live');
}

function applyBrush() {
  if (!state.brushMaterial) {
    showToast('КИСТЬ ПУСТА: НАСТРОЙТЕ ТЕКСТУРУ ЧЕРЕЗ T И ЗАКРОЙТЕ ОКНО');
    return;
  }
  const hit = getTargetSurface();
  if (!hit?.material) {
    showToast('НЕТ ПОВЕРХНОСТИ ПОД ПРИЦЕЛОМ');
    return;
  }
  const material = hit.material;
  material.texture = state.brushMaterial.texture;
  material.scale = state.brushMaterial.scale;
  material.offsetU = state.brushMaterial.offsetU;
  material.offsetV = state.brushMaterial.offsetV;
  material.rotation = state.brushMaterial.rotation;
  material.animated = Boolean(state.brushMaterial.animated);
  state.renderer.buildLevel(state.level);
  updateHud(true);
  updateTargetInfo(true);
  recordHistory(`brush:${performance.now()}`);
  showToast('КИСТЬ ПРИМЕНЕНА');
}

function openTextureEditor() {
  if (state.mode !== 'editor3d') return;
  const hit = getTargetSurface();
  if (!hit) {
    showToast('НЕТ ПОВЕРХНОСТИ ПОД ПРИЦЕЛОМ');
    return;
  }
  state.currentTarget = hit;
  if (!state.textureEditor.openFor(hit)) {
    showToast('ЭТА ПОВЕРХНОСТЬ НЕ РЕДАКТИРУЕТСЯ');
  }
}

function getTargetSurface() {
  const direction = state.camera.getForward(CAMERA_FORWARD);
  return raycastSurface(state.level, state.camera.position, direction, 160);
}

function movePlayerToTopdown(x, z) {
  if (!state.level || !state.player) return false;
  const sectorIndex = state.level.findSectorIndexAt(x, z);
  const sector = state.level.sectors[sectorIndex];
  if (!sector) {
    showToast('ТОЧКА ВНЕ КОМНАТЫ');
    return false;
  }
  state.player.teleportEye([x, sector.floorHeight + state.player.eyeHeight, z], state.player.yaw, state.player.pitch);
  state.player.syncCamera();
  syncPlayerToLevel();
  updateHud(true);
  updateTargetInfo(true);
  recordHistory(`move-player:${performance.now()}`);
  showToast(`ИГРОК ПЕРЕНЕСЁН · ${sector.name.toUpperCase()}`);
  return true;
}

function adjustPolyhedronHeight(hit, delta, fine) {
  const sector = state.level.sectors[hit.sectorIndex];
  const solid = hit.polyhedron;
  if (!sector || !solid) return;
  if (solid.attachFloor && solid.attachCeiling) {
    showToast('ТЕЛО ПРИВЯЗАНО И К ПОЛУ, И К ПОТОЛКУ — ВЫСОТА ФИКСИРОВАНА');
    return;
  }
  const heightStep = fine ? 0.5 / 8 : 0.5;
  const direction = Math.sign(delta);
  const heights = state.level.getPolyhedronHeights(solid, sector);
  let changed = false;

  if (solid.attachFloor && !solid.attachCeiling) {
    const next = Math.max(
      heights.bottom,
      Math.min(sector.ceilingHeight, heights.top + direction * heightStep),
    );
    if (Math.abs(next - heights.top) > 1e-6) {
      solid.topHeight = next;
      changed = true;
    }
  } else if (solid.attachCeiling && !solid.attachFloor) {
    const next = Math.min(
      heights.top,
      Math.max(sector.floorHeight, heights.bottom - direction * heightStep),
    );
    if (Math.abs(next - heights.bottom) > 1e-6) {
      solid.bottomHeight = next;
      changed = true;
    }
  } else {
    const minShift = sector.floorHeight - heights.bottom;
    const maxShift = sector.ceilingHeight - heights.top;
    const shift = Math.max(minShift, Math.min(maxShift, direction * heightStep));
    if (Math.abs(shift) > 1e-6) {
      solid.bottomHeight = heights.bottom + shift;
      solid.topHeight = heights.top + shift;
      changed = true;
    }
  }

  if (!changed) {
    showToast('ТЕЛО УПИРАЕТСЯ В ГРАНИЦУ КОМНАТЫ');
    return;
  }
  state.renderer.buildLevel(state.level);
  state.editor?.refreshInspector();
  updateHud(true);
  updateTargetInfo(true);
  recordHistory(`pg:${performance.now()}`);
  const result = state.level.getPolyhedronHeights(solid, sector);
  showToast(`ТЕЛО ${solid.name.toUpperCase()} · НИЗ ${result.bottom.toFixed(2)} / ВЕРХ ${result.top.toFixed(2)}`);
}

function adjustTargetHeight(delta, fine = false) {
  if (state.mode !== 'editor3d') return;
  const hit = getTargetSurface();
  if (!hit) {
    showToast('НАВЕДИТЕСЬ НА СТЕНУ, ПОЛ, ПОТОЛОК ИЛИ ТЕЛО');
    return;
  }
  const sector = state.level.sectors[hit.sectorIndex];
  if (!sector) return;
  if (hit.surface === 'polyhedron') {
    adjustPolyhedronHeight(hit, delta, fine);
    return;
  }

  if (hit.surface === 'ceiling') {
    const next = Math.max(sector.floorHeight + 0.5, Math.min(200, sector.ceilingHeight + delta));
    if (Math.abs(next - sector.ceilingHeight) < 1e-6) return;
    sector.ceilingHeight = next;
    showToast(`ПОТОЛОК ${next.toFixed(2)} М · ${sector.name.toUpperCase()}`);
  } else {
    const next = Math.max(-200, Math.min(sector.ceilingHeight - 0.5, sector.floorHeight + delta));
    if (Math.abs(next - sector.floorHeight) < 1e-6) return;
    sector.floorHeight = next;
    showToast(`ПОЛ ${next.toFixed(2)} М · ${sector.name.toUpperCase()}`);
  }

  state.level.rebuildTopology();
  state.renderer.buildLevel(state.level);
  updateHud(true);
  updateTargetInfo(true);
  recordHistory(`pg:${performance.now()}`);
}

function updateTargetInfo(force = false) {
  if (!dom.targetInfo) return;
  if (state.mode !== 'editor3d') {
    state.currentTarget = null;
    return;
  }
  const hit = getTargetSurface();
  state.currentTarget = hit;
  dom.targetInfo.classList.toggle('is-empty', !hit);
  if (hit) {
    dom.targetInfo.innerHTML = hit.surface === 'polyhedron'
      ? `ЦЕЛЬ: <b>${describeHit(hit)}</b> · T — ТЕКСТУРА · F — КИСТЬ · PGUP/PGDN — ВЫСОТА/СДВИГ · ALT — ТОЧНО`
      : `ЦЕЛЬ: <b>${describeHit(hit)}</b> · T — ТЕКСТУРА · F — КИСТЬ · PGUP/PGDN — ВЫСОТА · ALT — ТОЧНО`;
  } else {
    dom.targetInfo.textContent = 'ЦЕЛЬ: НЕТ ПОВЕРХНОСТИ ПОД ПРИЦЕЛОМ';
  }
  if (force) dom.targetInfo.dataset.updated = String(performance.now());
}

function showToast(message) {
  if (!dom.toast) return;
  dom.toast.textContent = message;
  dom.toast.classList.add('is-visible');
  if (state.toastHandle) clearTimeout(state.toastHandle);
  state.toastHandle = window.setTimeout(() => {
    dom.toast.classList.remove('is-visible');
    state.toastHandle = 0;
  }, 1900);
}

function syncPlayerToLevel() {
  if (!state.level || !state.player) return;
  const { feet, yaw, pitch } = state.player;
  const sectorIndex = state.level.findSectorIndexAt(feet[0], feet[2]);
  state.level.player = {
    sector: sectorIndex >= 0 ? state.level.sectors[sectorIndex].id : state.level.player.sector,
    position: [feet[0], feet[1], feet[2]],
    yaw,
    pitch,
  };
}

function captureHistorySnapshot() {
  syncPlayerToLevel();
  return JSON.stringify(state.level.toJSON());
}

function resetHistory() {
  const history = state.history;
  history.current = captureHistorySnapshot();
  history.undo = [];
  history.redo = [];
  history.lastGroup = null;
  history.lastTime = 0;
  history.restoring = false;
}

function recordHistory(group = 'edit', coalesceMs = 600) {
  const history = state.history;
  if (!state.ready || history.restoring || !state.level) return;
  const snapshot = captureHistorySnapshot();
  if (history.current === null) {
    history.current = snapshot;
    return;
  }
  if (snapshot === history.current) return;
  const now = performance.now();
  const sameGroup = group && history.lastGroup === group
    && now - history.lastTime <= coalesceMs;
  if (!sameGroup) {
    history.undo.push(history.current);
    if (history.undo.length > 60) history.undo.shift();
  }
  history.current = snapshot;
  history.redo = [];
  history.lastGroup = group;
  history.lastTime = now;
}

function restoreHistorySnapshot(snapshot, message) {
  const history = state.history;
  history.restoring = true;
  try {
    installLevelData(JSON.parse(snapshot));
    history.current = captureHistorySnapshot();
    history.lastGroup = null;
    history.lastTime = 0;
    showToast(message);
  } finally {
    history.restoring = false;
  }
}

function undoHistory() {
  const history = state.history;
  if (history.restoring || history.undo.length === 0) {
    showToast('НЕЧЕГО ОТМЕНЯТЬ');
    return;
  }
  const snapshot = history.undo.pop();
  history.redo.push(history.current);
  if (history.redo.length > 60) history.redo.shift();
  restoreHistorySnapshot(snapshot, 'ДЕЙСТВИЕ ОТМЕНЕНО');
}

function redoHistory() {
  const history = state.history;
  if (history.restoring || history.redo.length === 0) {
    showToast('НЕЧЕГО ВОЗВРАЩАТЬ');
    return;
  }
  const snapshot = history.redo.pop();
  history.undo.push(history.current);
  if (history.undo.length > 60) history.undo.shift();
  restoreHistorySnapshot(snapshot, 'ДЕЙСТВИЕ ВОЗВРАЩЕНО');
}

function installLevelData(data) {
  if (state.textureEditor?.isOpen()) state.textureEditor.close({ requestLock: false });
  state.levelData = data;
  state.level = new Level(data);
  applyTextureAnimationDefaults(state.level, state.texturePack);
  state.editor.setLevel(state.level);
  state.player = new PlayerController(state.level, state.camera);
  state.renderer.buildLevel(state.level);
  state.activeSectorIndex = 0;
  if (state.mode === 'game' || state.mode === 'topdown') state.player.syncCamera();
  updateHud(true);
  updateTargetInfo(true);
  return state.level;
}

async function resetLevel() {
  try {
    const data = await fetchLevelData();
    installLevelData(data);
    resetHistory();
    state.editor.markSaved();
  } catch (error) {
    console.error(error);
    state.editor?.setStatus(`ОШИБКА ПЕРЕЗАГРУЗКИ: ${error.message}`, false);
  }
}

function isFullscreen() {
  return Boolean(document.fullscreenElement);
}

async function toggleFullscreen() {
  try {
    if (isFullscreen()) {
      await document.exitFullscreen();
    } else {
      await document.documentElement.requestFullscreen();
    }
  } catch (error) {
    console.warn('Fullscreen недоступен:', error);
  }
  updateFullscreenButton();
}

function updateFullscreenButton() {
  dom.btnFullscreen.innerHTML = isFullscreen()
    ? 'В ОКНО <kbd>F</kbd>'
    : 'ПОЛНЫЙ ЭКРАН <kbd>F</kbd>';
}

function resize() {
  if (!state.renderer) return;
  const width = Math.max(1, window.innerWidth);
  const height = Math.max(1, window.innerHeight);
  const pixelRatio = Math.min(2, window.devicePixelRatio || 1);
  state.renderer.resize(width, height, pixelRatio);
  state.editor?.resize();
}

function updateHud(force = false) {
  if (!state.level) return;
  const camera = state.camera;
  const currentIndex = state.level.findSectorIndexAt(camera.position[0], camera.position[2]);
  state.activeSectorIndex = currentIndex >= 0
    ? currentIndex
    : state.level.findNearestSectorIndex(camera.position[0], camera.position[2]);
  const sector = state.level.sectors[state.activeSectorIndex] || state.level.sectors[0];

  dom.sectorName.textContent = state.level.name;
  if (!sector) {
    dom.sectorMeta.textContent = `УРОВЕНЬ ПУСТ · 0 СЕКТ. · 0 ПОРТАЛОВ`;
  } else {
    const portalLabel = state.level.portals.length === 1 ? '1 ПОРТАЛ' : `${state.level.portals.length} ПОРТАЛОВ`;
    dom.sectorMeta.textContent = `${sector.name.toUpperCase()} · ПОЛ ${sector.floorHeight.toFixed(2)} / ПОТ ${sector.ceilingHeight.toFixed(2)} · ${state.level.sectors.length} СЕКТ. · ${portalLabel}`;
  }
  dom.playerPos.textContent = `X ${camera.position[0].toFixed(2)}  Y ${camera.position[1].toFixed(2)}  Z ${camera.position[2].toFixed(2)}`;
  if (force) updateFullscreenButton();
}

function updatePerformance(dt) {
  state.frameCount += 1;
  state.fpsTimer += dt;
  if (state.fpsTimer >= 0.35) {
    state.fps = Math.round(state.frameCount / state.fpsTimer);
    state.frameCount = 0;
    state.fpsTimer = 0;
    dom.fps.textContent = String(state.fps);
    const stats = state.renderer.getStats();
    dom.drawCalls.textContent = String(stats.sceneDraws);
    dom.triangleCount.textContent = String(stats.triangles);
    dom.sectorDraws.textContent = String(stats.sectors);
    dom.portalDraws.textContent = String(stats.portals);
    dom.culledPortals.textContent = String(stats.culledPortals);
    dom.queryDraws.textContent = String(stats.portalQueries);
    dom.playerPos.textContent = `X ${state.camera.position[0].toFixed(2)}  Y ${state.camera.position[1].toFixed(2)}  Z ${state.camera.position[2].toFixed(2)}`;
  }
}

function frame(timestamp) {
  if (!state.ready) return;
  if (!state.lastFrame) state.lastFrame = timestamp;
  const dt = Math.min(0.05, Math.max(0.0001, (timestamp - state.lastFrame) / 1000));
  state.lastFrame = timestamp;
  state.time += dt;

  if (state.mode === 'game') {
    state.player.update(dt, state.input);
    const currentIndex = state.level.findSectorIndexAt(
      state.camera.position[0],
      state.camera.position[2],
    );
    if (currentIndex >= 0) state.activeSectorIndex = currentIndex;
    state.renderer.render(state.camera, state.level, state.activeSectorIndex, state.time);
    updatePerformance(dt);
  } else if (state.mode === 'editor3d') {
    if (!state.textureEditor.isOpen()) {
      state.camera.update(dt, state.input, true);
      state.targetTimer += dt;
      if (state.targetTimer >= 0.12) {
        state.targetTimer = 0;
        updateTargetInfo();
      }
    }
    const currentIndex = state.level.findSectorIndexAt(
      state.camera.position[0],
      state.camera.position[2],
    );
    if (currentIndex >= 0) state.activeSectorIndex = currentIndex;
    state.renderer.render(state.camera, state.level, state.activeSectorIndex, state.time);
    updatePerformance(dt);
  } else {
    state.editor.update();
  }

  state.hudTimer += dt;
  if (state.hudTimer >= 0.8) {
    state.hudTimer = 0;
    updateHud();
  }

  requestAnimationFrame(frame);
}

window.addEventListener('error', (event) => {
  if (!state.ready) showBootError(event.error || new Error(event.message));
});
window.addEventListener('unhandledrejection', (event) => {
  if (!state.ready) showBootError(event.reason instanceof Error ? event.reason : new Error(String(event.reason)));
});

window.__HUAREV__ = {
  get level() { return state.level; },
  get camera() { return state.camera; },
  get player() { return state.player; },
  get renderer() { return state.renderer; },
  get editor() { return state.editor; },
  get textureEditor() { return state.textureEditor; },
  get texturePicker() { return state.texturePicker; },
  get texturePack() { return state.texturePack; },
  get panoramaPack() { return state.panoramaPack; },
  get brushMaterial() { return state.brushMaterial; },
  get mode() { return state.mode; },
  get history() { return state.history; },
  get returnMode() { return state.returnMode; },
  get ready() { return state.ready; },
  get stats() { return state.renderer?.getStats() || null; },
  get target() { return state.currentTarget; },
  setMode,
  loadLevelData: installLevelData,
  toggle3DMode,
  toggleTopdown,
  openTextureEditor,
  adjustTargetHeight,
  resize,
  toggleFullscreen,
  undo: undoHistory,
  redo: redoHistory,
  applyBrush,
  movePlayerToTopdown,
};

boot();
