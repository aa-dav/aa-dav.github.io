/**
 * Generates the showcase level.
 *
 * The layout is a large storm-lit atrium ringed by eight themed rooms, with
 * five additional rooms behind them. Every room uses only the textures and
 * panoramas already shipped in data/. Portals are inferred by the engine from
 * shared polygon edges; door jambs narrow the wide openings without extra
 * sectors.
 *
 * Run with:
 *   node tools/generate-level.mjs [output.json]
 *
 * The default output is data/levels/first-room.json. Pass a path relative to
 * the project root to write the generated level somewhere else, then refresh
 * the menu index with tools/generate-levels-index.mjs.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Level } from '../js/level.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const OUT = process.argv[2]
  ? resolve(ROOT, process.argv[2])
  : join(ROOT, 'data', 'levels', 'first-room.json');

const textureManifest = JSON.parse(readFileSync(join(ROOT, 'data', 'textures', 'manifest.json'), 'utf8'));
const panoramaManifest = JSON.parse(readFileSync(join(ROOT, 'data', 'panoramas', 'manifest.json'), 'utf8'));
const TEXTURE_IDS = new Set(textureManifest.textures.map((texture) => texture.id));
const PANORAMA_IDS = new Set(panoramaManifest.panoramas.map((panorama) => panorama.id));

const HALF_PI = Math.PI * 0.5;

function material(texture, { scale = 1, rotation = 0, animated = false } = {}) {
  return { texture, scale, offsetU: 0, offsetV: 0, rotation, animated };
}

function rectPolygon(x1, z1, x2, z2) {
  return [
    [x1, z1],
    [x2, z1],
    [x2, z2],
    [x1, z2],
  ];
}

function regularPolygon(cx, cz, radius, segments) {
  const points = [];
  for (let i = 0; i < segments; i++) {
    const angle = (i / segments) * Math.PI * 2;
    points.push([
      Math.round((cx + Math.cos(angle) * radius) * 1000) / 1000,
      Math.round((cz + Math.sin(angle) * radius) * 1000) / 1000,
    ]);
  }
  return points;
}

const sectors = new Map();
const sectorOrder = [];

function addSector({
  id,
  name,
  polygon,
  floorHeight = 0,
  ceilingHeight,
  floorTexture,
  floorScale = 1,
  floorAnimated = false,
  ceilingTexture = null,
  ceilingScale = 1,
  wallTexture,
  wallScale = 1,
  upperTexture = null,
  upperScale = 1,
  lowerTexture = null,
  lowerScale = 1,
  panorama = null,
}) {
  if (sectors.has(id)) throw new Error(`Duplicate sector id ${id}`);
  const wallMaterials = polygon.map(() => material(wallTexture, { scale: wallScale }));
  const wallUpperMaterials = polygon.map(() => material(upperTexture || wallTexture, { scale: upperTexture ? upperScale : wallScale }));
  const wallLowerMaterials = polygon.map(() => material(lowerTexture || wallTexture, { scale: lowerTexture ? lowerScale : wallScale }));
  const sector = {
    id,
    name,
    floorHeight,
    ceilingHeight,
    floorMaterial: material(floorTexture, { scale: floorScale, animated: floorAnimated }),
    ceilingMaterial: material(ceilingTexture, { scale: ceilingScale }),
    wallMaterials,
    wallUpperMaterials,
    wallLowerMaterials,
    panorama,
    polygon: polygon.map(([x, z]) => [x, z]),
    polyhedra: [],
  };
  sectors.set(id, sector);
  sectorOrder.push(sector);
  return sector;
}

function addSolid(sectorId, {
  name,
  type = 'prism',
  polygon,
  apex = null,
  bottom = 0,
  top = 2,
  attachFloor = false,
  attachCeiling = false,
  wallTexture,
  wallScale = 1,
  topTexture = null,
  topScale = 1,
  bottomTexture = null,
  bottomScale = 1,
}) {
  const sector = sectors.get(sectorId);
  if (!sector) throw new Error(`Unknown sector ${sectorId}`);
  const center = polygon.reduce((acc, [x, z]) => [acc[0] + x, acc[1] + z], [0, 0]);
  const n = polygon.length;
  const solid = {
    id: `solid-${sector.polyhedra.length + 1}`,
    name,
    type,
    polygon: polygon.map(([x, z]) => [x, z]),
    apex: apex || [center[0] / n, center[1] / n],
    bottomHeight: bottom,
    topHeight: top,
    attachFloor,
    attachCeiling,
    wallMaterials: Array.from({ length: n }, () => material(wallTexture, { scale: wallScale })),
    topMaterial: material(topTexture || wallTexture, { scale: topTexture ? topScale : wallScale }),
    bottomMaterial: material(bottomTexture || wallTexture, { scale: bottomTexture ? bottomScale : wallScale }),
  };
  sector.polyhedra.push(solid);
  return solid;
}

function box(sectorId, name, x1, z1, x2, z2, bottom, top, wallTexture, options = {}) {
  return addSolid(sectorId, {
    name,
    polygon: rectPolygon(x1, z1, x2, z2),
    bottom,
    top,
    wallTexture,
    ...options,
  });
}

function octagon(sectorId, name, cx, cz, radius, bottom, top, wallTexture, options = {}) {
  return addSolid(sectorId, {
    name,
    polygon: regularPolygon(cx, cz, radius, options.segments || 8),
    bottom,
    top,
    wallTexture,
    ...options,
  });
}

function pyramid(sectorId, name, cx, cz, radius, bottom, top, wallTexture, options = {}) {
  return addSolid(sectorId, {
    name,
    type: options.type || 'pyramid_up',
    polygon: regularPolygon(cx, cz, radius, options.segments || 8),
    apex: [cx, cz],
    bottom,
    top,
    wallTexture,
    ...options,
  });
}

/**
 * A wide opening between two rooms is a full shared edge, so it needs jambs to
 * read as a doorway. Each jamb sits inside the lower room and leaves a 3.2 m
 * passage in the middle of the edge.
 */
