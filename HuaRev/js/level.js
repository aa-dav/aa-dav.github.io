import { clamp, pointInPolygon, polygonSignedArea } from './math.js';

const TOPOLOGY_PRECISION = 1000;
const MATERIAL_SCALE_MIN = 0.05;
const MATERIAL_SCALE_MAX = 20;

export function cloneMaterial(material) {
  const hasTexture = Boolean(material && Object.prototype.hasOwnProperty.call(material, 'texture'));
  const cloned = {
    texture: hasTexture && (material.texture === null || material.texture === '')
      ? null
      : (material?.texture || 'concrete'),
    scale: Number.isFinite(material?.scale) ? Number(material.scale) : 1,
    offsetU: Number.isFinite(material?.offsetU) ? Number(material.offsetU) : 0,
    offsetV: Number.isFinite(material?.offsetV) ? Number(material.offsetV) : 0,
    rotation: Number.isFinite(material?.rotation) ? Number(material.rotation) : 0,
  };
  if (typeof material?.animated === 'boolean') cloned.animated = material.animated;
  return cloned;
}

export function normalizeMaterial(raw, fallback = null) {
  const fallbackMaterial = cloneMaterial(fallback || {
    texture: 'concrete',
    scale: 1,
    offsetU: 0,
    offsetV: 0,
    rotation: 0,
  });
  const source = raw && typeof raw === 'object' ? raw : {};
  let texture;
  if (typeof raw === 'string') {
    texture = raw;
  } else if (Object.prototype.hasOwnProperty.call(source, 'texture')) {
    texture = source.texture === null || source.texture === '' ? null : String(source.texture);
  } else {
    texture = fallbackMaterial.texture;
  }
  const scale = Number.isFinite(source.scale) ? Number(source.scale) : fallbackMaterial.scale;
  const offsetU = Number.isFinite(source.offsetU) ? Number(source.offsetU) : fallbackMaterial.offsetU;
  const offsetV = Number.isFinite(source.offsetV) ? Number(source.offsetV) : fallbackMaterial.offsetV;
  const rotation = Number.isFinite(source.rotation) ? Number(source.rotation) : fallbackMaterial.rotation;
  const animated = typeof source.animated === 'boolean'
    ? source.animated
    : (typeof fallbackMaterial.animated === 'boolean' ? fallbackMaterial.animated : undefined);

  const material = {
    texture,
    scale: clamp(scale, MATERIAL_SCALE_MIN, MATERIAL_SCALE_MAX),
    offsetU,
    offsetV,
    rotation: clamp(rotation, -1080, 1080),
  };
  if (animated !== undefined) material.animated = animated;
  return material;
}

function legacyMaterial(source, textureKey, paramsKey) {
  const texture = source?.[textureKey];
  if (!texture) return null;
  return {
    ...(source?.[paramsKey] && typeof source[paramsKey] === 'object' ? source[paramsKey] : {}),
    texture,
  };
}

const quantize = (value) => Math.round(value * TOPOLOGY_PRECISION) / TOPOLOGY_PRECISION;

function pointKey(x, z) {
  return `${quantize(x)},${quantize(z)}`;
}

export const POLYHEDRON_TYPES = ['prism', 'pyramid_up', 'pyramid_down', 'profile'];

/**
 * Cross-section of a profile is edited in a unit square: x runs along the end
 * face (the first parallelogram edge), y runs from the bottom to the top.
 */
export function defaultProfileSection() {
  return [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 1, y: 1 },
    { x: 0, y: 1 },
  ];
}

function sectionSignedArea(points) {
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    area += a.x * b.y - b.x * a.y;
  }
  return area / 2;
}

function isConvexSection(points, epsilon = 1e-4) {
  if (!Array.isArray(points) || points.length < 3) return false;
  let sign = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const c = points[(i + 2) % points.length];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cross) <= epsilon) continue;
    const current = Math.sign(cross);
    if (sign === 0) sign = current;
    else if (current !== sign) return false;
  }
  return sign !== 0;
}

/** Clamps the section to the unit square, drops duplicates and enforces convexity. */
export function normalizeSection(raw) {
  const points = [];
  for (const entry of Array.isArray(raw) ? raw : []) {
    let x;
    let y;
    if (Array.isArray(entry)) {
      x = Number(entry[0]);
      y = Number(entry[1]);
    } else if (entry && typeof entry === 'object') {
      x = Number(entry.x ?? entry.u);
      y = Number(entry.y ?? entry.v);
    }
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    x = clamp(x, 0, 1);
    y = clamp(y, 0, 1);
    const previous = points[points.length - 1];
    if (previous && Math.abs(previous.x - x) < 1e-6 && Math.abs(previous.y - y) < 1e-6) continue;
    points.push({ x, y });
  }
  if (points.length > 1) {
    const first = points[0];
    const last = points[points.length - 1];
    if (Math.abs(first.x - last.x) < 1e-6 && Math.abs(first.y - last.y) < 1e-6) points.pop();
  }
  if (points.length < 3) return null;
  if (sectionSignedArea(points) < 0) points.reverse();
  if (!isConvexSection(points)) return null;
  if (Math.abs(sectionSignedArea(points)) < 1e-4) return null;
  return points;
}

/**
 * A profile is defined by an arbitrary convex quadrilateral. The first edge
 * (p0..p1) is the torец, the opposite edge (p3..p2) is the antitorец; the solid
 * is interpolated between them, so it can widen or narrow along its length.
 */
function normalizeProfilePolygon(raw) {
  const points = cleanPolygon(raw || []);
  if (points.length !== 4) return null;
  if (!isConvexPolygon(points)) return null;
  if (Math.abs(polygonSignedArea(points)) < 1e-3) return null;
  return points;
}

function normalizeProfileEnd(source, fallback, floor, ceiling) {
  const read = (value, defaultValue) => (
    Number.isFinite(Number(value)) ? Number(value) : defaultValue
  );
  let bottom = clamp(read(source?.bottomHeight, fallback.bottom), floor, ceiling);
  let top = clamp(read(source?.topHeight, fallback.top), floor, ceiling);
  if (top < bottom) top = bottom;
  return {
    bottomHeight: bottom,
    topHeight: top,
    attachFloor: Boolean(source?.attachFloor ?? fallback.attachFloor),
    attachCeiling: Boolean(source?.attachCeiling ?? fallback.attachCeiling),
  };
}

export function isConvexPolygon(points, epsilon = 1e-6) {
  if (!Array.isArray(points) || points.length < 3) return false;
  let sign = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const c = points[(i + 2) % points.length];
    const cross = (b.x - a.x) * (c.z - b.z) - (b.z - a.z) * (c.x - b.x);
    if (Math.abs(cross) <= epsilon) continue;
    const current = Math.sign(cross);
    if (sign === 0) sign = current;
    else if (current !== sign) return false;
  }
  return sign !== 0;
}

const EMITTER_DEFAULTS = {
  sound: 'wind',
  distance: 24,
  radius: 4,
  volume: 100,
  height: 1.6,
};

/**
 * A sound emitter is a point in 3D space with an audible falloff:
 * `distance` is the outer threshold (gain 0), `radius` the inner one (gain
 * `volume` %), and `volume` the maximum gain in percent. `y` is the centre of
 * the cube shown by the 3D editor.
 */
