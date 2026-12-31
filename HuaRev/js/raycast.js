import { pointInPolygon, polygonSignedArea } from './math.js';
import { getPolyhedronFaces, triangulatePolygon } from './geometry.js';

const HIT_EPSILON = 0.02;
const TIE_EPSILON = 0.01;
const EMITTER_HALF_SIZE = 0.31;

/** Ray vs the axis-aligned cube drawn around a sound emitter (editor gizmo). */
export function raycastEmitters(level, origin, direction, maxDistance = 200) {
  if (!Array.isArray(level.emitters) || level.emitters.length === 0) return null;
  let best = null;
  for (const emitter of level.emitters) {
    const distance = rayBoxDistance(
      origin,
      direction,
      emitter.x,
      emitter.y,
      emitter.z,
      EMITTER_HALF_SIZE,
    );
    if (distance === null || distance > maxDistance || distance <= HIT_EPSILON) continue;
    if (!best || distance < best.distance) {
      best = {
        kind: 'emitter',
        emitter,
        distance,
        point: [
          origin[0] + direction[0] * distance,
          origin[1] + direction[1] * distance,
          origin[2] + direction[2] * distance,
        ],
      };
    }
  }
  return best;
}

function rayBoxDistance(origin, direction, cx, cy, cz, half) {
  const offset = [origin[0] - cx, origin[1] - cy, origin[2] - cz];
  let tMin = -Infinity;
  let tMax = Infinity;
  for (let axis = 0; axis < 3; axis++) {
    const d = direction[axis];
    if (Math.abs(d) < 1e-8) {
      if (Math.abs(offset[axis]) > half) return null;
      continue;
    }
    const inverse = 1 / d;
    let t1 = (-half - offset[axis]) * inverse;
    let t2 = (half - offset[axis]) * inverse;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return null;
  }
  if (tMax < 0) return null;
  return Math.max(0, tMin);
}

function rayBoxExtentsDistance(origin, direction, center, half) {
  const offset = [
    origin[0] - center[0],
    origin[1] - center[1],
    origin[2] - center[2],
  ];
  let tMin = -Infinity;
  let tMax = Infinity;
  for (let axis = 0; axis < 3; axis++) {
    const d = direction[axis];
    if (Math.abs(d) < 1e-8) {
      if (Math.abs(offset[axis]) > half[axis]) return null;
      continue;
    }
    const inverse = 1 / d;
    let t1 = (-half[axis] - offset[axis]) * inverse;
    let t2 = (half[axis] - offset[axis]) * inverse;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return null;
  }
  if (tMax < 0) return null;
  return Math.max(0, tMin);
}

/** Ray vs the upright box that stands in for an enemy in the 3D editor. */
export function raycastEnemies(level, origin, direction, maxDistance = 200) {
  if (!Array.isArray(level.enemies) || level.enemies.length === 0) return null;
  let best = null;
  for (const enemy of level.enemies) {
    const center = [enemy.x, enemy.y + enemy.height / 2, enemy.z];
    const half = [enemy.radius + 0.06, enemy.height / 2, enemy.radius + 0.06];
    const distance = rayBoxExtentsDistance(origin, direction, center, half);
    if (distance === null || distance > maxDistance || distance <= HIT_EPSILON) continue;
    if (!best || distance < best.distance) {
      best = {
        kind: 'enemy',
        enemy,
        distance,
        point: [
          origin[0] + direction[0] * distance,
          origin[1] + direction[1] * distance,
          origin[2] + direction[2] * distance,
        ],
      };
    }
  }
  return best;
}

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

  for (let sectorIndex = 0; sectorIndex < level.sectors.length; sectorIndex++) {
    const sector = level.sectors[sectorIndex];
    for (const face of getPolyhedronFaces(level, sectorIndex)) {
      let polygons;
      if (face.points.length > 4) {
        const flat = face.points.map((point) => ({ x: point[0], z: point[2] }));
        // Vertical caps of a profile project onto a line in plan; the section
        // is convex, so fall back to a fan instead of ear clipping.
        const triangles = Math.abs(polygonSignedArea(flat)) < 1e-9
          ? Array.from({ length: face.points.length - 2 }, (_, index) => [0, index + 1, index + 2])
          : triangulatePolygon(flat);
        polygons = triangles.map((triangle) => triangle.map((index) => face.points[index]));
      } else if (face.points.length === 4) {
        polygons = [[face.points[0], face.points[1], face.points[2]], [face.points[0], face.points[2], face.points[3]]];
      } else {
        polygons = [face.points];
      }

      for (const triangle of polygons) {
        const a = triangle[0];
        const b = triangle[1];
        const c = triangle[2];
        const edge1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        const edge2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        const pvec = [
          dy * edge2[2] - dz * edge2[1],
          dz * edge2[0] - dx * edge2[2],
          dx * edge2[1] - dy * edge2[0],
        ];
        const det = edge1[0] * pvec[0] + edge1[1] * pvec[1] + edge1[2] * pvec[2];
        if (Math.abs(det) < 1e-8) continue;
        const invDet = 1 / det;
        const tvec = [ox - a[0], oy - a[1], oz - a[2]];
        const u = (tvec[0] * pvec[0] + tvec[1] * pvec[1] + tvec[2] * pvec[2]) * invDet;
        if (u < -1e-6 || u > 1 + 1e-6) continue;
        const qvec = [
          tvec[1] * edge1[2] - tvec[2] * edge1[1],
          tvec[2] * edge1[0] - tvec[0] * edge1[2],
          tvec[0] * edge1[1] - tvec[1] * edge1[0],
        ];
        const v = (dx * qvec[0] + dy * qvec[1] + dz * qvec[2]) * invDet;
        if (v < -1e-6 || u + v > 1 + 1e-6) continue;
        const t = (edge2[0] * qvec[0] + edge2[1] * qvec[1] + edge2[2] * qvec[2]) * invDet;
        if (t <= HIT_EPSILON || t > maxDistance) continue;
        const normal = face.normal;
        const faceLabel = face.faceType === 'top'
          ? 'ВЕРХ'
          : face.faceType === 'bottom'
            ? 'НИЗ'
            : face.faceType === 'end'
              ? `ТОРЕЦ ${face.faceIndex === 0 ? 'A' : 'B'}`
              : `ГРАНЬ ${face.faceIndex + 1}`;
        consider({
          sectorIndex,
          sectorId: sector.id,
          sectorName: sector.name,
          surface: 'polyhedron',
          polyhedron: face.polyhedron,
          polyhedronId: face.polyhedron.id,
          polyhedronName: face.polyhedron.name,
          faceType: face.faceType,
          faceIndex: face.faceIndex,
          material: face.material,
          distance: t,
          point: [ox + dx * t, oy + dy * t, oz + dz * t],
          normal,
          frontFacing: normal[0] * dx + normal[1] * dy + normal[2] * dz < 0,
          label: `${face.polyhedron.name.toUpperCase()} · ${faceLabel}`,
        });
      }
    }
  }

  return best;
}

export function describeHit(hit) {
  if (!hit) return 'НЕТ ПОВЕРХНОСТИ ПОД ПРИЦЕЛОМ';
  const texture = hit.material?.texture
    ? hit.material.texture.toUpperCase()
    : 'ПАНОРАМА СЕКТОРА';
  return `${hit.sectorName.toUpperCase()} · ${hit.label} · ${texture}`;
}