function addDoorJambs({ sectorId, name, axis, at, from, to, side, height, texture }) {
  const jambLength = 2.4;
  const depth = 0.55;
  if (to - from < jambLength * 2 + 1) {
    throw new Error(`Door ${name} is too narrow for jambs`);
  }
  const spans = [
    [from, from + jambLength],
    [to - jambLength, to],
  ];
  for (const [a, b] of spans) {
    if (axis === 'x') {
      const z1 = side < 0 ? at - depth : at;
      const z2 = side < 0 ? at : at + depth;
      box(sectorId, `${name}: откос`, a, z1, b, z2, 0, height, texture, { attachFloor: true });
    } else {
      const x1 = side < 0 ? at - depth : at;
      const x2 = side < 0 ? at : at + depth;
      box(sectorId, `${name}: откос`, x1, a, x2, b, 0, height, texture, { attachFloor: true });
    }
  }
}

// ---------------------------------------------------------------------------
// Rooms
// ---------------------------------------------------------------------------

addSector({
  id: 'atrium',
  name: 'Грозовой атриум',
  polygon: [
    [-12, -12], [-10, -12], [-2, -12], [2, -12], [10, -12], [12, -12],
    [12, -10], [12, -2], [12, 2], [12, 10], [12, 12],
    [10, 12], [2, 12], [-2, 12], [-10, 12], [-12, 12],
    [-12, 10], [-12, 2], [-12, -2], [-12, -10],
  ],
  ceilingHeight: 9,
  floorTexture: 'marble',
  floorScale: 0.8,
  ceilingTexture: null,
  wallTexture: 'panel_facade',
  wallScale: 1.4,
  upperTexture: 'window_lit',
  upperScale: 2,
  panorama: 'storm_city',
});

addSector({
  id: 'library',
  name: 'Библиотека',
  polygon: rectPolygon(-10, -24, -2, -12),
  ceilingHeight: 3.4,
  floorTexture: 'wood_floor',
  floorScale: 1.2,
  ceilingTexture: 'wood',
  ceilingScale: 1,
  wallTexture: 'bookshelf',
  wallScale: 1,
  upperTexture: 'wood',
});

addSector({
  id: 'server_room',
  name: 'Серверная',
  polygon: rectPolygon(2, -24, 10, -12),
  ceilingHeight: 3,
  floorTexture: 'metal_plate',
  ceilingTexture: 'circuit_board',
  ceilingScale: 1.6,
  wallTexture: 'tech_panel',
  wallScale: 1.2,
  upperTexture: 'tech_panel',
});

addSector({
  id: 'pool',
  name: 'Звёздный бассейн',
  polygon: rectPolygon(-10, 12, -2, 24),
  ceilingHeight: 6.5,
  floorTexture: 'water',
  floorScale: 1.4,
  floorAnimated: true,
  ceilingTexture: null,
  wallTexture: 'tile_bath',
  wallScale: 1.2,
  panorama: 'stars_moon',
});

addSector({
  id: 'office',
  name: 'Офис',
  polygon: rectPolygon(2, 12, 10, 24),
  ceilingHeight: 3.2,
  floorTexture: 'carpet_office',
  floorScale: 1.4,
  ceilingTexture: 'ceiling_panel',
  wallTexture: 'office_partition',
  wallScale: 1.1,
});

addSector({
  id: 'workshop',
  name: 'Мастерская',
  polygon: rectPolygon(12, -10, 24, -2),
  ceilingHeight: 4.6,
  floorTexture: 'concrete_stained',
  floorScale: 1,
  ceilingTexture: 'rust_metal',
  ceilingScale: 1.3,
  wallTexture: 'corrugated',
  wallScale: 1.2,
  upperTexture: 'rust_metal',
});

addSector({
  id: 'gallery',
  name: 'Галерея',
  polygon: rectPolygon(12, 2, 24, 10),
  ceilingHeight: 5.4,
  floorTexture: 'marble',
  floorScale: 1.1,
  ceilingTexture: 'plaster_wall',
  wallTexture: 'plaster_wall',
  wallScale: 0.9,
  upperTexture: 'panel_facade',
});

addSector({
  id: 'cryo_lab',
  name: 'Криолаборатория',
  polygon: rectPolygon(-24, -10, -12, -2),
  ceilingHeight: 3.6,
  floorTexture: 'ice',
  floorScale: 1.2,
  ceilingTexture: 'metal_plate',
  wallTexture: 'metal_plate',
  wallScale: 1.1,
  upperTexture: 'fluorescent_light',
  upperScale: 1.5,
});

addSector({
  id: 'lounge',
  name: 'Лаунж',
  polygon: rectPolygon(-24, 2, -12, 10),
  ceilingHeight: 3.5,
  floorTexture: 'parquet',
  floorScale: 1.1,
  ceilingTexture: 'wood',
  wallTexture: 'wallpaper_damask',
  wallScale: 1,
  upperTexture: 'wood',
});

