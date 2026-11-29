import { polygonSignedArea } from './math.js';

export const FLOATS_PER_VERTEX = 9;

function pushVertex(target, x, y, z, nx, ny, nz, u, v, layer) {
  target.push(x, y, z, nx, ny, nz, u, v, layer);
}

function triangleWindingSign(points, triangle) {
  const a = points[triangle[0]];
  const b = points[triangle[1]];
  const c = points[triangle[2]];
  return (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x);
}

function pointInTriangle(px, pz, a, b, c) {
  const d1 = (b.x - a.x) * (pz - a.z) - (b.z - a.z) * (px - a.x);
  const d2 = (c.x - b.x) * (pz - b.z) - (c.z - b.z) * (px - b.x);
  const d3 = (a.x - c.x) * (pz - c.z) - (a.z - c.z) * (px - c.x);
  return d1 >= -1e-9 && d2 >= -1e-9 && d3 >= -1e-9;
}

/**
 * Ear clipping for a simple polygon. Supports both winding directions; the
 * returned index triples always describe the original point array.
 */
export function triangulatePolygon(points) {
  const count = points.length;
  if (count < 3) return [];
  if (Math.abs(polygonSignedArea(points)) < 1e-8) return [];

  const remaining = [];
  for (let i = 0; i < count; i++) remaining.push(i);
  if (polygonSignedArea(points) < 0) remaining.reverse();

  const triangles = [];
  let guard = count * count;
  while (remaining.length > 3 && guard-- > 0) {
    let earFound = false;

    for (let i = 0; i < remaining.length; i++) {
      const ia = remaining[(i - 1 + remaining.length) % remaining.length];
      const ib = remaining[i];
      const ic = remaining[(i + 1) % remaining.length];
      const a = points[ia];
      const b = points[ib];
      const c = points[ic];
      const cross = (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x);
      if (cross <= 1e-9) continue;

      let containsOther = false;
      for (const other of remaining) {
        if (other === ia || other === ib || other === ic) continue;
        if (pointInTriangle(points[other].x, points[other].z, a, b, c)) {
          containsOther = true;
          break;
        }
      }
      if (containsOther) continue;

      triangles.push([ia, ib, ic]);
      remaining.splice(i, 1);
      earFound = true;
      break;
    }

    if (!earFound) break;
  }

  if (remaining.length === 3) {
    triangles.push([remaining[0], remaining[1], remaining[2]]);
  }

  if (triangles.length === 0) {
    // Safe fallback for a self-intersecting or otherwise degenerate polygon.
    for (let i = 1; i < count - 1; i++) triangles.push([0, i, i + 1]);
  }

  return triangles;
}

function transformUv(u, v, material) {
  let outU = u * material.scale + material.offsetU;
  let outV = v * material.scale + material.offsetV;
  if (Math.abs(material.rotation) > 1e-6) {
    const radians = (material.rotation * Math.PI) / 180;
    const cos = Math.cos(radians);
    const sin = Math.sin(radians);
    const centeredU = outU - 0.5;
    const centeredV = outV - 0.5;
    outU = centeredU * cos - centeredV * sin + 0.5;
    outV = centeredU * sin + centeredV * cos + 0.5;
  }
  return [outU, outV];
}

function addFlatSurface(target, points, triangles, y, normalY, material, texturePack) {
  const layer = texturePack.getLayer(material.texture);
  const worldScale = texturePack.getWorldScale(material.texture);

  for (const [aIndex, bIndex, cIndex] of triangles) {
    const triangle = [aIndex, bIndex, cIndex];
    // Keep a sane winding for back-face culling debug views; the actual
    // surface normal comes from the vertex attribute.
    if (normalY > 0 && triangleWindingSign(points, triangle) > 0) triangle.reverse();
    if (normalY < 0 && triangleWindingSign(points, triangle) < 0) triangle.reverse();

    for (const index of triangle) {
      const point = points[index];
      const [u, v] = transformUv(point.x / worldScale, point.z / worldScale, material);
      pushVertex(
        target,
        point.x,
        y,
        point.z,
        0,
        normalY,
        0,
        u,
        v,
        layer,
      );
    }
  }
}

