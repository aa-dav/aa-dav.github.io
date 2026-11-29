import { pointInPolygon, polygonSignedArea } from './math.js';

const HIT_EPSILON = 0.02;
const TIE_EPSILON = 0.01;

export function surfaceLabel(surface, edgeIndex = -1, part = 'main') {
  if (surface === 'floor') return 'ПОЛ';
  if (surface === 'ceiling') return 'ПОТОЛОК';
  if (part === 'upper') return `СТЕНА ${edgeIndex + 1} · НАД ДВЕРЬЮ`;
  if (part === 'lower') return `СТЕНА ${edgeIndex + 1} · ПОД ДВЕРЬЮ`;
  return `СТЕНА ${edgeIndex + 1}`;
}

/**
 * Finds the nearest renderable surface under a ray. The test covers every
 * sector, so a ray can pass through a portal and target the wall/floor of the
 * adjacent room instead of stopping at the invisible portal plane.
 */
export function raycastSurface(level, origin, direction, maxDistance = 200) {
  const ox = origin[0];
  const oy = origin[1];
  const oz = origin[2];
  const dx = direction[0];
  const dy = direction[1];
  const dz = direction[2];
  let best = null;

  const consider = (candidate) => {
    if (candidate.distance <= HIT_EPSILON || candidate.distance > maxDistance) return;
    if (!best
      || candidate.distance < best.distance - TIE_EPSILON
      || (Math.abs(candidate.distance - best.distance) <= TIE_EPSILON
        && candidate.frontFacing
        && !best.frontFacing)) {
      best = candidate;
    }
  };

  for (let sectorIndex = 0; sectorIndex < level.sectors.length; sectorIndex++) {
    const sector = level.sectors[sectorIndex];

    if (Math.abs(dy) > 1e-8) {
      for (const surface of ['floor', 'ceiling']) {
        const planeY = surface === 'floor' ? sector.floorHeight : sector.ceilingHeight;
        const t = (planeY - oy) / dy;
        if (t <= HIT_EPSILON || t > maxDistance) continue;
        const x = ox + dx * t;
        const z = oz + dz * t;
        if (!pointInPolygon(x, z, sector.polygon)) continue;
        const normal = surface === 'floor' ? [0, 1, 0] : [0, -1, 0];
        consider({
          sectorIndex,
          sectorId: sector.id,
          sectorName: sector.name,
          surface,
          edgeIndex: -1,
          material: level.getSurfaceMaterial(sector, surface),
          distance: t,
          point: [x, planeY, z],
          normal,
          frontFacing: normal[1] * dy < 0,
          label: surfaceLabel(surface),
        });
      }
    }

    const orientation = polygonSignedArea(sector.polygon) >= 0 ? 1 : -1;
    for (let edgeIndex = 0; edgeIndex < sector.polygon.length; edgeIndex++) {
      const a = sector.polygon[edgeIndex];
      const b = sector.polygon[(edgeIndex + 1) % sector.polygon.length];
      const ex = b.x - a.x;
      const ez = b.z - a.z;
      const edgeLength = Math.hypot(ex, ez);
      if (edgeLength < 1e-6) continue;

      const nx = (orientation * -ez) / edgeLength;
      const nz = (orientation * ex) / edgeLength;
      const denominator = nx * dx + nz * dz;
      if (Math.abs(denominator) < 1e-8) continue;

      const t = -(nx * (ox - a.x) + nz * (oz - a.z)) / denominator;
      if (t <= HIT_EPSILON || t > maxDistance) continue;

      const x = ox + dx * t;
      const y = oy + dy * t;
      const z = oz + dz * t;
      const along = ((x - a.x) * ex + (z - a.z) * ez) / (edgeLength * edgeLength);
      if (along < -1e-5 || along > 1 + 1e-5) continue;

      const sections = level.getWallSections(sectorIndex, edgeIndex);
      let hitSection = null;
      for (const section of sections) {
        if (y >= section.floor - 1e-4 && y <= section.ceiling + 1e-4) {
          hitSection = section;
          break;
        }
      }
      if (!hitSection) continue;
      const part = hitSection.part || 'main';

      consider({
        sectorIndex,
        sectorId: sector.id,
        sectorName: sector.name,
        surface: 'wall',
        wallPart: part,
        edgeIndex,
        material: level.getWallMaterial(sector, edgeIndex, part),
        distance: t,
        point: [x, y, z],
        normal: [nx, 0, nz],
        frontFacing: nx * dx + nz * dz < 0,
        label: surfaceLabel('wall', edgeIndex, part),
      });
    }
  }

  return best;
}

export function describeHit(hit) {
  if (!hit) return 'НЕТ ПОВЕРХНОСТИ ПОД ПРИЦЕЛОМ';
  return `${hit.sectorName.toUpperCase()} · ${hit.label} · ${hit.material.texture.toUpperCase()}`;
}