addSector({
  id: 'archive',
  name: 'Архив',
  polygon: rectPolygon(-10, -38, -2, -24),
  ceilingHeight: 3,
  floorTexture: 'wood_floor',
  floorScale: 0.9,
  ceilingTexture: 'wood',
  wallTexture: 'bookshelf',
  wallScale: 1,
  upperTexture: 'wood',
});

addSector({
  id: 'reactor',
  name: 'Реактор',
  polygon: rectPolygon(2, -36, 10, -24),
  ceilingHeight: 7,
  floorTexture: 'lava',
  floorScale: 1.6,
  floorAnimated: true,
  ceilingTexture: 'pipes',
  ceilingScale: 1.4,
  wallTexture: 'rust_metal',
  wallScale: 1.3,
  upperTexture: 'hazard_red',
  upperScale: 1.6,
});

addSector({
  id: 'observatory',
  name: 'Обсерватория',
  polygon: rectPolygon(-10, 24, -2, 36),
  ceilingHeight: 5,
  floorTexture: 'metal_plate',
  ceilingTexture: null,
  wallTexture: 'tech_panel',
  wallScale: 1.2,
  panorama: 'ringed_planet',
});

addSector({
  id: 'hangar',
  name: 'Ангар',
  polygon: rectPolygon(24, -10, 36, -2),
  ceilingHeight: 6.5,
  floorTexture: 'concrete',
  ceilingTexture: 'metal_plate',
  wallTexture: 'corrugated',
  wallScale: 1.4,
  upperTexture: 'rust_metal',
});

addSector({
  id: 'greenhouse',
  name: 'Оранжерея',
  polygon: rectPolygon(-36, 2, -24, 10),
  ceilingHeight: 5,
  floorTexture: 'grass',
  floorScale: 1.3,
  ceilingTexture: null,
  wallTexture: 'window_shop',
  wallScale: 0.8,
  panorama: 'desert_canyon',
});

// ---------------------------------------------------------------------------
// Doors: the jambs live in the lower room, so the central gap is 3.2 m wide.
// ---------------------------------------------------------------------------

const doors = [
  { sectorId: 'library', name: 'Библиотека', axis: 'x', at: -12, from: -10, to: -2, side: -1, height: 3.4, texture: 'bookshelf' },
  { sectorId: 'server_room', name: 'Серверная', axis: 'x', at: -12, from: 2, to: 10, side: -1, height: 3, texture: 'tech_panel' },
  { sectorId: 'pool', name: 'Бассейн', axis: 'x', at: 12, from: -10, to: -2, side: 1, height: 6.5, texture: 'tile_bath' },
  { sectorId: 'office', name: 'Офис', axis: 'x', at: 12, from: 2, to: 10, side: 1, height: 3.2, texture: 'office_partition' },
  { sectorId: 'workshop', name: 'Мастерская', axis: 'z', at: 12, from: -10, to: -2, side: 1, height: 4.6, texture: 'corrugated' },
  { sectorId: 'gallery', name: 'Галерея', axis: 'z', at: 12, from: 2, to: 10, side: 1, height: 5.4, texture: 'plaster_wall' },
  { sectorId: 'cryo_lab', name: 'Криолаборатория', axis: 'z', at: -12, from: -10, to: -2, side: -1, height: 3.6, texture: 'metal_plate' },
  { sectorId: 'lounge', name: 'Лаунж', axis: 'z', at: -12, from: 2, to: 10, side: -1, height: 3.5, texture: 'wallpaper_damask' },
  { sectorId: 'archive', name: 'Архив', axis: 'x', at: -24, from: -10, to: -2, side: -1, height: 3, texture: 'bookshelf' },
  { sectorId: 'server_room', name: 'Реактор', axis: 'x', at: -24, from: 2, to: 10, side: 1, height: 3, texture: 'tech_panel' },
  { sectorId: 'observatory', name: 'Обсерватория', axis: 'x', at: 24, from: -10, to: -2, side: 1, height: 5, texture: 'tech_panel' },
  { sectorId: 'workshop', name: 'Ангар', axis: 'z', at: 24, from: -10, to: -2, side: -1, height: 4.6, texture: 'corrugated' },
  { sectorId: 'lounge', name: 'Оранжерея', axis: 'z', at: -24, from: 2, to: 10, side: 1, height: 3.5, texture: 'wallpaper_damask' },
];

for (const door of doors) addDoorJambs(door);

// ---------------------------------------------------------------------------
// Atrium furniture
// ---------------------------------------------------------------------------

octagon('atrium', 'Фонтан: чаша', 0, 0, 2.8, 0, 0.55, 'granite', {
  attachFloor: true,
  topTexture: 'water',
  topScale: 1.2,
});
octagon('atrium', 'Фонтан: колонна', 0, 0, 0.55, 0.55, 2.4, 'marble', {
  topTexture: 'ice',
});
pyramid('atrium', 'Фонтан: кристалл', 0, 0, 0.7, 2.4, 3.8, 'window_lit', {
  topTexture: 'window_lit',
});

box('atrium', 'Скамья север', -1.5, -6.6, 1.5, -5.8, 0, 0.45, 'wood', { attachFloor: true, topTexture: 'wood' });
box('atrium', 'Скамья запад', -6.6, -1.5, -5.8, 1.5, 0, 0.45, 'wood', { attachFloor: true, topTexture: 'wood' });
box('atrium', 'Скамья восток', 5.8, -1.5, 6.6, 1.5, 0, 0.45, 'wood', { attachFloor: true, topTexture: 'wood' });

