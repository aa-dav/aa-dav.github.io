import { FlyCamera } from './camera.js';
import { LevelEditor } from './editor.js';
import { EnemyManager } from './enemies.js';
import { Input } from './input.js';
import { ENEMY_TYPES, Level, validateLevelData } from './level.js';
import { PlayerController } from './player.js';
import { describeHit, raycastEmitters, raycastEnemies, raycastSurface } from './raycast.js';
import { Renderer } from './renderer.js';
import { loadTexturePack } from './textures.js';
import { loadPanoramaPack } from './panoramas.js';
import { loadSoundPack } from './sounds.js';
import { TexturePicker } from './texture-picker.js';
import { TextureEditor } from './texture-editor.js';
import { SectionEditor } from './section-editor.js';

const LEVELS_PATH = 'data/levels/';
const LEVEL_INDEX_URL = `${LEVELS_PATH}index.json`;
const TEXTURE_PATH = 'data/textures/';
const SOUND_PATH = 'data/sounds/';
const CAMERA_FORWARD = new Float32Array(3);
const LEVEL_TITLE_COLLATOR = new Intl.Collator('ru', { numeric: true, sensitivity: 'base' });
const LEVEL_MENU_ROW_HEIGHT = 52;
const LEVEL_MENU_ITEM_HEIGHT = 46;
const LEVEL_MENU_OVERSCAN = 6;

// Used only while the level menu is open. The real level is loaded after the
// user picks a file, so a broken level can never prevent the menu from booting.
const MENU_LEVEL_DATA = {
  format: 'huarev-level',
  version: 2,
  name: 'ГЛАВНОЕ МЕНЮ',
  description: 'Служебная комната за главным меню.',
  defaults: {
    floorHeight: 0,
    ceilingHeight: 4,
    floorMaterial: { texture: 'asphalt' },
    ceilingMaterial: { texture: 'concrete' },
    wallMaterial: { texture: 'brick_red' },
  },
  sectors: [{
    id: 'menu-sector',
    name: 'МЕНЮ',
    floorHeight: 0,
    ceilingHeight: 4,
    polygon: [[-4, -4], [4, -4], [4, 4], [-4, 4]],
  }],
  player: {
    sector: 'menu-sector',
    position: [0, 0, 0],
    yaw: 0,
    pitch: 0,
  },
};

const dom = {
  canvas: document.getElementById('game'),
  editorCanvas: document.getElementById('editor-canvas'),
  boot: document.getElementById('boot'),
  bootFill: document.getElementById('boot-fill'),
  bootStatus: document.getElementById('boot-status'),
  levelMenu: document.getElementById('level-menu'),
  levelMenuList: document.getElementById('level-menu-list'),
  levelMenuSearch: document.getElementById('level-menu-search'),
  levelMenuCount: document.getElementById('level-menu-count'),
  levelMenuNote: document.getElementById('level-menu-note'),
  levelMenuRetry: document.getElementById('level-menu-retry'),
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
  healthValue: document.getElementById('health-value'),
  healthFill: document.getElementById('health-fill'),
  enemyStatus: document.getElementById('enemy-status'),
  damageFlash: document.getElementById('damage-flash'),
  deathOverlay: document.getElementById('death-overlay'),
};