function addWallSection(target, x1, z1, x2, z2, y0, y1, nx, nz, material, texturePack) {
  if (y1 - y0 < 1e-5) return;
  const dx = x2 - x1;
  const dz = z2 - z1;
  const length = Math.hypot(dx, dz);
  if (length < 1e-5) return;

  const layer = texturePack.getLayer(material.texture);
  const worldScale = texturePack.getWorldScale(material.texture);
  const baseU1 = length / worldScale;
  const baseV0 = y0 / worldScale;
  const baseV1 = y1 / worldScale;
  const uv00 = transformUv(0, baseV0, material);
  const uv01 = transformUv(0, baseV1, material);
  const uv10 = transformUv(baseU1, baseV0, material);
  const uv11 = transformUv(baseU1, baseV1, material);

  // Two triangles, all vertices flat-shaded with the same inward normal.
  pushVertex(target, x1, y0, z1, nx, 0, nz, uv00[0], uv00[1], layer);
  pushVertex(target, x1, y1, z1, nx, 0, nz, uv01[0], uv01[1], layer);
  pushVertex(target, x2, y0, z2, nx, 0, nz, uv10[0], uv10[1], layer);

  pushVertex(target, x1, y1, z1, nx, 0, nz, uv01[0], uv01[1], layer);
  pushVertex(target, x2, y1, z2, nx, 0, nz, uv11[0], uv11[1], layer);
  pushVertex(target, x2, y0, z2, nx, 0, nz, uv10[0], uv10[1], layer);
}

export function buildSectorMesh(level, sectorIndex, texturePack) {
  const sector = level.sectors[sectorIndex];
  if (!sector) return { vertices: new Float32Array(0), vertexCount: 0, triangleCount: 0 };

  const vertices = [];
  const triangles = triangulatePolygon(sector.polygon);
  const orientation = polygonSignedArea(sector.polygon) >= 0 ? 1 : -1;

  addFlatSurface(vertices, sector.polygon, triangles, sector.floorHeight, 1, sector.floorMaterial, texturePack);
  addFlatSurface(vertices, sector.polygon, triangles, sector.ceilingHeight, -1, sector.ceilingMaterial, texturePack);

  for (let edgeIndex = 0; edgeIndex < sector.polygon.length; edgeIndex++) {
    const a = sector.polygon[edgeIndex];
    const b = sector.polygon[(edgeIndex + 1) % sector.polygon.length];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const length = Math.hypot(dx, dz);
    if (length < 1e-5) continue;

    const nx = (orientation * -dz) / length;
    const nz = (orientation * dx) / length;
    const sections = level.getWallSections(sectorIndex, edgeIndex);

    for (const section of sections) {
      const material = level.getWallMaterial(sector, edgeIndex, section.part || 'main');
      addWallSection(
        vertices,
        a.x,
        a.z,
        b.x,
        b.z,
        section.floor,
        section.ceiling,
        nx,
        nz,
        material,
        texturePack,
      );
    }
  }

  return {
    vertices: new Float32Array(vertices),
    vertexCount: vertices.length / FLOATS_PER_VERTEX,
    triangleCount: vertices.length / (FLOATS_PER_VERTEX * 3),
  };
}

export function buildPortalQuad(portal) {
  const low = portal.floorHeight;
  const high = portal.ceilingHeight;
  const positions = new Float32Array([
    portal.x1, low, portal.z1,
    portal.x2, low, portal.z2,
    portal.x1, high, portal.z1,
    portal.x2, low, portal.z2,
    portal.x2, high, portal.z2,
    portal.x1, high, portal.z1,
  ]);
  return { positions, vertexCount: 6 };
}

export function portalCorners(portal) {
  return [
    [portal.x1, portal.floorHeight, portal.z1],
    [portal.x2, portal.floorHeight, portal.z2],
    [portal.x1, portal.ceilingHeight, portal.z1],
    [portal.x2, portal.ceilingHeight, portal.z2],
  ];
}