for (const [cx, cz] of [[-9, -9], [9, 9]]) {
  octagon('atrium', 'Кадка', cx, cz, 1, 0, 0.7, 'granite', { attachFloor: true, topTexture: 'hedge' });
  pyramid('atrium', 'Дерево', cx, cz, 0.9, 0.7, 2.7, 'hedge');
}

// Banners on the solid pieces of the four outer walls.
box('atrium', 'Знамя север', -1.6, -11.94, 1.6, -11.86, 2, 6, 'poster', { attachFloor: false });
box('atrium', 'Знамя юг', -1.6, 11.86, 1.6, 11.94, 2, 6, 'poster', { attachFloor: false });
box('atrium', 'Знамя запад', -11.94, -1.6, -11.86, 1.6, 2, 6, 'poster', { attachFloor: false });
box('atrium', 'Знамя восток', 11.86, -1.6, 11.94, 1.6, 2, 6, 'poster', { attachFloor: false });

// ---------------------------------------------------------------------------
// Library
// ---------------------------------------------------------------------------

box('library', 'Ковёр', -8.5, -20.5, -3.5, -16.5, 0, 0.02, 'carpet_red', { attachFloor: true, topTexture: 'carpet_red' });
box('library', 'Стол', -7.2, -19.8, -4.8, -17.2, 0, 0.8, 'wood', { attachFloor: true, topTexture: 'wood' });
box('library', 'Стул запад', -7.9, -18.9, -7.3, -18.1, 0, 0.48, 'wood', { attachFloor: true, topTexture: 'wood' });
box('library', 'Стул восток', -4.7, -18.9, -4.1, -18.1, 0, 0.48, 'wood', { attachFloor: true, topTexture: 'wood' });
octagon('library', 'Глобус', -6, -18.5, 0.3, 0.8, 1.15, 'marble', { topTexture: 'window_shop' });
box('library', 'Стеллаж запад', -9.8, -22.5, -9.2, -13.5, 0, 2.4, 'bookshelf', { attachFloor: true, topTexture: 'wood' });
box('library', 'Стеллаж восток', -2.8, -22.5, -2.2, -13.5, 0, 2.4, 'bookshelf', { attachFloor: true, topTexture: 'wood' });

// ---------------------------------------------------------------------------
// Server room
// ---------------------------------------------------------------------------

for (let i = 0; i < 5; i++) {
  const z = -22.6 + i * 1.9;
  box('server_room', 'Серверная стойка восток', 8.9, z, 9.7, z + 1.5, 0, 2.3, 'server_rack', { attachFloor: true, topTexture: 'metal_plate' });
}
for (let i = 0; i < 4; i++) {
  const z = -22.4 + i * 2.1;
  box('server_room', 'Серверная стойка запад', 2.3, z, 3.1, z + 1.6, 0, 2.1, 'server_rack', { attachFloor: true, topTexture: 'metal_plate' });
}
box('server_room', 'Консоль', 5.2, -19.2, 6.8, -17.8, 0, 0.9, 'metal_plate', { attachFloor: true, topTexture: 'screen_monitor' });
box('server_room', 'Кабельный лоток', 4, -22.2, 8, -13.2, 2.72, 2.86, 'cable_panel', { attachCeiling: false, topTexture: 'cable_panel' });
box('server_room', 'Разметка у двери', 4.5, -13.2, 7.5, -12.4, 0, 0.02, 'hazard_stripes', { attachFloor: true, topTexture: 'hazard_stripes' });

// ---------------------------------------------------------------------------
// Pool
// ---------------------------------------------------------------------------

for (const [name, x1, z1, x2, z2] of [
  ['Палуба север', -10, 12, -2, 13.2],
  ['Палуба юг', -10, 22.8, -2, 24],
  ['Палуба запад', -10, 12, -8.8, 24],
  ['Палуба восток', -3.2, 12, -2, 24],
]) {
  box('pool', name, x1, z1, x2, z2, 0, 0.15, 'tile_bath', { attachFloor: true, topTexture: 'tile_bath' });
}
for (const [cx, cz] of [[-8.9, 13.3], [-3.1, 13.3], [-8.9, 22.7], [-3.1, 22.7]]) {
  octagon('pool', 'Колонна бассейна', cx, cz, 0.34, 0.15, 6.5, 'tile_bath', { topTexture: 'tile_bath' });
}
box('pool', 'Скамья у воды', -9.5, 23.0, -8.3, 23.6, 0.15, 0.6, 'wood', { attachFloor: true, topTexture: 'wood' });
box('pool', 'Лестница', -3.4, 17.1, -3.1, 18.0, 0.15, 1.0, 'metal_plate', { topTexture: 'metal_plate' });

// ---------------------------------------------------------------------------
// Office
// ---------------------------------------------------------------------------

for (const z of [15, 19]) {
  for (const x of [3.2, 7.1]) {
    box('office', 'Стол', x, z, x + 1.7, z + 1.2, 0, 0.74, 'metal_plate', { attachFloor: true, topTexture: 'wood' });
    box('office', 'Монитор', x + 0.55, z + 0.16, x + 1.15, z + 0.36, 0.74, 1.22, 'screen_monitor', { topTexture: 'screen_monitor' });
  }
}
box('office', 'Перегородка', 5.9, 14.5, 6.1, 20.6, 0, 1.6, 'office_partition', { attachFloor: true, topTexture: 'office_partition' });
for (const [x, z] of [[3.2, 14.2], [7.1, 14.2], [3.2, 18.2], [7.1, 18.2]]) {
  box('office', 'Светильник', x, z, x + 1.8, z + 0.5, 3.05, 3.15, 'fluorescent_light', { attachCeiling: true, topTexture: 'fluorescent_light' });
}
octagon('office', 'Кадка', 8.5, 22.5, 0.6, 0, 0.55, 'granite', { attachFloor: true, topTexture: 'hedge' });
pyramid('office', 'Фикус', 8.5, 22.5, 0.55, 0.55, 1.9, 'hedge');
box('office', 'Шкаф', 2.6, 22.8, 4.2, 23.6, 0, 1.5, 'locker_metal', { attachFloor: true, topTexture: 'metal_plate' });