const state = {
  levelData: null,
  levelUrl: null,
  levelTitle: null,
  levelEntries: [],
  levelFiltered: [],
  levelMenuFrame: 0,
  levelLoading: false,
  level: null,
  camera: null,
  player: null,
  enemyManager: null,
  deathTimer: 0,
  renderer: null,
  editor: null,
  sectionEditor: null,
  textureEditor: null,
  texturePicker: null,
  input: null,
  texturePack: null,
  panoramaPack: null,
  soundPack: null,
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

async function fetchLevelData(url) {
  if (!url) throw new Error('Уровень не выбран.');
  const response = await fetch(url, { cache: 'no-cache' });
  if (!response.ok) {
    throw new Error(`Не удалось загрузить ${url}: HTTP ${response.status}`);
  }
  const data = await response.json();
  const validationError = validateLevelData(data);
  if (validationError) throw new Error(validationError);
  return data;
}

function levelUrlForFile(file) {
  return LEVELS_PATH + String(file).split('/').map((part) => encodeURIComponent(part)).join('/');
}

function levelTitleFromFile(file) {
  const name = String(file).split('/').pop() || String(file);
  return name.replace(/\.json$/i, '').trim() || name;
}

async function fetchLevelIndex() {
  const response = await fetch(LEVEL_INDEX_URL, { cache: 'no-cache' });
  if (!response.ok) {
    throw new Error(`Не удалось загрузить ${LEVEL_INDEX_URL}: HTTP ${response.status}`);
  }
  const data = await response.json();
  const source = Array.isArray(data) ? data : data?.levels;
  if (!Array.isArray(source)) {
    throw new Error('Файл index.json не содержит массив levels.');
  }

  const entries = [];
  const seen = new Set();
  for (const item of source) {
    let file = null;
    let title = null;
    if (typeof item === 'string') {
      file = item.trim();
    } else if (item && typeof item === 'object' && typeof item.file === 'string') {
      file = item.file.trim();
      if (typeof item.title === 'string' && item.title.trim()) title = item.title.trim();
    }
    if (!file) continue;
    const key = file.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({ file, title: title || levelTitleFromFile(file) });
  }

  entries.sort((a, b) => LEVEL_TITLE_COLLATOR.compare(a.title, b.title));
  return entries;
}

function setLevelMenuNote(text, error = false) {
  if (!dom.levelMenuNote) return;
  dom.levelMenuNote.textContent = text || '';
  dom.levelMenuNote.classList.toggle('is-error', Boolean(error));
}

function createLevelMenuItem(entry, index) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'level-menu-item';
  button.dataset.file = entry.file;
  button.style.top = `${index * LEVEL_MENU_ROW_HEIGHT}px`;
  button.style.height = `${LEVEL_MENU_ITEM_HEIGHT}px`;
  const title = document.createElement('span');
  title.className = 'level-menu-item-title';
  title.textContent = entry.title;
  const meta = document.createElement('span');
  meta.className = 'level-menu-item-meta';
  meta.textContent = entry.file;
  button.append(title, meta);
  button.addEventListener('click', () => chooseLevel(entry));
  return button;
}

// Only the visible slice of the list is in the DOM, so ten thousand levels
// scroll as smoothly as ten.
function renderLevelMenuWindow() {
  const spacer = dom.levelMenuList?.querySelector('.level-menu-virtual');
  if (!spacer) return;
  const entries = state.levelFiltered;
  const scrollTop = dom.levelMenuList.scrollTop;
  const viewport = dom.levelMenuList.clientHeight || 240;
  const total = entries.length;
  const start = Math.max(0, Math.floor(scrollTop / LEVEL_MENU_ROW_HEIGHT) - LEVEL_MENU_OVERSCAN);
  const end = Math.min(total, Math.ceil((scrollTop + viewport) / LEVEL_MENU_ROW_HEIGHT) + LEVEL_MENU_OVERSCAN);

  for (const node of [...spacer.querySelectorAll('.level-menu-item')]) node.remove();
  const fragment = document.createDocumentFragment();
  for (let index = start; index < end; index++) {
    fragment.append(createLevelMenuItem(entries[index], index));
  }
  spacer.append(fragment);
}

function scheduleLevelMenuWindow() {
  if (state.levelMenuFrame) return;
  state.levelMenuFrame = requestAnimationFrame(() => {
    state.levelMenuFrame = 0;
    renderLevelMenuWindow();
  });
}

function renderLevelMenu(entries) {
  if (!dom.levelMenuList) return;
  const query = dom.levelMenuSearch.value.trim().toLocaleLowerCase('ru');
  const filtered = query
    ? entries.filter((entry) => (
      entry.title.toLocaleLowerCase('ru').includes(query)
      || entry.file.toLocaleLowerCase('ru').includes(query)
    ))
    : entries;

  state.levelFiltered = filtered;
  dom.levelMenuCount.textContent = query
    ? `${filtered.length} / ${entries.length}`
    : String(entries.length);

  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'level-menu-empty';
    empty.textContent = query
      ? 'НИЧЕГО НЕ НАЙДЕНО'
      : 'В ПАПКЕ data/levels ПОКА НЕТ УРОВНЕЙ.\nДОБАВЬТЕ JSON-ФАЙЛЫ И ЗАПУСТИТЕ:\nnode tools/generate-levels-index.mjs';
    dom.levelMenuList.replaceChildren(empty);
    return;
  }

  const spacer = document.createElement('div');
  spacer.className = 'level-menu-virtual';
  spacer.style.height = `${filtered.length * LEVEL_MENU_ROW_HEIGHT}px`;
  dom.levelMenuList.replaceChildren(spacer);
  dom.levelMenuList.scrollTop = 0;
  renderLevelMenuWindow();
}

