import { clamp, pointInPolygon, polygonSignedArea } from './math.js';

const TOPOLOGY_PRECISION = 1000;
const MATERIAL_SCALE_MIN = 0.05;
const MATERIAL_SCALE_MAX = 20;

export function cloneMaterial(material) {
  return {
    texture: material?.texture || 'concrete',
    scale: Number.isFinite(material?.scale) ? Number(material.scale) : 1,
    offsetU: Number.isFinite(material?.offsetU) ? Number(material.offsetU) : 0,
    offsetV: Number.isFinite(material?.offsetV) ? Number(material.offsetV) : 0,
    rotation: Number.isFinite(material?.rotation) ? Number(material.rotation) : 0,
  };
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
  const texture = typeof raw === 'string'
    ? raw
    : (typeof source.texture === 'string' && source.texture ? source.texture : fallbackMaterial.texture);
  const scale = Number.isFinite(source.scale) ? Number(source.scale) : fallbackMaterial.scale;
  const offsetU = Number.isFinite(source.offsetU) ? Number(source.offsetU) : fallbackMaterial.offsetU;
  const offsetV = Number.isFinite(source.offsetV) ? Number(source.offsetV) : fallbackMaterial.offsetV;
  const rotation = Number.isFinite(source.rotation) ? Number(source.rotation) : fallbackMaterial.rotation;

  return {
    texture,
    scale: clamp(scale, MATERIAL_SCALE_MIN, MATERIAL_SCALE_MAX),
    offsetU,
    offsetV,
    rotation: clamp(rotation, -1080, 1080),
  };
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
    this.sharedEdgeKeys = new Set();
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

    return {
      id,
      name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : `Сектор ${id}`,
      floorHeight,
      ceilingHeight,
      floorMaterial,
      ceilingMaterial,
      wallMaterials,
      wallUpperMaterials,
      wallLowerMaterials,
      polygon,
    };
  }

  rebuildTopology() {
    this.portals = [];
    this.portalsBySector = this.sectors.map(() => []);
    this.portalBySectorEdge = this.sectors.map((sector) => new Array(sector.polygon.length).fill(null));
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
    const portal = this.getPortalForEdge(sectorIndex, edgeIndex);
    if (!portal) {
      return [{ floor: sector.floorHeight, ceiling: sector.ceilingHeight, part: 'main' }];
    }
    const sections = [];
    if (portal.floorHeight > sector.floorHeight + 1e-4) {
      sections.push({ floor: sector.floorHeight, ceiling: portal.floorHeight, part: 'lower' });
    }
    if (sector.ceilingHeight > portal.ceilingHeight + 1e-4) {
      sections.push({ floor: portal.ceilingHeight, ceiling: sector.ceilingHeight, part: 'upper' });
    }
    return sections;
  }

  getOtherSide(portal, sectorIndex) {
    return portal.aIndex === sectorIndex ? portal.bIndex : portal.aIndex;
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
      polygon: points,
    }, id);
    this.sectors.push(sector);
    this.rebuildTopology();
    return sector;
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
        polygon: sector.polygon.map((point) => [
          Math.round(point.x * 1000) / 1000,
          Math.round(point.z * 1000) / 1000,
        ]),
      })),
      player: {
        ...this.player,
        sector: playerSectorExists ? this.player.sector : this.sectors[0]?.id || null,
      },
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
  }
  return null;
}

export function isPolygonClockwise(points) {
  return polygonSignedArea(points) >= 0;
}