// ---------------------------------------------------------------------------
// Workshop
// ---------------------------------------------------------------------------

box('workshop', 'Верстак', 21, -9.8, 23.8, -9.0, 0, 0.95, 'wood', { attachFloor: true, topTexture: 'metal_plate' });
box('workshop', 'Шкаф с инструментом', 14, -9.8, 17, -9.1, 0, 1.7, 'locker_metal', { attachFloor: true, topTexture: 'metal_plate' });
box('workshop', 'Подъёмник: стойка 1', 14, -2.8, 14.4, -2.4, 0, 3.4, 'hazard_red', { attachFloor: true, topTexture: 'metal_plate' });
box('workshop', 'Подъёмник: стойка 2', 19.6, -2.8, 20, -2.4, 0, 3.4, 'hazard_red', { attachFloor: true, topTexture: 'metal_plate' });
box('workshop', 'Подъёмник: балка', 14, -2.8, 20, -2.4, 3.2, 3.5, 'metal_plate', { topTexture: 'metal_plate' });
box('workshop', 'Ящик 1', 20.5, -4.7, 21.7, -3.5, 0, 1.2, 'crate_wood', { attachFloor: true, topTexture: 'wood' });
box('workshop', 'Ящик 2', 20.7, -4.5, 21.5, -3.7, 1.2, 2.2, 'crate_wood', { topTexture: 'wood' });
box('workshop', 'Разметка у двери', 12, -8, 13, -4, 0, 0.02, 'hazard_stripes', { attachFloor: true, topTexture: 'hazard_stripes' });
box('workshop', 'Воздуховод', 12.5, -9.2, 23.5, -8.4, 4.0, 4.4, 'pipes', { topTexture: 'pipes' });
octagon('workshop', 'Бочка 1', 13.5, -3.5, 0.35, 0, 1, 'barrel_metal', { attachFloor: true, topTexture: 'hazard_red' });
octagon('workshop', 'Бочка 2', 14.5, -3.2, 0.35, 0, 1, 'barrel_metal', { attachFloor: true, topTexture: 'hazard_red' });
octagon('workshop', 'Труба', 23.2, -2.7, 0.3, 0, 4.6, 'pipes');

// ---------------------------------------------------------------------------
// Gallery
// ---------------------------------------------------------------------------

box('gallery', 'Постамент 1', 15.5, 3.5, 16.5, 4.5, 0, 1.1, 'marble', { attachFloor: true, topTexture: 'marble' });
pyramid('gallery', 'Скульптура: кристалл', 16, 4, 0.62, 1.1, 2.9, 'ice');
box('gallery', 'Постамент 2', 19.5, 4.5, 20.5, 5.5, 0, 1.1, 'marble', { attachFloor: true, topTexture: 'marble' });
octagon('gallery', 'Скульптура: колонна', 20, 5, 0.45, 1.1, 2.9, 'granite', { topTexture: 'window_lit' });
box('gallery', 'Постамент 3', 17.5, 7.5, 18.5, 8.5, 0, 1.1, 'marble', { attachFloor: true, topTexture: 'marble' });
pyramid('gallery', 'Скульптура: пирамида', 18, 8, 0.55, 1.1, 2.6, 'plaster_wall', { type: 'pyramid_down' });
box('gallery', 'Скамья', 17, 2.6, 19, 3.2, 0, 0.5, 'wood', { attachFloor: true, topTexture: 'carpet_red' });
box('gallery', 'Картина 1', 23.7, 3, 23.9, 4.5, 1.2, 3.4, 'poster', { topTexture: 'poster' });
box('gallery', 'Картина 2', 23.7, 5, 23.9, 6.5, 1.2, 3.4, 'graffiti', { topTexture: 'graffiti' });
box('gallery', 'Картина 3', 23.7, 7, 23.9, 8.5, 1.2, 3.4, 'window_shop', { topTexture: 'window_shop' });
box('gallery', 'Панно север', 14, 9.7, 18, 9.9, 1.5, 4, 'poster', { topTexture: 'poster' });
for (const [x, z] of [[14, 5], [22, 8], [15, 8.5], [21, 3]]) {
  box('gallery', 'Светильник', x, z, x + 0.5, z + 0.5, 5.2, 5.32, 'fluorescent_light', { attachCeiling: true, topTexture: 'fluorescent_light' });
}

// ---------------------------------------------------------------------------
// Cryo lab
// ---------------------------------------------------------------------------