async function openLevelMenu() {
  if (!dom.levelMenu) return;
  document.body.classList.add('is-menu');
  dom.levelMenu.setAttribute('aria-hidden', 'false');
  dom.levelMenuRetry.hidden = true;
  dom.levelMenuSearch.value = '';
  setLevelMenuNote('');

  if (state.levelEntries.length > 0) {
    renderLevelMenu(state.levelEntries);
  } else {
    state.levelFiltered = [];
    dom.levelMenuList.replaceChildren();
    dom.levelMenuCount.textContent = '0';
    setLevelMenuNote('ЗАГРУЗКА СПИСКА УРОВНЕЙ...');
  }

  const hadCache = state.levelEntries.length > 0;
  dom.levelMenu.classList.add('is-loading');
  try {
    const entries = await fetchLevelIndex();
    state.levelEntries = entries;
    renderLevelMenu(entries);
    setLevelMenuNote('');
  } catch (error) {
    console.error(error);
    if (hadCache) {
      setLevelMenuNote(`СПИСОК НЕ ОБНОВЛЁН: ${error.message}`, true);
    } else {
      dom.levelMenuList.replaceChildren();
      dom.levelMenuCount.textContent = '0';
      const empty = document.createElement('div');
      empty.className = 'level-menu-empty';
      empty.textContent = 'НЕ УДАЛОСЬ ЗАГРУЗИТЬ СПИСОК УРОВНЕЙ';
      dom.levelMenuList.append(empty);
      setLevelMenuNote(error.message, true);
      dom.levelMenuRetry.hidden = false;
    }
  } finally {
    dom.levelMenu.classList.remove('is-loading');
    if (document.body.classList.contains('is-menu')) {
      dom.levelMenuSearch.focus({ preventScroll: true });
    }
  }
}

function closeLevelMenu() {
  if (!dom.levelMenu) return;
  document.body.classList.remove('is-menu');
  dom.levelMenu.setAttribute('aria-hidden', 'true');
  dom.levelMenu.classList.remove('is-loading');
  dom.levelMenuSearch.value = '';
  setLevelMenuNote('');
  state.levelLoading = false;
  state.lastFrame = 0;
  dom.canvas.focus({ preventScroll: true });
}

async function loadLevelFile(file, title = null) {
  const url = levelUrlForFile(file);
  const data = await fetchLevelData(url);
  state.levelUrl = url;
  state.levelTitle = title || levelTitleFromFile(file);
  installLevelData(data);
  resetHistory();
  state.editor.markSaved();
  initializeMode();
  resize();
  dom.canvas.focus({ preventScroll: true });
  return state.level;
}

async function chooseLevel(entry) {
  if (!entry || state.levelLoading) return;
  state.levelLoading = true;
  dom.levelMenu.classList.add('is-loading');
  setLevelMenuNote(`ЗАГРУЗКА «${entry.title}»...`);
  try {
    await loadLevelFile(entry.file, entry.title);
    closeLevelMenu();
  } catch (error) {
    console.error(error);
    setLevelMenuNote(`ОШИБКА ЗАГРУЗКИ «${entry.title}»: ${error.message}`, true);
  } finally {
    state.levelLoading = false;
    dom.levelMenu.classList.remove('is-loading');
  }
}