export function normalizeEmitter(raw, index = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const x = Number(raw.x);
  const z = Number(raw.z);
  if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
  const y = Number(raw.y);
  const distance = Number.isFinite(Number(raw.distance))
    ? Math.max(0.1, Number(raw.distance))
    : EMITTER_DEFAULTS.distance;
  const radius = Math.min(
    Number.isFinite(Number(raw.radius)) ? Math.max(0, Number(raw.radius)) : EMITTER_DEFAULTS.radius,
    distance,
  );
  const volume = Number.isFinite(Number(raw.volume))
    ? clamp(Number(raw.volume), 0, 100)
    : EMITTER_DEFAULTS.volume;
  const sound = typeof raw.sound === 'string' && raw.sound.trim()
    ? raw.sound.trim()
    : EMITTER_DEFAULTS.sound;
  return {
    id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `emitter-${index + 1}`,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : `Излучатель ${index + 1}`,
    x,
    y: Number.isFinite(y) ? y : EMITTER_DEFAULTS.height,
    z,
    sound,
    distance,
    radius,
    volume,
  };
}

function normalizeEmitters(rawList) {
  if (!Array.isArray(rawList)) return [];
  const usedIds = new Set();
  const emitters = [];
  rawList.forEach((raw, index) => {
    const emitter = normalizeEmitter(raw, index);
    if (!emitter) return;
    while (usedIds.has(emitter.id)) emitter.id = `${emitter.id}-${index + 1}`;
    usedIds.add(emitter.id);
    emitters.push(emitter);
  });
  return emitters;
}

/**
 * Enemy archetypes. The editor exposes the labels and the game reads the
 * defaults when a level omits an optional stat. Every value can be overridden
 * per enemy in the level JSON and in the inspector.
 */
export const ENEMY_TYPES = {
  sentry: {
    label: 'Часовой',
    health: 100,
    speed: 2.6,
    damage: 9,
    attackRange: 1.6,
    attackCooldown: 1.1,
    radius: 0.36,
    height: 1.7,
    color: [0.86, 0.34, 0.24],
  },
  brute: {
    label: 'Громила',
    health: 190,
    speed: 1.8,
    damage: 18,
    attackRange: 1.9,
    attackCooldown: 1.7,
    radius: 0.52,
    height: 2.0,
    color: [0.72, 0.24, 0.18],
  },
  stalker: {
    label: 'Сталкер',
    health: 70,
    speed: 3.4,
    damage: 7,
    attackRange: 1.4,
    attackCooldown: 0.8,
    radius: 0.3,
    height: 1.5,
    color: [0.92, 0.52, 0.16],
  },
};

export const ENEMY_TYPE_IDS = Object.keys(ENEMY_TYPES);

/**
 * An enemy spawn point. `y` is the feet height (usually the sector floor);
 * the runtime manager snaps it to the actual support surface. All combat stats
 * are stored on the spawn so the editor can tune them without code changes.
 */
export function normalizeEnemy(raw, index = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const x = Number(raw.x);
  const z = Number(raw.z);
  if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
  const type = ENEMY_TYPES[raw.type] ? raw.type : 'sentry';
  const defaults = ENEMY_TYPES[type];
  const finite = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
  const y = finite(raw.y, 0);
  const yaw = finite(raw.yaw, 0);
  return {
    id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `enemy-${index + 1}`,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : `Враг ${index + 1}`,
    type,
    x,
    y,
    z,
    yaw,
    health: clamp(finite(raw.health, defaults.health), 1, 100000),
    speed: clamp(finite(raw.speed, defaults.speed), 0.1, 20),
    damage: clamp(finite(raw.damage, defaults.damage), 0, 1000),
    attackRange: clamp(finite(raw.attackRange, defaults.attackRange), 0.2, 20),
    attackCooldown: clamp(finite(raw.attackCooldown, defaults.attackCooldown), 0.05, 30),
    radius: clamp(finite(raw.radius, defaults.radius), 0.1, 3),
    height: clamp(finite(raw.height, defaults.height), 0.4, 8),
  };
}

function normalizeEnemies(rawList) {
  if (!Array.isArray(rawList)) return [];
  const usedIds = new Set();
  const enemies = [];
  rawList.forEach((raw, index) => {
    const enemy = normalizeEnemy(raw, index);
    if (!enemy) return;
    while (usedIds.has(enemy.id)) enemy.id = `${enemy.id}-${index + 1}`;
    usedIds.add(enemy.id);
    enemies.push(enemy);
  });
  return enemies;
}

export function normalizePolyhedron(raw, sector, index = 0) {
  if (!raw || typeof raw !== 'object') return null;
  let type = String(raw.type || 'prism');
  if (type === 'pyramid-up') type = 'pyramid_up';
  if (type === 'pyramid-down') type = 'pyramid_down';
  if (!POLYHEDRON_TYPES.includes(type)) type = 'prism';
  const isProfile = type === 'profile';

  const polygon = isProfile ? normalizeProfilePolygon(raw.polygon) : cleanPolygon(raw.polygon);
  if (!polygon || polygon.length < 3) {
    if (isProfile) throw new Error(`Профиль ${raw.id || '?'}: нужен выпуклый четырёхугольник.`);
    return null;
  }
  if (!isProfile && !isConvexPolygon(polygon)) {
    throw new Error(`Многогранник ${raw.id || '?'}: контур должен быть выпуклым.`);
  }

  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `solid-${index + 1}`;
  let section = null;
  if (isProfile) {
    section = normalizeSection(raw.section);
    if (!section) {
      if (raw.section !== undefined && raw.section !== null) {
        throw new Error(`Профиль ${id}: сечение должно быть выпуклым многоугольником в единичном квадрате.`);
      }
      section = defaultProfileSection();
    }
  }
  const floor = Number(sector.floorHeight) || 0;
  const ceiling = Number.isFinite(sector.ceilingHeight) ? sector.ceilingHeight : floor + 4;
  const minHeight = Math.min(floor, ceiling);
  const maxHeight = Math.max(floor, ceiling);
  const clampHeight = (value, fallback) => clamp(
    Number.isFinite(value) ? Number(value) : fallback,
    minHeight,
    maxHeight,
  );

  let bottomHeight = clampHeight(raw.bottomHeight, floor);
  let topHeight = clampHeight(raw.topHeight, Math.min(maxHeight, floor + 2.5));
  if (topHeight < bottomHeight) topHeight = bottomHeight;

  let endA = null;
  let endB = null;
  if (isProfile) {
    const fallback = {
      bottom: bottomHeight,
      top: topHeight,
      attachFloor: Boolean(raw.attachFloor),
      attachCeiling: Boolean(raw.attachCeiling),
    };
    endA = normalizeProfileEnd(raw.endA, fallback, floor, ceiling);
    endB = normalizeProfileEnd(raw.endB, fallback, floor, ceiling);
    bottomHeight = endA.bottomHeight;
    topHeight = endA.topHeight;
  }

  const center = polygon.reduce((acc, point) => {
    acc.x += point.x;
    acc.z += point.z;
    return acc;
  }, { x: 0, z: 0 });
  center.x /= polygon.length;
  center.z /= polygon.length;

  const apexRaw = raw.apex;
  let apex = { x: center.x, z: center.z };
  if (Array.isArray(apexRaw) && apexRaw.length >= 2) {
    apex = { x: Number(apexRaw[0]), z: Number(apexRaw[1]) };
  } else if (apexRaw && typeof apexRaw === 'object') {
    apex = { x: Number(apexRaw.x), z: Number(apexRaw.z) };
  }
  if (!Number.isFinite(apex.x) || !Number.isFinite(apex.z)) apex = { x: center.x, z: center.z };

  const fallbackWall = sector.wallMaterials?.[0] || sector.defaults?.wallMaterial || { texture: 'brick_red' };
  const materialCount = isProfile ? section.length : polygon.length;
  const wallMaterials = Array.from({ length: materialCount }, (_, edgeIndex) => {
    const source = Array.isArray(raw.wallMaterials) ? raw.wallMaterials[edgeIndex] : null;
    return normalizeMaterial(source || raw.wallMaterial || sector.wallMaterials?.[edgeIndex] || fallbackWall, fallbackWall);
  });
  const endMaterials = isProfile
    ? [
      normalizeMaterial(
        (Array.isArray(raw.endMaterials) ? raw.endMaterials[0] : null) || raw.topMaterial || sector.ceilingMaterial,
        sector.ceilingMaterial || fallbackWall,
      ),
      normalizeMaterial(
        (Array.isArray(raw.endMaterials) ? raw.endMaterials[1] : null) || raw.bottomMaterial || sector.floorMaterial,
        sector.floorMaterial || fallbackWall,
      ),
    ]
    : null;

  return {
    id,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : `Тело ${index + 1}`,
    type,
    polygon,
    ...(isProfile ? { section, endMaterials, endA, endB } : {}),
    apex,
    bottomHeight,
    topHeight,
    attachFloor: isProfile ? endA.attachFloor : Boolean(raw.attachFloor),
    attachCeiling: isProfile ? endA.attachCeiling : Boolean(raw.attachCeiling),
    wallMaterials,
    topMaterial: normalizeMaterial(raw.topMaterial || sector.ceilingMaterial, sector.ceilingMaterial),
    bottomMaterial: normalizeMaterial(raw.bottomMaterial || sector.floorMaterial, sector.floorMaterial),
  };
}