for (let i = 0; i < 4; i++) {
  const z = -9 + i * 1.55;
  box('cryo_lab', 'Криокапсула', -23.8, z, -22.8, z + 1.2, 0, 2.4, 'metal_plate', { attachFloor: true, topTexture: 'ice' });
  box('cryo_lab', 'Стекло капсулы', -22.8, z + 0.15, -22.68, z + 1.05, 0.5, 2.0, 'window_shop', { topTexture: 'window_shop' });
}
octagon('cryo_lab', 'Криорезервуар', -18, -8.4, 1.4, 0, 3.0, 'metal_plate', { attachFloor: true, topTexture: 'ice' });
box('cryo_lab', 'Панель резервуара', -16.6, -9.1, -16.5, -7.7, 0.6, 2.2, 'window_shop', { topTexture: 'window_shop' });
for (const z of [-8.5, -3.5]) {
  box('cryo_lab', 'Вентиляция', -15.5, z, -14.5, z + 0.8, 0.6, 1.6, 'grate_vent', { topTexture: 'grate_vent' });
}
for (const [x, z] of [[-21, -7], [-15, -4]]) {
  box('cryo_lab', 'Лампа', x - 0.8, z - 0.2, x + 0.8, z + 0.2, 3.5, 3.6, 'fluorescent_light', { attachCeiling: true, topTexture: 'fluorescent_light' });
}

// ---------------------------------------------------------------------------
// Lounge
// ---------------------------------------------------------------------------

box('lounge', 'Ковёр', -22, 3.5, -16.5, 8.8, 0, 0.02, 'carpet_red', { attachFloor: true, topTexture: 'carpet_red' });
box('lounge', 'Камин', -23.9, 2.1, -21.5, 2.9, 0, 2.6, 'brick_fireplace', { attachFloor: true, topTexture: 'concrete' });
box('lounge', 'Огонь', -23.3, 2.9, -22.1, 3.05, 0.3, 1.4, 'lava', { topTexture: 'lava', wallScale: 0.8 });
box('lounge', 'Диван', -21.5, 9.0, -17, 9.8, 0, 0.45, 'curtain', { attachFloor: true, topTexture: 'carpet_red' });
box('lounge', 'Спинка дивана', -21.5, 9.6, -17, 9.8, 0.45, 0.95, 'curtain', { topTexture: 'curtain' });
box('lounge', 'Кресло', -20, 2.7, -18.2, 3.9, 0, 0.45, 'curtain', { attachFloor: true, topTexture: 'carpet_red' });
box('lounge', 'Столик', -20.5, 6.0, -18, 7.2, 0, 0.42, 'wood', { attachFloor: true, topTexture: 'wood' });
box('lounge', 'Полка', -16, 2.2, -14, 2.8, 0, 2.0, 'bookshelf', { attachFloor: true, topTexture: 'wood' });
box('lounge', 'Светильник', -21, 5.4, -19, 5.8, 3.3, 3.42, 'ceiling_light', { attachCeiling: true, topTexture: 'ceiling_light' });

// ---------------------------------------------------------------------------
// Archive
// ---------------------------------------------------------------------------

for (const x of [-9.3, -7.3, -5.3, -3.3]) {
  box('archive', 'Стеллаж', x, -37, x + 0.8, -25.4, 0, 2.6, 'bookshelf', { attachFloor: true, topTexture: 'wood' });
}
box('archive', 'Стол архивариуса', -7.6, -37.6, -4.4, -36.2, 0, 0.8, 'wood', { attachFloor: true, topTexture: 'wood' });
box('archive', 'Лампа на столе', -6.3, -37.2, -5.7, -36.9, 0.8, 1.2, 'metal_plate', { topTexture: 'fluorescent_light' });
box('archive', 'Коробка', -9.2, -26.2, -8.2, -25.4, 0, 0.6, 'crate_wood', { attachFloor: true, topTexture: 'wood' });
box('archive', 'Коробка 2', -3.9, -26.4, -3.1, -25.6, 0, 0.7, 'crate_wood', { attachFloor: true, topTexture: 'wood' });

// ---------------------------------------------------------------------------
// Reactor
// ---------------------------------------------------------------------------

box('reactor', 'Обход север', 2, -36, 10, -34.8, 0, 0.14, 'grate_vent', { attachFloor: true, topTexture: 'grate_vent' });
box('reactor', 'Обход юг', 2, -25.2, 10, -24, 0, 0.14, 'grate_vent', { attachFloor: true, topTexture: 'grate_vent' });
box('reactor', 'Обход запад', 2, -36, 3.2, -24, 0, 0.14, 'grate_vent', { attachFloor: true, topTexture: 'grate_vent' });
box('reactor', 'Обход восток', 8.8, -36, 10, -24, 0, 0.14, 'grate_vent', { attachFloor: true, topTexture: 'grate_vent' });
box('reactor', 'Мостик север-юг', 5.2, -36, 6.8, -24, 0, 0.14, 'grate_vent', { attachFloor: true, topTexture: 'grate_vent' });
box('reactor', 'Мостик запад-восток', 2, -30.8, 10, -29.2, 0, 0.14, 'grate_vent', { attachFloor: true, topTexture: 'grate_vent' });
octagon('reactor', 'Кольцо реактора', 6, -30, 2.2, 0, 0.5, 'hazard_red', { attachFloor: true, topTexture: 'grate_vent' });
octagon('reactor', 'Активное ядро', 6, -30, 1.7, 0.5, 3.6, 'metal_plate', { topTexture: 'lava', topScale: 1.2 });
box('reactor', 'Пульт', 3, -25.6, 4.8, -24.9, 0.14, 1.0, 'metal_plate', { topTexture: 'screen_monitor' });
box('reactor', 'Знак', 4, -35.9, 6, -35.8, 1.5, 3, 'biohazard', { topTexture: 'biohazard' });
box('reactor', 'Труба потолка', 2.4, -34, 9.6, -33.2, 6.5, 6.9, 'pipes', { topTexture: 'pipes' });
octagon('reactor', 'Бочка токсичная 1', 3, -34.2, 0.35, 0.14, 1.1, 'barrel_metal', { attachFloor: true, topTexture: 'toxic_water' });
octagon('reactor', 'Бочка токсичная 2', 3.8, -34.5, 0.35, 0.14, 1.1, 'barrel_metal', { attachFloor: true, topTexture: 'toxic_water' });
octagon('reactor', 'Труба запад', 2.7, -25.4, 0.3, 0, 7, 'pipes');
octagon('reactor', 'Труба восток', 9.3, -34.6, 0.3, 0, 7, 'pipes');