async function boot() {
  try {
    setBootProgress(6, 'ЗАГРУЗКА ТЕКСТУР 0/8...');
    state.texturePack = await loadTexturePack(TEXTURE_PATH, (done, total, id) => {
      const percent = 6 + (done / total) * 40;
      setBootProgress(percent, `ЗАГРУЗКА ТЕКСТУР ${done}/${total} · ${id.toUpperCase()}`);
    });

    setBootProgress(46, 'ЗАГРУЗКА ПАНОРАМ 0/21...');
    state.panoramaPack = await loadPanoramaPack('data/panoramas/', (done, total, id) => {
      const percent = 46 + (done / total) * 12;
      setBootProgress(percent, `ЗАГРУЗКА ПАНОРАМ ${done}/${total} · ${String(id).toUpperCase()}`);
    });

    setBootProgress(58, 'ЗАГРУЗКА ЗВУКОВ 0/12...');
    try {
      state.soundPack = await loadSoundPack(SOUND_PATH, (done, total, id) => {
        const percent = 58 + (done / total) * 4;
        setBootProgress(percent, `ЗАГРУЗКА ЗВУКОВ ${done}/${total} · ${String(id).toUpperCase()}`);
      });
    } catch (error) {
      // A missing or undecodable sound pack must not block the level editor.
      console.error('Звуковой пак не загружен:', error);
      state.soundPack = null;
    }

    setBootProgress(62, 'ПОДГОТОВКА ГЛАВНОГО МЕНЮ...');
    state.levelData = MENU_LEVEL_DATA;
    state.level = new Level(MENU_LEVEL_DATA);
    applyTextureAnimationDefaults(state.level, state.texturePack);

    state.camera = new FlyCamera({
      position: [0, 1.65, 0],
      yaw: 0,
      pitch: 0,
      fov: 74,
    });
    state.player = new PlayerController(state.level, state.camera);
    state.player.onSound = handlePlayerSound;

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
    state.sectionEditor = new SectionEditor({
      onChange: handleProfileSectionChanged,
      onOpen: handleSectionEditorOpen,
      onClose: handleSectionEditorClose,
    });
    state.editor = new LevelEditor({
      canvas: dom.editorCanvas,
      level: state.level,
      camera: state.camera,
      texturePack: state.texturePack,
      panoramaPack: state.panoramaPack,
      texturePicker: state.texturePicker,
      sounds: state.soundPack?.getSounds() || [],
      sectionEditor: state.sectionEditor,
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
    openLevelMenu();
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
  dom.levelMenuSearch.addEventListener('input', () => renderLevelMenu(state.levelEntries));
  dom.levelMenuList.addEventListener('scroll', scheduleLevelMenuWindow, { passive: true });
  window.addEventListener('resize', scheduleLevelMenuWindow);
  dom.levelMenuRetry.addEventListener('click', () => openLevelMenu());

  // Browsers start the audio context suspended; the first gesture unlocks it.
  window.addEventListener('pointerdown', () => state.soundPack?.resume(), { passive: true });
  window.addEventListener('keydown', () => state.soundPack?.resume(), { passive: true });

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
  if (document.body.classList.contains('is-menu')) return;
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
    if (previousMode !== 'game') {
      state.player.resetHealth();
      state.enemyManager?.reset();
      state.deathTimer = 0;
    }
    if (previousMode === 'editor3d') {
      state.player.placeAtCamera(state.camera);
    } else {
      state.player.revalidate();
      state.player.syncCamera();
    }
  }

  document.body.classList.remove('is-game', 'is-editor3d', 'is-topdown');
  document.body.classList.add(`is-${mode}`);
  if (state.renderer) state.renderer.showEmitters = mode === 'editor3d';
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
        <div><b>ЛКМ</b> — удар &nbsp; <b>МЫШЬ</b> — обзор &nbsp; <b>ESC</b> — освободить мышь</div>
        <div><span class="accent">F4</span> — 3D-редактор &nbsp; <span class="accent">NUM ENTER</span> — план &nbsp; <span class="accent">F</span> — полный экран</div>`;
    } else if (mode === 'editor3d') {
      dom.bottomHints.innerHTML = `
        <div><b>W A S D</b> — полёт &nbsp; <b>ПРОБЕЛ / C</b> — вверх / вниз &nbsp; <b>SHIFT</b> — ускорение</div>
        <div><b>T</b> — текстура под прицелом &nbsp; <b>PGUP / PGDN</b> — высота пола / потолка / врага</div>
        <div><span class="accent">F4</span> — игра &nbsp; <span class="accent">NUM ENTER</span> — план &nbsp; <span class="accent">F</span> — полный экран</div>`;
    }
  }
  if (dom.targetInfo) {
    dom.targetInfo.classList.toggle('is-empty', !state.currentTarget);
  }
}

function handleLevelChanged(payload) {
  if (!state.renderer) return;
  if (state.soundPack) state.soundPack.syncEmitters(state.level.emitters);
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

function handlePlayerSound(kind, details = {}) {
  const pack = state.soundPack;
  if (!pack || state.mode !== 'game') return;
  const water = Boolean(details.water);
  const volume = Number.isFinite(details.volume) ? details.volume : 1;
  if (kind === 'footstep') {
    pack.play(water ? 'footstep_water' : 'footstep_solid', {
      volume: volume * 0.85,
      rate: 0.94 + Math.random() * 0.12,
    });
  } else if (kind === 'jump') {
    pack.play(water ? 'jump_water' : 'jump', { volume });
  } else if (kind === 'land') {
    pack.play(water ? 'land_water' : 'land', {
      volume: volume * 0.9,
      rate: 0.97 + Math.random() * 0.06,
    });
  } else if (kind === 'hurt') {
    pack.play('player_hurt', {
      volume: volume * 0.9,
      rate: 0.95 + Math.random() * 0.08,
    });
  } else if (kind === 'death') {
    pack.play('player_death', { volume: 1, rate: 1 });
  }
}

function handleEnemySound(kind, details = {}) {
  const pack = state.soundPack;
  if (!pack || state.mode !== 'game') return;
  const volume = Number.isFinite(details.volume) ? details.volume : 1;
  const rate = Number.isFinite(details.rate) ? details.rate : 1;
  pack.play(kind, { volume, rate });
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

function handleSectionEditorOpen() {
  state.input.setMode('ui');
  state.input.exitLock();
  showToast('РЕДАКТОР ТОРЦА: ТЯНИТЕ ТОЧКИ · ДВОЙНОЙ КЛИК ПО ГРАНИ — ВСТАВИТЬ · ESC — ЗАКРЫТЬ');
}

function handleSectionEditorClose() {
  if (state.mode === 'topdown') state.input.setMode('topdown');
  else if (state.mode === 'editor3d') state.input.setMode('editor3d');
  else state.input.setMode('game');
  updateHud(true);
}

function handleProfileSectionChanged() {
  if (!state.editor) return;
  state.editor.refreshSolidInspector();
  state.editor.markModified('СЕЧЕНИЕ ПРОФИЛЯ ИЗМЕНЕНО', 'profile-section');
}

function handleTextureEditorOpen() {  state.input.setMode('ui');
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
  const hit = getTargetHit();
  if (hit?.kind === 'emitter') {
    showToast('У ИЗЛУЧАТЕЛЯ ЗВУКА НЕТ ТЕКСТУРЫ');
    return;
  }
  if (hit?.kind === 'enemy') {
    showToast('У ВРАГА НЕТ ТЕКСТУРЫ');
    return;
  }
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
  const hit = getTargetHit();
  if (hit?.kind === 'emitter') {
    showToast('У ИЗЛУЧАТЕЛЯ ЗВУКА НЕТ ТЕКСТУРЫ');
    return;
  }
  if (hit?.kind === 'enemy') {
    showToast('У ВРАГА НЕТ ТЕКСТУРЫ');
    return;
  }
  if (!hit) {
    showToast('НЕТ ПОВЕРХНОСТИ ПОД ПРИЦЕЛОМ');
    return;
  }
  state.currentTarget = hit;
  if (!state.textureEditor.openFor(hit)) {
    showToast('ЭТА ПОВЕРХНОСТЬ НЕ РЕДАКТИРУЕТСЯ');
  }
}

/** Nearest editor target: an enemy, a sound-emitter cube or a surface. */
function getTargetHit() {
  const direction = state.camera.getForward(CAMERA_FORWARD);
  const origin = state.camera.position;
  const surface = raycastSurface(state.level, origin, direction, 160);
  let best = surface;
  const consider = (hit, tolerance = 0.08) => {
    if (hit && (!best || hit.distance < best.distance - tolerance)) best = hit;
  };
  consider(raycastEmitters(state.level, origin, direction, 160));
  consider(raycastEnemies(state.level, origin, direction, 160));
  return best;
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
  if (solid.type === 'profile' && solid.endA && solid.endB) {
    adjustProfileHeight(solid, sector, delta, fine);
    return;
  }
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

function adjustProfileHeight(solid, sector, delta, fine) {
  const step = fine ? 0.5 / 8 : 0.5;
  const direction = Math.sign(delta);
  const floor = sector.floorHeight;
  const ceiling = sector.ceilingHeight;
  const clampValue = (value, min, max) => Math.max(min, Math.min(max, value));
  const endA = solid.endA;
  const endB = solid.endB;
  const both = (end) => end.attachFloor && end.attachCeiling;
  const none = (end) => !end.attachFloor && !end.attachCeiling;
  const single = (end) => end.attachFloor !== end.attachCeiling;
  const before = JSON.stringify([endA, endB]);

  const shiftEnd = (end) => {
    const height = end.topHeight - end.bottomHeight;
    const bottom = clampValue(end.bottomHeight + direction * step, floor, Math.max(floor, ceiling - height));
    end.bottomHeight = bottom;
    end.topHeight = bottom + height;
  };

  const moveSingleEnd = (end) => {
    if (end.attachFloor) {
      end.bottomHeight = floor;
      end.topHeight = clampValue(end.topHeight + direction * step, floor, ceiling);
    } else {
      end.topHeight = ceiling;
      end.bottomHeight = clampValue(end.bottomHeight + direction * step, floor, ceiling);
    }
    if (end.topHeight < end.bottomHeight) end.topHeight = end.bottomHeight;
  };

  const applyHeight = (end, height) => {
    if (end.attachFloor) {
      end.bottomHeight = floor;
      end.topHeight = clampValue(floor + height, floor, ceiling);
    } else if (end.attachCeiling) {
      end.topHeight = ceiling;
      end.bottomHeight = clampValue(ceiling - height, floor, ceiling);
    }
  };

  if (both(endA) || both(endB)) {
    if (both(endA) && both(endB)) {
      showToast('ОБА КОНЦА ПРОФИЛЯ ПРИВЯЗАНЫ К ПОЛУ И ПОТОЛКУ — ИЗМЕНЕНИЕ НЕВОЗМОЖНО');
      return;
    }
    const other = both(endA) ? endB : endA;
    if (none(other)) {
      shiftEnd(other);
    } else if (single(other)) {
      moveSingleEnd(other);
    } else {
      showToast('К ТАКОЙ КОНФИГУРАЦИИ ПРОФИЛЯ ОПЕРАЦИЯ НЕПРИМЕНИМА');
      return;
    }
  } else if (none(endA) && none(endB)) {
    shiftEnd(endA);
    shiftEnd(endB);
  } else if (none(endA) && single(endB)) {
    shiftEnd(endA);
  } else if (single(endA) && none(endB)) {
    shiftEnd(endB);
  } else if (single(endA) && single(endB)) {
    const ends = state.level.getProfileEnds(solid, sector);
    const torHeight = ends.a.top - ends.a.bottom;
    const nextHeight = clampValue(
      torHeight + direction * step,
      0.1,
      Math.max(0.1, ceiling - floor),
    );
    applyHeight(endA, nextHeight);
    applyHeight(endB, nextHeight);
  } else {
    showToast('К ТАКОЙ КОНФИГУРАЦИИ ПРОФИЛЯ ОПЕРАЦИЯ НЕПРИМЕНИМА');
    return;
  }

  if (JSON.stringify([endA, endB]) === before) {
    showToast('ПРОФИЛЬ УПИРАЕТСЯ В ГРАНИЦУ КОМНАТЫ');
    return;
  }
  state.renderer.buildLevel(state.level);
  state.editor?.refreshSolidInspector();
  updateHud(true);
  updateTargetInfo(true);
  recordHistory(`pg:${performance.now()}`);
  const ends = state.level.getProfileEnds(solid, sector);
  showToast(
    `ПРОФИЛЬ ${solid.name.toUpperCase()} · ТОРЕЦ ${ends.a.bottom.toFixed(2)}–${ends.a.top.toFixed(2)} · `
    + `АНТИТОРЕЦ ${ends.b.bottom.toFixed(2)}–${ends.b.top.toFixed(2)}`,
  );
}

function adjustTargetHeight(delta, fine = false) {
  if (state.mode !== 'editor3d') return;
  const hit = getTargetHit();
  if (!hit) {
    showToast('НАВЕДИТЕСЬ НА СТЕНУ, ПОЛ, ПОТОЛОК, ТЕЛО, ИЗЛУЧАТЕЛЬ ИЛИ ВРАГА');
    return;
  }
  if (hit.kind === 'emitter') {
    adjustEmitterHeight(hit.emitter, delta, fine);
    return;
  }
  if (hit.kind === 'enemy') {
    adjustEnemyHeight(hit.enemy, delta, fine);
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

function adjustEmitterHeight(emitter, delta, fine = false) {
  const step = fine ? 0.5 / 8 : 0.5;
  const sectorIndex = state.level.findSectorIndexAt(emitter.x, emitter.z);
  const sector = state.level.sectors[sectorIndex];
  const min = sector ? sector.floorHeight + 0.05 : -200;
  const max = sector ? sector.ceilingHeight - 0.05 : 400;
  const next = Math.max(min, Math.min(max, emitter.y + Math.sign(delta) * step));
  if (Math.abs(next - emitter.y) < 1e-6) {
    showToast('ИЗЛУЧАТЕЛЬ УПИРАЕТСЯ В ПОЛ ИЛИ ПОТОЛОК');
    return;
  }
  emitter.y = Math.round(next * 1000) / 1000;
  state.editor?.refreshEmitterInspector();
  updateTargetInfo(true);
  recordHistory(`emitter-height:${emitter.id}`);
  showToast(`ИЗЛУЧАТЕЛЬ ${emitter.name.toUpperCase()} · ВЫСОТА ${emitter.y.toFixed(2)} М`);
}

function adjustEnemyHeight(enemy, delta, fine = false) {
  const sectorIndex = state.level.findSectorIndexAt(enemy.x, enemy.z);
  const sector = state.level.sectors[sectorIndex];
  if (!sector) return;
  const step = fine ? 0.5 / 8 : 0.25;
  const min = sector.floorHeight;
  const max = Math.max(min, sector.ceilingHeight - enemy.height);
  const next = Math.max(min, Math.min(max, enemy.y + Math.sign(delta) * step));
  if (Math.abs(next - enemy.y) < 1e-6) {
    showToast('ВРАГ УПИРАЕТСЯ В ПОЛ ИЛИ ПОТОЛОК');
    return;
  }
  enemy.y = Math.round(next * 1000) / 1000;
  state.editor?.refreshEnemyInspector();
  updateTargetInfo(true);
  recordHistory(`enemy-height:${enemy.id}`);
  showToast(`ВРАГ ${enemy.name.toUpperCase()} · ВЫСОТА ${enemy.y.toFixed(2)} М`);
}

function updateTargetInfo(force = false) {
  if (!dom.targetInfo) return;
  if (state.mode !== 'editor3d') {
    state.currentTarget = null;
    return;
  }
  const hit = getTargetHit();
  state.currentTarget = hit;
  dom.targetInfo.classList.toggle('is-empty', !hit);
  if (hit?.kind === 'emitter') {
    const emitter = hit.emitter;
    const soundLabel = state.soundPack?.labelFor(emitter.sound) || emitter.sound;
    dom.targetInfo.innerHTML = `ЦЕЛЬ: <b>ИЗЛУЧАТЕЛЬ «${emitter.name.toUpperCase()}»</b> · ${soundLabel.toUpperCase()} · Y ${emitter.y.toFixed(2)} М · PGUP/PGDN — ВЫСОТА · ALT — ТОЧНО`;
  } else if (hit?.kind === 'enemy') {
    const enemy = hit.enemy;
    const typeLabel = ENEMY_TYPES[enemy.type]?.label || enemy.type;
    dom.targetInfo.innerHTML = `ЦЕЛЬ: <b>ВРАГ «${enemy.name.toUpperCase()}»</b> · ${typeLabel.toUpperCase()} · HP ${Math.round(enemy.health)} · УРОН ${Math.round(enemy.damage)} · PGUP/PGDN — ВЫСОТА`;
  } else if (hit) {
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
  state.player.onSound = handlePlayerSound;
  state.enemyManager = new EnemyManager(state.level, state.player);
  state.enemyManager.onSound = handleEnemySound;
  state.deathTimer = 0;
  state.soundPack?.syncEmitters(state.level.emitters);
  state.renderer.buildLevel(state.level);
  state.activeSectorIndex = 0;
  if (state.mode === 'game' || state.mode === 'topdown') state.player.syncCamera();
  updateHud(true);
  updateTargetInfo(true);
  closeLevelMenu();
  return state.level;
}

async function resetLevel() {
  try {
    if (!state.levelUrl) throw new Error('Уровень ещё не выбран.');
    const data = await fetchLevelData(state.levelUrl);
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

function updateVitals() {
  const player = state.player;
  if (!player) return;
  const health = Math.max(0, Math.round(player.health));
  if (dom.healthValue) dom.healthValue.textContent = String(health);
  if (dom.healthFill) {
    const ratio = player.maxHealth > 0 ? health / player.maxHealth : 0;
    dom.healthFill.style.width = `${Math.round(ratio * 1000) / 10}%`;
    dom.healthFill.classList.toggle('is-low', ratio <= 0.3);
  }
  if (dom.enemyStatus && state.enemyManager) {
    dom.enemyStatus.textContent = `ВРАГОВ: ${state.enemyManager.livingCount} · УБИТО: ${state.enemyManager.kills}`;
  }
  if (dom.damageFlash) dom.damageFlash.classList.toggle('is-active', player.hurtTimer > 0);
  if (dom.deathOverlay) dom.deathOverlay.classList.toggle('is-active', player.dead);
}

function handlePlayerAttack() {
  if (!state.enemyManager || !state.player || state.player.dead) return;
  state.enemyManager.playerAttack(state.camera);
}

function respawnPlayer() {
  if (!state.player) return;
  state.player.spawnFromLevel();
  state.player.resetHealth();
  state.enemyManager?.reset();
  state.input?.clearMouse();
  state.deathTimer = 0;
  showToast('ВОЗРОЖДЕНИЕ');
  updateVitals();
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
  if (document.body.classList.contains('is-menu')) {
    state.lastFrame = timestamp;
    requestAnimationFrame(frame);
    return;
  }
  if (!state.lastFrame) state.lastFrame = timestamp;
  const dt = Math.min(0.05, Math.max(0.0001, (timestamp - state.lastFrame) / 1000));
  state.lastFrame = timestamp;
  state.time += dt;

  if (state.mode === 'game') {
    state.player.update(dt, state.input);
    state.enemyManager?.update(dt);
    if (state.input.consumeClick()) handlePlayerAttack();
    if (state.player.dead) {
      state.deathTimer += dt;
      if (state.deathTimer >= 2.2) respawnPlayer();
    } else {
      state.deathTimer = 0;
    }
    const currentIndex = state.level.findSectorIndexAt(
      state.camera.position[0],
      state.camera.position[2],
    );
    if (currentIndex >= 0) state.activeSectorIndex = currentIndex;
    state.renderer.render(
      state.camera,
      state.level,
      state.activeSectorIndex,
      state.time,
      state.enemyManager?.entries || null,
    );
    updateVitals();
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

  state.soundPack?.update(state.camera, state.mode === 'game');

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
  get levelUrl() { return state.levelUrl; },
  get levelTitle() { return state.levelTitle; },
  get levelEntries() { return state.levelEntries; },
  get camera() { return state.camera; },
  get player() { return state.player; },
  get enemyManager() { return state.enemyManager; },
  get renderer() { return state.renderer; },
  get editor() { return state.editor; },
  get textureEditor() { return state.textureEditor; },
  get sectionEditor() { return state.sectionEditor; },
  get texturePicker() { return state.texturePicker; },
  get texturePack() { return state.texturePack; },
  get panoramaPack() { return state.panoramaPack; },
  get soundPack() { return state.soundPack; },
  get brushMaterial() { return state.brushMaterial; },
  get mode() { return state.mode; },
  get history() { return state.history; },
  get returnMode() { return state.returnMode; },
  get ready() { return state.ready; },
  get stats() { return state.renderer?.getStats() || null; },
  get target() { return state.currentTarget; },
  setMode,
  loadLevelData: installLevelData,
  loadLevelFile,
  openLevelMenu,
  closeLevelMenu,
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
  playerAttack: handlePlayerAttack,
  respawnPlayer,
  refreshVitals: updateVitals,
  refreshTarget: () => updateTargetInfo(true),
};

boot();