export function edgeKey(x1, z1, x2, z2) {
  const a = pointKey(x1, z1);
  const b = pointKey(x2, z2);
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

function clonePoint(point) {
  if (Array.isArray(point)) return { x: Number(point[0]), z: Number(point[1]) };
  return { x: Number(point.x), z: Number(point.z) };
}

function cleanPolygon(points) {
  const result = [];
  for (const raw of points || []) {
    const point = clonePoint(raw);
    if (!Number.isFinite(point.x) || !Number.isFinite(point.z)) continue;
    const previous = result[result.length - 1];
    if (previous && Math.abs(previous.x - point.x) < 1e-6 && Math.abs(previous.z - point.z) < 1e-6) {
      continue;
    }
    result.push(point);
  }
  if (result.length > 1) {
    const first = result[0];
    const last = result[result.length - 1];
    if (Math.abs(first.x - last.x) < 1e-6 && Math.abs(first.z - last.z) < 1e-6) {
      result.pop();
    }
  }
  return result;
}

export class Level {
  constructor(data) {
    if (!data || !Array.isArray(data.sectors) || data.sectors.length === 0) {
      throw new Error('Файл уровня не содержит ни одного сектора.');
    }

    this.format = data.format || 'huarev-level';
    this.version = data.version || 1;
    this.name = data.name || 'БЕЗЫМЯННЫЙ УРОВЕНЬ';
    this.description = data.description || '';
    this.fog = {
      color: Array.isArray(data.fog?.color) && data.fog.color.length === 3
        ? data.fog.color.map(Number)
        : [0.023, 0.031, 0.034],
      density: Number.isFinite(data.fog?.density) ? Number(data.fog.density) : 0.012,
    };
    this.defaults = {
      floorHeight: Number.isFinite(data.defaults?.floorHeight) ? Number(data.defaults.floorHeight) : 0,
      ceilingHeight: Number.isFinite(data.defaults?.ceilingHeight) ? Number(data.defaults.ceilingHeight) : 4,
      floorMaterial: normalizeMaterial(
        data.defaults?.floorMaterial || legacyMaterial(data.defaults, 'floorTexture', 'floorMaterialParams'),
        { texture: 'asphalt' },
      ),
      ceilingMaterial: normalizeMaterial(
        data.defaults?.ceilingMaterial || legacyMaterial(data.defaults, 'ceilingTexture', 'ceilingMaterialParams'),
        { texture: 'concrete' },
      ),
      wallMaterial: normalizeMaterial(
        data.defaults?.wallMaterial || legacyMaterial(data.defaults, 'wallTexture', 'wallMaterialParams'),
        { texture: 'brick_red' },
      ),
    };
    this.player = {
      sector: data.player?.sector || data.sectors[0].id || null,
      position: Array.isArray(data.player?.position) ? data.player.position.map(Number) : null,
      yaw: Number.isFinite(data.player?.yaw) ? Number(data.player.yaw) : 0,
      pitch: Number.isFinite(data.player?.pitch) ? Number(data.player.pitch) : 0,
    };
    this.emitters = normalizeEmitters(data.emitters);
    this.enemies = normalizeEnemies(data.enemies);

    this.sectors = [];
    const usedIds = new Set();
    data.sectors.forEach((raw, index) => {
      let id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `sector-${index + 1}`;
      while (usedIds.has(id)) id = `${id}-${index + 1}`;
      usedIds.add(id);
      this.sectors.push(this.normalizeSector(raw, id));
    });

    this.portals = [];
    this.portalsBySector = [];
    this.portalBySectorEdge = [];
    this.internalOpenings = [];
    this.sharedEdgeKeys = new Set();
    this.spaces = [];
    this.spacesById = new Map();
    this.spaceOfSector = [];
    this.portalsBySpace = [];
    this.rebuildTopology();
  }

  normalizeSector(raw, id) {
    const polygon = cleanPolygon(raw.polygon);
    if (polygon.length < 3) {
      throw new Error(`Сектор ${id}: полигон должен содержать минимум 3 вершины.`);
    }
    let floorHeight = Number(raw.floorHeight);
    let ceilingHeight = Number(raw.ceilingHeight);
    if (!Number.isFinite(floorHeight)) floorHeight = this.defaults.floorHeight;
    if (!Number.isFinite(ceilingHeight)) ceilingHeight = this.defaults.ceilingHeight;
    if (ceilingHeight <= floorHeight) ceilingHeight = floorHeight + 4;

    const floorMaterial = normalizeMaterial(
      raw.floorMaterial || legacyMaterial(raw, 'floorTexture', 'floorMaterialParams'),
      this.defaults.floorMaterial,
    );
    const ceilingMaterial = normalizeMaterial(
      raw.ceilingMaterial || legacyMaterial(raw, 'ceilingTexture', 'ceilingMaterialParams'),
      this.defaults.ceilingMaterial,
    );
    const wallFallback = normalizeMaterial(
      raw.wallMaterial || legacyMaterial(raw, 'wallTexture', 'wallMaterialParams'),
      this.defaults.wallMaterial,
    );
    const legacyWallTextures = Array.isArray(raw.wallTextures) ? raw.wallTextures : [];
    const wallMaterials = Array.from({ length: polygon.length }, (_, index) => {
      const material = Array.isArray(raw.wallMaterials) ? raw.wallMaterials[index] : null;
      if (material) return normalizeMaterial(material, wallFallback);
      const legacyTexture = legacyWallTextures[index];
      if (typeof legacyTexture === 'string' && legacyTexture) {
        const legacyParams = Array.isArray(raw.wallMaterialParams) ? raw.wallMaterialParams[index] : null;
        return normalizeMaterial({ ...(legacyParams || {}), texture: legacyTexture }, wallFallback);
      }
      return cloneMaterial(wallFallback);
    });
    const upperDefault = raw.wallUpperMaterial
      ? normalizeMaterial(raw.wallUpperMaterial, wallFallback)
      : null;
    const lowerDefault = raw.wallLowerMaterial
      ? normalizeMaterial(raw.wallLowerMaterial, wallFallback)
      : null;
    const wallUpperMaterials = Array.from({ length: polygon.length }, (_, index) => {
      const source = Array.isArray(raw.wallUpperMaterials) ? raw.wallUpperMaterials[index] : null;
      return normalizeMaterial(source || upperDefault || wallMaterials[index], wallMaterials[index]);
    });
    const wallLowerMaterials = Array.from({ length: polygon.length }, (_, index) => {
      const source = Array.isArray(raw.wallLowerMaterials) ? raw.wallLowerMaterials[index] : null;
      return normalizeMaterial(source || lowerDefault || wallMaterials[index], wallMaterials[index]);
    });

    const sector = {
      id,
      name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : `Сектор ${id}`,
      floorHeight,
      ceilingHeight,
      floorMaterial,
      ceilingMaterial,
      wallMaterials,
      wallUpperMaterials,
      wallLowerMaterials,
      panorama: typeof raw.panorama === 'string' && raw.panorama ? raw.panorama : null,
      group: typeof raw.group === 'string' && raw.group.trim() ? raw.group.trim() : null,
      polygon,
      polyhedra: [],
    };
    const usedSolidIds = new Set();
    const rawPolyhedra = Array.isArray(raw.polyhedra) ? raw.polyhedra : [];
    rawPolyhedra.forEach((rawSolid, solidIndex) => {
      const solid = normalizePolyhedron(rawSolid, sector, solidIndex);
      if (!solid) return;
      while (usedSolidIds.has(solid.id)) solid.id = `${solid.id}-${solidIndex + 1}`;
      usedSolidIds.add(solid.id);
      sector.polyhedra.push(solid);
    });
    return sector;
  }

  getProfileEnds(polyhedron, sector) {
    const floor = sector.floorHeight;
    const ceiling = sector.ceilingHeight;
    const resolve = (end) => {
      let bottom = end.attachFloor ? floor : clamp(end.bottomHeight, floor, ceiling);
      let top = end.attachCeiling ? ceiling : clamp(end.topHeight, floor, ceiling);
      if (top < bottom) {
        if (end.attachFloor && !end.attachCeiling) top = bottom;
        else if (end.attachCeiling && !end.attachFloor) bottom = top;
        else top = bottom;
      }
      return { bottom, top };
    };
    return { a: resolve(polyhedron.endA), b: resolve(polyhedron.endB) };
  }

  getPolyhedronHeights(polyhedron, sector) {
    if (polyhedron.type === 'profile' && polyhedron.endA && polyhedron.endB) {
      const ends = this.getProfileEnds(polyhedron, sector);
      return {
        bottom: Math.min(ends.a.bottom, ends.b.bottom),
        top: Math.max(ends.a.top, ends.b.top),
      };
    }
    const floor = sector.floorHeight;
    const ceiling = sector.ceilingHeight;
    let bottom = polyhedron.attachFloor ? floor : clamp(polyhedron.bottomHeight, floor, ceiling);
    let top = polyhedron.attachCeiling ? ceiling : clamp(polyhedron.topHeight, floor, ceiling);
    if (bottom > top) {
      if (polyhedron.attachFloor && !polyhedron.attachCeiling) top = bottom;
      else if (polyhedron.attachCeiling && !polyhedron.attachFloor) bottom = top;
      else top = bottom;
    }
    return { bottom, top };
  }

  rebuildTopology() {
    this.portals = [];
    this.portalsBySector = this.sectors.map(() => []);
    this.portalBySectorEdge = this.sectors.map((sector) => new Array(sector.polygon.length).fill(null));
    this.internalOpenings = this.sectors.map((sector) => new Array(sector.polygon.length).fill(null));
    this.internalBoundaries = this.sectors.map((sector) => new Array(sector.polygon.length).fill(false));
    this.sharedEdgeKeys = new Set();

    const edges = new Map();

    this.sectors.forEach((sector, sectorIndex) => {
      const polygon = sector.polygon;
      for (let edgeIndex = 0; edgeIndex < polygon.length; edgeIndex++) {
        const a = polygon[edgeIndex];
        const b = polygon[(edgeIndex + 1) % polygon.length];
        if (Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.z - b.z) < 1e-6) continue;
        const key = edgeKey(a.x, a.z, b.x, b.z);
        let record = edges.get(key);
        if (!record) {
          record = { key, x1: a.x, z1: a.z, x2: b.x, z2: b.z, owners: [] };
          edges.set(key, record);
        }
        record.owners.push({ sectorIndex, edgeIndex });
      }
    });

    for (const record of edges.values()) {
      if (record.owners.length < 2) continue;
      this.sharedEdgeKeys.add(record.key);

      for (let i = 0; i < record.owners.length; i++) {
        for (let j = i + 1; j < record.owners.length; j++) {
          const a = record.owners[i];
          const b = record.owners[j];
          const sectorA = this.sectors[a.sectorIndex];
          const sectorB = this.sectors[b.sectorIndex];
          const openingFloor = Math.max(sectorA.floorHeight, sectorB.floorHeight);
          const openingCeiling = Math.min(sectorA.ceilingHeight, sectorB.ceilingHeight);
          const sameGroup = sectorA.group && sectorA.group === sectorB.group;
          if (sameGroup) {
            this.internalBoundaries[a.sectorIndex][a.edgeIndex] = true;
            this.internalBoundaries[b.sectorIndex][b.edgeIndex] = true;
            if (openingCeiling - openingFloor > 1e-4) {
              const openingA = { floorHeight: openingFloor, ceilingHeight: openingCeiling, neighborIndex: b.sectorIndex };
              const openingB = { floorHeight: openingFloor, ceilingHeight: openingCeiling, neighborIndex: a.sectorIndex };
              this.internalOpenings[a.sectorIndex][a.edgeIndex] = openingA;
              this.internalOpenings[b.sectorIndex][b.edgeIndex] = openingB;
            }
            continue;
          }
          if (openingCeiling - openingFloor <= 1e-4) continue;

          const portal = {
            id: `portal-${a.sectorIndex}-${a.edgeIndex}-${b.sectorIndex}-${b.edgeIndex}`,
            aIndex: a.sectorIndex,
            bIndex: b.sectorIndex,
            edgeA: a.edgeIndex,
            edgeB: b.edgeIndex,
            x1: record.x1,
            z1: record.z1,
            x2: record.x2,
            z2: record.z2,
            floorHeight: openingFloor,
            ceilingHeight: openingCeiling,
          };
          const portalIndex = this.portals.push(portal) - 1;
          portal.index = portalIndex;
          this.portalsBySector[a.sectorIndex].push(portal);
          this.portalsBySector[b.sectorIndex].push(portal);
          this.portalBySectorEdge[a.sectorIndex][a.edgeIndex] = portal;
          this.portalBySectorEdge[b.sectorIndex][b.edgeIndex] = portal;
        }
      }
    }

    this.spaces = [];
    this.spacesById = new Map();
    this.spaceOfSector = new Array(this.sectors.length).fill(-1);
    this.sectors.forEach((sector, sectorIndex) => {
      const key = sector.group ? `group:${sector.group}` : `sector:${sector.id}`;
      let space = this.spacesById.get(key);
      if (!space) {
        space = {
          id: key,
          group: sector.group || null,
          sectors: [],
        };
        this.spacesById.set(key, space);
        this.spaces.push(space);
      }
      this.spaceOfSector[sectorIndex] = this.spaces.indexOf(space);
      space.sectors.push(sectorIndex);
    });
    this.portalsBySpace = this.spaces.map(() => []);
    for (const portal of this.portals) {
      portal.spaceA = this.spaceOfSector[portal.aIndex];
      portal.spaceB = this.spaceOfSector[portal.bIndex];
      this.portalsBySpace[portal.spaceA]?.push(portal);
      this.portalsBySpace[portal.spaceB]?.push(portal);
    }
  }

  getSectorById(id) {
    return this.sectors.find((sector) => sector.id === id) || null;
  }

  getSectorIndexById(id) {
    return this.sectors.findIndex((sector) => sector.id === id);
  }

  findSectorIndexAt(x, z) {
    for (let i = 0; i < this.sectors.length; i++) {
      if (pointInPolygon(x, z, this.sectors[i].polygon)) return i;
    }
    return -1;
  }

  findSectorAt(x, z) {
    const index = this.findSectorIndexAt(x, z);
    return index >= 0 ? this.sectors[index] : null;
  }

  findNearestSectorIndex(x, z) {
    let best = -1;
    let bestDistance = Infinity;
    for (let i = 0; i < this.sectors.length; i++) {
      const polygon = this.sectors[i].polygon;
      let cx = 0;
      let cz = 0;
      for (const point of polygon) {
        cx += point.x;
        cz += point.z;
      }
      cx /= polygon.length;
      cz /= polygon.length;
      const distance = (cx - x) ** 2 + (cz - z) ** 2;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = i;
      }
    }
    return best;
  }

  isEdgeShared(sectorIndex, edgeIndex) {
    const sector = this.sectors[sectorIndex];
    if (!sector) return false;
    const a = sector.polygon[edgeIndex];
    const b = sector.polygon[(edgeIndex + 1) % sector.polygon.length];
    return this.sharedEdgeKeys.has(edgeKey(a.x, a.z, b.x, b.z));
  }

  getPortalForEdge(sectorIndex, edgeIndex) {
    return this.portalBySectorEdge[sectorIndex]?.[edgeIndex] || null;
  }

  isInternalEdge(sectorIndex, edgeIndex) {
    return Boolean(this.internalBoundaries[sectorIndex]?.[edgeIndex]);
  }

  getSpaceForSector(sectorIndex) {
    const spaceIndex = this.spaceOfSector[sectorIndex];
    return spaceIndex >= 0 ? this.spaces[spaceIndex] : null;
  }

  getSpaceIndexForSector(sectorIndex) {
    return this.spaceOfSector[sectorIndex] ?? -1;
  }

  getWallMaterial(sector, edgeIndex, part = 'main') {
    if (part === 'upper') {
      return sector.wallUpperMaterials?.[edgeIndex]
        || sector.wallUpperMaterials?.[0]
        || sector.wallMaterials[edgeIndex]
        || this.defaults.wallMaterial;
    }
    if (part === 'lower') {
      return sector.wallLowerMaterials?.[edgeIndex]
        || sector.wallLowerMaterials?.[0]
        || sector.wallMaterials[edgeIndex]
        || this.defaults.wallMaterial;
    }
    return sector.wallMaterials[edgeIndex] || sector.wallMaterials[0] || this.defaults.wallMaterial;
  }

  getSurfaceMaterial(sector, surface, edgeIndex = -1, part = 'main') {
    if (surface === 'floor') return sector.floorMaterial;
    if (surface === 'ceiling') return sector.ceilingMaterial;
    if (surface === 'wall') return this.getWallMaterial(sector, edgeIndex, part);
    return null;
  }

  /**
   * Returns the solid vertical intervals of a sector edge. A shared edge has
   * a portal opening between the two floor/ceiling ranges, so only the sill
   * and/or lintel remain solid.
   */
  getWallSections(sectorIndex, edgeIndex) {
    const sector = this.sectors[sectorIndex];
    if (!sector) return [];
    const opening = this.getPortalForEdge(sectorIndex, edgeIndex)
      || this.internalOpenings[sectorIndex]?.[edgeIndex];
    if (!opening) {
      return [{ floor: sector.floorHeight, ceiling: sector.ceilingHeight, part: 'main' }];
    }
    const sections = [];
    if (opening.floorHeight > sector.floorHeight + 1e-4) {
      sections.push({ floor: sector.floorHeight, ceiling: opening.floorHeight, part: 'lower' });
    }
    if (sector.ceilingHeight > opening.ceilingHeight + 1e-4) {
      sections.push({ floor: opening.ceilingHeight, ceiling: sector.ceilingHeight, part: 'upper' });
    }
    return sections;
  }

  getOtherSide(portal, sectorIndex) {
    return portal.aIndex === sectorIndex ? portal.bIndex : portal.aIndex;
  }

  getOtherSpace(portal, spaceIndex) {
    return portal.spaceA === spaceIndex ? portal.spaceB : portal.spaceA;
  }

  nextGroupId() {
    const used = new Set(this.sectors.map((sector) => sector.group).filter(Boolean));
    let index = 1;
    let id = `group-${index}`;
    while (used.has(id)) {
      index += 1;
      id = `group-${index}`;
    }
    return id;
  }

  getBounds() {
    if (this.sectors.length === 0) {
      return { minX: 0, minZ: 0, maxX: 0, maxZ: 0 };
    }
    let minX = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxZ = -Infinity;
    for (const sector of this.sectors) {
      for (const point of sector.polygon) {
        minX = Math.min(minX, point.x);
        minZ = Math.min(minZ, point.z);
        maxX = Math.max(maxX, point.x);
        maxZ = Math.max(maxZ, point.z);
      }
    }
    return { minX, minZ, maxX, maxZ };
  }

  getCenter() {
    const bounds = this.getBounds();
    return {
      x: (bounds.minX + bounds.maxX) * 0.5,
      z: (bounds.minZ + bounds.maxZ) * 0.5,
    };
  }

  getSectorCenter(sector) {
    let x = 0;
    let z = 0;
    for (const point of sector.polygon) {
      x += point.x;
      z += point.z;
    }
    return { x: x / sector.polygon.length, z: z / sector.polygon.length };
  }

  createSector({
    polygon,
    floorHeight,
    ceilingHeight,
    floorMaterial,
    ceilingMaterial,
    wallMaterials,
    wallUpperMaterials,
    wallLowerMaterials,
    floorTexture,
    ceilingTexture,
    wallTexture,
    panorama = null,
    group = null,
    name,
  } = {}) {
    const points = cleanPolygon(polygon || []);
    if (points.length < 3) throw new Error('Для нового сектора нужно минимум 3 вершины.');

    const id = this.nextSectorId();
    const fallbackFloor = floorMaterial || (floorTexture ? { texture: floorTexture } : this.defaults.floorMaterial);
    const fallbackCeiling = ceilingMaterial || (ceilingTexture ? { texture: ceilingTexture } : this.defaults.ceilingMaterial);
    const fallbackWall = wallMaterials?.[0] || (wallTexture ? { texture: wallTexture } : this.defaults.wallMaterial);
    const sector = this.normalizeSector({
      id,
      name: name || `Сектор ${this.sectors.length + 1}`,
      floorHeight: floorHeight ?? this.defaults.floorHeight,
      ceilingHeight: ceilingHeight ?? this.defaults.ceilingHeight,
      floorMaterial: fallbackFloor,
      ceilingMaterial: fallbackCeiling,
      wallMaterial: fallbackWall,
      wallMaterials: Array.from({ length: points.length }, (_, index) => (
        wallMaterials?.[index] || wallMaterials?.[0] || fallbackWall
      )),
      wallUpperMaterials: Array.from({ length: points.length }, (_, index) => (
        wallUpperMaterials?.[index] || wallUpperMaterials?.[0] || wallMaterials?.[index] || fallbackWall
      )),
      wallLowerMaterials: Array.from({ length: points.length }, (_, index) => (
        wallLowerMaterials?.[index] || wallLowerMaterials?.[0] || wallMaterials?.[index] || fallbackWall
      )),
      panorama,
      group,
      polygon: points,
    }, id);
    this.sectors.push(sector);
    this.rebuildTopology();
    return sector;
  }

  nextPolyhedronId(sector) {
    const used = new Set((sector.polyhedra || []).map((solid) => solid.id));
    let index = 1;
    let id = `solid-${index}`;
    while (used.has(id)) {
      index += 1;
      id = `solid-${index}`;
    }
    return id;
  }

  createPolyhedron(sectorId, type = 'prism', options = {}) {
    const sector = this.getSectorById(sectorId);
    if (!sector) throw new Error('Сектор для многогранника не найден.');
    const polygon = cleanPolygon(options.polygon || sector.polygon);
    if (polygon.length < 3) throw new Error('Многограннику нужен полигон минимум из 3 вершин.');
    const id = this.nextPolyhedronId(sector);
    const solid = normalizePolyhedron({
      ...options,
      id,
      type,
      polygon,
      bottomHeight: options.bottomHeight ?? sector.floorHeight,
      topHeight: options.topHeight ?? Math.min(sector.ceilingHeight, sector.floorHeight + 2.5),
      attachFloor: options.attachFloor ?? true,
      attachCeiling: options.attachCeiling ?? false,
      wallMaterial: options.wallMaterial || sector.wallMaterials[0],
      topMaterial: options.topMaterial || sector.ceilingMaterial,
      bottomMaterial: options.bottomMaterial || sector.floorMaterial,
    }, sector, (sector.polyhedra || []).length);
    if (!solid) throw new Error('Не удалось создать многогранник.');
    sector.polyhedra.push(solid);
    return solid;
  }

  movePolyhedronToSector(oldSectorId, polyhedronId, newSectorId) {
    const source = this.getSectorById(oldSectorId);
    const target = this.getSectorById(newSectorId);
    if (!source || !target || source === target) return null;
    const index = source.polyhedra.findIndex((solid) => solid.id === polyhedronId);
    if (index < 0) return null;
    const solid = source.polyhedra[index];
    const previousId = solid.id;
    const idTaken = target.polyhedra.some((item) => item.id === solid.id);
    const nextId = idTaken ? this.nextPolyhedronId(target) : solid.id;
    source.polyhedra.splice(index, 1);
    solid.id = nextId;
    target.polyhedra.push(solid);
    return {
      solid,
      oldSectorId,
      newSectorId,
      oldId: previousId,
      newId: nextId,
    };
  }

  removePolyhedronById(sectorId, polyhedronId) {
    const sector = this.getSectorById(sectorId);
    if (!sector) return false;
    const before = sector.polyhedra.length;
    sector.polyhedra = sector.polyhedra.filter((solid) => solid.id !== polyhedronId);
    return sector.polyhedra.length !== before;
  }

  getEmitterById(id) {
    return this.emitters.find((emitter) => emitter.id === id) || null;
  }

  nextEmitterId() {
    const used = new Set(this.emitters.map((emitter) => emitter.id));
    let index = this.emitters.length + 1;
    let id = `emitter-${index}`;
    while (used.has(id)) {
      index += 1;
      id = `emitter-${index}`;
    }
    return id;
  }

  createEmitter(options = {}) {
    const usedNames = new Set(this.emitters.map((emitter) => emitter.name));
    let nameIndex = this.emitters.length + 1;
    let name = `Излучатель ${nameIndex}`;
    while (usedNames.has(name)) {
      nameIndex += 1;
      name = `Излучатель ${nameIndex}`;
    }
    const emitter = normalizeEmitter({
      ...EMITTER_DEFAULTS,
      ...options,
      id: this.nextEmitterId(),
      name: options.name || name,
    }, this.emitters.length);
    if (!emitter) throw new Error('Излучателю нужны координаты X и Z.');
    this.emitters.push(emitter);
    return emitter;
  }

  removeEmitterById(id) {
    const index = this.emitters.findIndex((emitter) => emitter.id === id);
    if (index < 0) return false;
    this.emitters.splice(index, 1);
    return true;
  }

  getEnemyById(id) {
    return this.enemies.find((enemy) => enemy.id === id) || null;
  }

  nextEnemyId() {
    const used = new Set(this.enemies.map((enemy) => enemy.id));
    let index = this.enemies.length + 1;
    let id = `enemy-${index}`;
    while (used.has(id)) {
      index += 1;
      id = `enemy-${index}`;
    }
    return id;
  }

  createEnemy(options = {}) {
    const usedNames = new Set(this.enemies.map((enemy) => enemy.name));
    let nameIndex = this.enemies.length + 1;
    let name = `Враг ${nameIndex}`;
    while (usedNames.has(name)) {
      nameIndex += 1;
      name = `Враг ${nameIndex}`;
    }
    const type = ENEMY_TYPES[options.type] ? options.type : 'sentry';
    const enemy = normalizeEnemy({
      ...ENEMY_TYPES[type],
      ...options,
      type,
      id: this.nextEnemyId(),
      name: options.name || name,
    }, this.enemies.length);
    if (!enemy) throw new Error('Врагу нужны координаты X и Z.');
    this.enemies.push(enemy);
    return enemy;
  }

  removeEnemyById(id) {
    const index = this.enemies.findIndex((enemy) => enemy.id === id);
    if (index < 0) return false;
    this.enemies.splice(index, 1);
    return true;
  }

  removeSectorById(id) {
    return this.removeSectorsByIds([id]);
  }

  removeSectorsByIds(ids) {
    const remove = new Set(ids);
    if (remove.size === 0) return false;
    const remaining = this.sectors.filter((sector) => !remove.has(sector.id));
    if (remaining.length === 0 || remaining.length === this.sectors.length) return false;
    this.sectors = remaining;
    if (remove.has(this.player.sector)) this.player.sector = this.sectors[0].id;
    this.rebuildTopology();
    return true;
  }

  nextSectorId() {
    let index = this.sectors.length + 1;
    let id = `sector-${index}`;
    const used = new Set(this.sectors.map((sector) => sector.id));
    while (used.has(id)) {
      index += 1;
      id = `sector-${index}`;
    }
    return id;
  }

  moveVertexWeld(sectorId, vertexIndex, targetX, targetZ, tolerance = 1e-4) {
    const sector = this.getSectorById(sectorId);
    if (!sector) return false;
    const source = sector.polygon[vertexIndex];
    if (!source) return false;
    const oldX = source.x;
    const oldZ = source.z;
    let moved = 0;

    for (const candidate of this.sectors) {
      for (let i = 0; i < candidate.polygon.length; i++) {
        const point = candidate.polygon[i];
        if (Math.abs(point.x - oldX) <= tolerance && Math.abs(point.z - oldZ) <= tolerance) {
          point.x = targetX;
          point.z = targetZ;
          moved += 1;
        }
      }
    }

    if (moved > 0) this.rebuildTopology();
    return moved > 0;
  }

  moveVertices(originalPositions, deltaX, deltaZ) {
    if (!originalPositions?.length) return false;
    for (const item of originalPositions) {
      const targetSector = this.sectors[item.sectorIndex];
      const point = targetSector?.polygon[item.vertexIndex];
      if (!point) continue;
      point.x = item.x + deltaX;
      point.z = item.z + deltaZ;
    }
    this.rebuildTopology();
    return true;
  }

  moveVertexGroup(sectorId, vertexIndex, originalPositions, deltaX, deltaZ) {
    const sector = this.getSectorById(sectorId);
    if (!sector || !sector.polygon[vertexIndex]) return false;
    return this.moveVertices(originalPositions, deltaX, deltaZ);
  }

  collectCoincidentVertices(sectorId, vertexIndex) {
    const sector = this.getSectorById(sectorId);
    if (!sector) return [];
    const source = sector.polygon[vertexIndex];
    if (!source) return [];
    const result = [];
    this.sectors.forEach((candidate, sectorIndex) => {
      candidate.polygon.forEach((point, i) => {
        if (Math.abs(point.x - source.x) < 1e-4 && Math.abs(point.z - source.z) < 1e-4) {
          result.push({ sectorIndex, vertexIndex: i, x: point.x, z: point.z });
        }
      });
    });
    return result;
  }

  getSectorArea(sector) {
    return Math.abs(polygonSignedArea(sector.polygon));
  }

  /**
   * Removes zero-length edges (coincident adjacent vertices) and sectors that
   * collapsed into a line. Wall, upper and lower material arrays stay aligned.
   */
  cleanupDegenerateSectors({ tolerance = 1e-4, areaEpsilon = 1e-4 } = {}) {
    let changed = false;
    const removedSectorIds = [];
    const remaining = [];

    for (const sector of this.sectors) {
      let guard = sector.polygon.length * 4 + 16;
      while (guard-- > 0) {
        const polygon = sector.polygon;
        const count = polygon.length;
        if (count < 2) break;
        let zeroEdge = -1;
        for (let i = 0; i < count; i++) {
          const a = polygon[i];
          const b = polygon[(i + 1) % count];
          if (Math.hypot(a.x - b.x, a.z - b.z) < tolerance) {
            zeroEdge = i;
            break;
          }
        }
        if (zeroEdge < 0) break;

        if (zeroEdge === count - 1) {
          polygon.pop();
          sector.wallMaterials.pop();
          sector.wallUpperMaterials.pop();
          sector.wallLowerMaterials.pop();
        } else {
          polygon.splice(zeroEdge + 1, 1);
          sector.wallMaterials.splice(zeroEdge, 1);
          sector.wallUpperMaterials.splice(zeroEdge, 1);
          sector.wallLowerMaterials.splice(zeroEdge, 1);
        }
        changed = true;
      }

      if (sector.polygon.length < 3 || Math.abs(polygonSignedArea(sector.polygon)) < areaEpsilon) {
        removedSectorIds.push(sector.id);
        changed = true;
        continue;
      }
      remaining.push(sector);
    }

    if (removedSectorIds.length > 0) {
      this.sectors = remaining;
      if (removedSectorIds.includes(this.player.sector)) {
        this.player.sector = this.sectors[0]?.id || null;
      }
    }
    if (changed) this.rebuildTopology();
    return { changed, removedSectorIds };
  }

  cleanupDegeneratePolyhedra({ tolerance = 1e-4, areaEpsilon = 1e-4 } = {}) {
    let changed = false;
    const removedSolidIds = [];
    for (const sector of this.sectors) {
      const remaining = [];
      for (const solid of sector.polyhedra || []) {
        let guard = solid.polygon.length * 4 + 8;
        while (guard-- > 0 && solid.polygon.length >= 2) {
          let zeroEdge = -1;
          for (let i = 0; i < solid.polygon.length; i++) {
            const a = solid.polygon[i];
            const b = solid.polygon[(i + 1) % solid.polygon.length];
            if (Math.hypot(a.x - b.x, a.z - b.z) < tolerance) {
              zeroEdge = i;
              break;
            }
          }
          if (zeroEdge < 0) break;
          if (zeroEdge === solid.polygon.length - 1) {
            solid.polygon.pop();
            solid.wallMaterials.pop();
          } else {
            solid.polygon.splice(zeroEdge + 1, 1);
            solid.wallMaterials.splice(zeroEdge, 1);
          }
          changed = true;
        }
        if (solid.polygon.length < 3
          || Math.abs(polygonSignedArea(solid.polygon)) < areaEpsilon) {
          removedSolidIds.push(solid.id);
          changed = true;
          continue;
        }
        remaining.push(solid);
      }
      sector.polyhedra = remaining;
    }
    return { changed, removedSolidIds };
  }

  toJSON() {
    const playerSectorExists = this.getSectorById(this.player.sector);
    return {
      format: this.format,
      version: this.version,
      name: this.name,
      description: this.description,
      fog: {
        color: [...this.fog.color],
        density: this.fog.density,
      },
      defaults: {
        ...this.defaults,
        floorMaterial: cloneMaterial(this.defaults.floorMaterial),
        ceilingMaterial: cloneMaterial(this.defaults.ceilingMaterial),
        wallMaterial: cloneMaterial(this.defaults.wallMaterial),
      },
      sectors: this.sectors.map((sector) => ({
        id: sector.id,
        name: sector.name,
        floorHeight: sector.floorHeight,
        ceilingHeight: sector.ceilingHeight,
        floorMaterial: cloneMaterial(sector.floorMaterial),
        ceilingMaterial: cloneMaterial(sector.ceilingMaterial),
        wallMaterials: sector.wallMaterials.map((material) => cloneMaterial(material)),
        wallUpperMaterials: sector.wallUpperMaterials.map((material) => cloneMaterial(material)),
        wallLowerMaterials: sector.wallLowerMaterials.map((material) => cloneMaterial(material)),
        panorama: sector.panorama,
        group: sector.group || null,
        polyhedra: (sector.polyhedra || []).map((solid) => ({
          id: solid.id,
          name: solid.name,
          type: solid.type,
          polygon: solid.polygon.map((point) => [
            Math.round(point.x * 1000) / 1000,
            Math.round(point.z * 1000) / 1000,
          ]),
          apex: [Math.round(solid.apex.x * 1000) / 1000, Math.round(solid.apex.z * 1000) / 1000],
          bottomHeight: solid.bottomHeight,
          topHeight: solid.topHeight,
          attachFloor: solid.attachFloor,
          attachCeiling: solid.attachCeiling,
          wallMaterials: solid.wallMaterials.map((material) => cloneMaterial(material)),
          topMaterial: cloneMaterial(solid.topMaterial),
          bottomMaterial: cloneMaterial(solid.bottomMaterial),
          ...(solid.type === 'profile' ? {
            section: solid.section.map((point) => [
              Math.round(point.x * 1000000) / 1000000,
              Math.round(point.y * 1000000) / 1000000,
            ]),
            endMaterials: solid.endMaterials.map((material) => cloneMaterial(material)),
            endA: { ...solid.endA },
            endB: { ...solid.endB },
          } : {}),
        })),
        polygon: sector.polygon.map((point) => [
          Math.round(point.x * 1000) / 1000,
          Math.round(point.z * 1000) / 1000,
        ]),
      })),
      player: {
        ...this.player,
        sector: playerSectorExists ? this.player.sector : this.sectors[0]?.id || null,
      },
      emitters: this.emitters.map((emitter) => ({
        id: emitter.id,
        name: emitter.name,
        x: Math.round(emitter.x * 1000) / 1000,
        y: Math.round(emitter.y * 1000) / 1000,
        z: Math.round(emitter.z * 1000) / 1000,
        sound: emitter.sound,
        distance: Math.round(emitter.distance * 1000) / 1000,
        radius: Math.round(emitter.radius * 1000) / 1000,
        volume: emitter.volume,
      })),
      enemies: this.enemies.map((enemy) => ({
        id: enemy.id,
        name: enemy.name,
        type: enemy.type,
        x: Math.round(enemy.x * 1000) / 1000,
        y: Math.round(enemy.y * 1000) / 1000,
        z: Math.round(enemy.z * 1000) / 1000,
        yaw: Math.round(enemy.yaw * 1000) / 1000,
        health: Math.round(enemy.health * 1000) / 1000,
        speed: Math.round(enemy.speed * 1000) / 1000,
        damage: Math.round(enemy.damage * 1000) / 1000,
        attackRange: Math.round(enemy.attackRange * 1000) / 1000,
        attackCooldown: Math.round(enemy.attackCooldown * 1000) / 1000,
        radius: Math.round(enemy.radius * 1000) / 1000,
        height: Math.round(enemy.height * 1000) / 1000,
      })),
    };
  }
}