// ---------------------------------------------------------------------------
// Observatory
// ---------------------------------------------------------------------------

octagon('observatory', 'Карта звёзд', -6, 30, 1.7, 0, 1.0, 'metal_plate', { attachFloor: true, topTexture: 'screen_monitor' });
octagon('observatory', 'Пьедестал телескопа', -6, 34, 0.55, 0, 1.4, 'metal_plate', { attachFloor: true, topTexture: 'metal_plate' });
box('observatory', 'Труба телескопа', -6.6, 33, -5.4, 35, 1.4, 2.2, 'tech_panel', { topTexture: 'tech_panel' });
box('observatory', 'Линза телескопа', -6.7, 34.9, -5.3, 35, 1.5, 2.1, 'window_lit', { topTexture: 'window_lit' });
box('observatory', 'Консоль запад', -9.8, 26, -9.2, 30, 0, 0.9, 'tech_panel', { attachFloor: true, topTexture: 'screen_monitor' });
box('observatory', 'Консоль восток', -2.8, 26, -2.2, 30, 0, 0.9, 'tech_panel', { attachFloor: true, topTexture: 'screen_monitor' });
box('observatory', 'Экран', -7.5, 31, -4.5, 31.2, 2.2, 3.2, 'screen_monitor', { topTexture: 'screen_monitor' });

// ---------------------------------------------------------------------------
// Hangar
// ---------------------------------------------------------------------------

box('hangar', 'Ровер: корпус', 28, -7.5, 31, -5.5, 0.5, 1.1, 'metal_plate', { topTexture: 'metal_plate' });
box('hangar', 'Ровер: кабина', 29.2, -7.2, 30.4, -5.8, 1.1, 2.1, 'window_shop', { topTexture: 'metal_plate' });
for (const [x, z] of [[28.2, -7.6], [30.8, -7.6], [28.2, -5.0], [30.8, -5.0]]) {
  box('hangar', 'Ровер: колесо', x - 0.25, z - 0.25, x + 0.25, z + 0.25, 0, 0.5, 'rust_metal', { attachFloor: true, topTexture: 'rust_metal' });
}
box('hangar', 'Контейнер 1', 25, -9.4, 27, -7.6, 0, 2.2, 'corrugated', { attachFloor: true, topTexture: 'metal_plate' });
box('hangar', 'Контейнер 2', 33, -9.4, 35.2, -7.4, 0, 2.4, 'corrugated', { attachFloor: true, topTexture: 'metal_plate' });
box('hangar', 'Ящик 1', 33, -3.6, 34.2, -2.4, 0, 1.1, 'crate_wood', { attachFloor: true, topTexture: 'wood' });
box('hangar', 'Ящик 2', 33.1, -3.5, 34.1, -2.5, 1.1, 2.1, 'crate_wood', { topTexture: 'wood' });
box('hangar', 'Кран: стойка 1', 34.2, -8.5, 34.8, -7.9, 0, 5.4, 'hazard_red', { attachFloor: true, topTexture: 'metal_plate' });
box('hangar', 'Кран: стойка 2', 34.2, -4.1, 34.8, -3.5, 0, 5.4, 'hazard_red', { attachFloor: true, topTexture: 'metal_plate' });
box('hangar', 'Кран: балка', 34.2, -8.5, 34.8, -3.5, 5.2, 5.6, 'metal_plate', { topTexture: 'metal_plate' });
box('hangar', 'Ворота', 35.6, -8.5, 35.9, -3.5, 0, 5.4, 'door_garage', { topTexture: 'door_garage' });
box('hangar', 'Разметка у двери', 24, -8, 25, -4, 0, 0.02, 'hazard_stripes', { attachFloor: true, topTexture: 'hazard_stripes' });
box('hangar', 'Лампа', 27, -9.2, 29, -8.8, 6.2, 6.32, 'fluorescent_light', { attachCeiling: true, topTexture: 'fluorescent_light' });
box('hangar', 'Лампа 2', 31, -3.2, 33, -2.8, 6.2, 6.32, 'fluorescent_light', { attachCeiling: true, topTexture: 'fluorescent_light' });

// ---------------------------------------------------------------------------
// Greenhouse
// ---------------------------------------------------------------------------

box('greenhouse', 'Клумба север', -35, 2.2, -25, 3.0, 0, 0.8, 'wood', { attachFloor: true, topTexture: 'hedge' });
box('greenhouse', 'Клумба юг', -35, 9.0, -25, 9.8, 0, 0.8, 'wood', { attachFloor: true, topTexture: 'hedge' });
for (const [cx, cz] of [[-34, 4], [-26, 4], [-34, 8], [-27, 8]]) {
  octagon('greenhouse', 'Ствол', cx, cz, 0.24, 0.8, 3.0, 'bark');
  pyramid('greenhouse', 'Крона', cx, cz, 1.15, 3.0, 4.7, 'hedge');
}
octagon('greenhouse', 'Пруд', -30, 6, 1.4, 0, 0.06, 'rock', { attachFloor: true, topTexture: 'water', topScale: 1.1 });
for (const [x, z] of [[-31.6, 6], [-28.4, 6], [-30, 4.4], [-30, 7.6]]) {
  octagon('greenhouse', 'Камень', x, z, 0.28, 0, 0.3, 'rock', { attachFloor: true, topTexture: 'moss' });
}
box('greenhouse', 'Скамья', -32, 5.2, -31.2, 6.8, 0, 0.45, 'wood', { attachFloor: true, topTexture: 'wood' });
box('greenhouse', 'Стол садовника', -29.5, 3.1, -28.2, 3.9, 0, 0.8, 'wood', { attachFloor: true, topTexture: 'dirt' });
box('greenhouse', 'Лоза', -35.9, 3.4, -35.8, 8.6, 1.2, 3.8, 'moss', { topTexture: 'moss' });

// ---------------------------------------------------------------------------
// Level envelope
// ---------------------------------------------------------------------------

const level = {
  format: 'huarev-level',
  version: 2,
  name: 'ЛАБИРИНТ ПЕРВОГО КУБА',
  description: 'Четырнадцать тематических комнат вокруг грозового атриума: библиотека, серверная, звёздный бассейн, офис, мастерская, галерея, криолаборатория, лаунж, архив, реактор, обсерватория, ангар и оранжерея.',
  fog: {
    color: [0.019, 0.024, 0.028],
    density: 0.007,
  },
  defaults: {
    floorHeight: 0,
    ceilingHeight: 4,
    floorMaterial: material('concrete'),
    ceilingMaterial: material('concrete'),
    wallMaterial: material('concrete'),
  },
  sectors: sectorOrder,
  player: {
    sector: 'atrium',
    position: [0, 0, 9],
    yaw: 0,
    pitch: -0.02,
  },
};

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

const built = new Level(level);
const errors = [];

if (built.sectors.length < 10) errors.push(`Only ${built.sectors.length} sectors`);
if (built.portals.length !== doors.length) {
  errors.push(`Expected ${doors.length} portals, got ${built.portals.length}`);
}

const reachable = new Set([0]);
const queue = [0];
while (queue.length) {
  const index = queue.shift();
  for (const portal of built.portalsBySector[index]) {
    const next = portal.aIndex === index ? portal.bIndex : portal.aIndex;
    if (!reachable.has(next)) {
      reachable.add(next);
      queue.push(next);
    }
  }
}
if (reachable.size !== built.sectors.length) {
  errors.push(`Only ${reachable.size}/${built.sectors.length} sectors are reachable`);
}

const spawnIndex = built.findSectorIndexAt(level.player.position[0], level.player.position[2]);
if (spawnIndex !== 0) errors.push(`Spawn is in sector ${spawnIndex}, expected 0`);

for (const sector of level.sectors) {
  if (sector.ceilingHeight <= sector.floorHeight + 2) {
    errors.push(`${sector.id}: ceiling too low`);
  }
  if (sector.floorMaterial.texture && !TEXTURE_IDS.has(sector.floorMaterial.texture)) {
    errors.push(`${sector.id}: unknown floor texture ${sector.floorMaterial.texture}`);
  }
  if (sector.ceilingMaterial.texture && !TEXTURE_IDS.has(sector.ceilingMaterial.texture)) {
    errors.push(`${sector.id}: unknown ceiling texture ${sector.ceilingMaterial.texture}`);
  }
  for (const list of [sector.wallMaterials, sector.wallUpperMaterials, sector.wallLowerMaterials]) {
    for (const item of list) {
      if (item.texture && !TEXTURE_IDS.has(item.texture)) errors.push(`${sector.id}: unknown wall texture ${item.texture}`);
    }
  }
  if (sector.panorama && !PANORAMA_IDS.has(sector.panorama)) {
    errors.push(`${sector.id}: unknown panorama ${sector.panorama}`);
  }
  for (const solid of sector.polyhedra) {
    for (const item of [...solid.wallMaterials, solid.topMaterial, solid.bottomMaterial]) {
      if (item.texture && !TEXTURE_IDS.has(item.texture)) errors.push(`${sector.id}/${solid.id}: unknown texture ${item.texture}`);
    }
    const [minX, minZ, maxX, maxZ] = polygonBounds(sector.polygon);
    const [solidMinX, solidMinZ, solidMaxX, solidMaxZ] = polygonBounds(solid.polygon);
    const slack = 0.01;
    if (solidMinX < minX - slack || solidMinZ < minZ - slack || solidMaxX > maxX + slack || solidMaxZ > maxZ + slack) {
      errors.push(`${sector.id}/${solid.id}: outside sector bounds`);
    }
  }
}

function polygonBounds(polygon) {
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of polygon) {
    minX = Math.min(minX, x);
    minZ = Math.min(minZ, z);
    maxX = Math.max(maxX, x);
    maxZ = Math.max(maxZ, z);
  }
  return [minX, minZ, maxX, maxZ];
}

if (errors.length) {
  console.error(errors.join('\n'));
  process.exitCode = 1;
} else {
  writeFileSync(OUT, `${JSON.stringify(level, null, 2)}\n`, 'utf8');
  console.log(`wrote ${OUT}`);
  console.log(`sectors: ${built.sectors.length}, portals: ${built.portals.length}, polyhedra: ${level.sectors.reduce((sum, sector) => sum + sector.polyhedra.length, 0)}`);
  console.log(level.sectors.map((sector) => `${sector.id} (${sector.name}) h=${sector.ceilingHeight}`).join('\n'));
}