export function validateLevelData(data) {
  if (!data || typeof data !== 'object') return 'Уровень не является JSON-объектом.';
  if (!Array.isArray(data.sectors) || data.sectors.length === 0) return 'В уровне нет секторов.';
  for (const sector of data.sectors) {
    if (!Array.isArray(sector.polygon) || sector.polygon.length < 3) {
      return `Сектор ${sector.id || '?'}: полигон должен содержать минимум 3 вершины.`;
    }
    if (!(Number(sector.ceilingHeight) > Number(sector.floorHeight))) {
      return `Сектор ${sector.id || '?'}: потолок должен быть выше пола.`;
    }
    if (Array.isArray(sector.polyhedra)) {
      for (const solid of sector.polyhedra) {
        if (!Array.isArray(solid.polygon) || solid.polygon.length < 3) {
          return `Сектор ${sector.id || '?'}: многогранник ${solid.id || '?'} должен иметь минимум 3 вершины.`;
        }
        if (solid.type === 'profile') {
          if (solid.polygon.length !== 4) {
            return `Сектор ${sector.id || '?'}: профиль ${solid.id || '?'} должен иметь 4 вершины.`;
          }
          if (!Array.isArray(solid.section) || solid.section.length < 3) {
            return `Сектор ${sector.id || '?'}: профиль ${solid.id || '?'} должен иметь сечение минимум из 3 вершин.`;
          }
          const section = normalizeSection(solid.section);
          if (!section) {
            return `Сектор ${sector.id || '?'}: сечение профиля ${solid.id || '?'} должно быть выпуклым.`;
          }
          if (!isConvexPolygon(solid.polygon.map((point) => (
            Array.isArray(point) ? { x: point[0], z: point[1] } : point
          )))) {
            return `Сектор ${sector.id || '?'}: контур профиля ${solid.id || '?'} должен быть выпуклым.`;
          }
          continue;
        }
        if (!isConvexPolygon(solid.polygon.map((point) => (
          Array.isArray(point) ? { x: point[0], z: point[1] } : point
        )))) {
          return `Сектор ${sector.id || '?'}: многогранник ${solid.id || '?'} должен быть выпуклым.`;
        }
      }
    }
  }
  if (data.emitters !== undefined) {
    if (!Array.isArray(data.emitters)) return 'Поле emitters должно быть массивом.';
    for (const emitter of data.emitters) {
      if (!emitter || typeof emitter !== 'object') return 'Излучатель звука должен быть объектом.';
      if (!Number.isFinite(Number(emitter.x)) || !Number.isFinite(Number(emitter.z))) {
        return `Излучатель ${emitter.id || '?'}: нужны числовые координаты x и z.`;
      }
      if (emitter.sound !== undefined && typeof emitter.sound !== 'string') {
        return `Излучатель ${emitter.id || '?'}: поле sound должно быть строкой.`;
      }
    }
  }
  if (data.enemies !== undefined) {
    if (!Array.isArray(data.enemies)) return 'Поле enemies должно быть массивом.';
    for (const enemy of data.enemies) {
      if (!enemy || typeof enemy !== 'object') return 'Враг должен быть объектом.';
      if (!Number.isFinite(Number(enemy.x)) || !Number.isFinite(Number(enemy.z))) {
        return `Враг ${enemy.id || '?'}: нужны числовые координаты x и z.`;
      }
      if (enemy.type !== undefined && typeof enemy.type !== 'string') {
        return `Враг ${enemy.id || '?'}: поле type должно быть строкой.`;
      }
      for (const field of ['y', 'yaw', 'health', 'speed', 'damage', 'attackRange', 'attackCooldown', 'radius', 'height']) {
        if (enemy[field] !== undefined && !Number.isFinite(Number(enemy[field]))) {
          return `Враг ${enemy.id || '?'}: поле ${field} должно быть числом.`;
        }
      }
    }
  }
  return null;
}

export function isPolygonClockwise(points) {
  return polygonSignedArea(points) >= 0;
}
