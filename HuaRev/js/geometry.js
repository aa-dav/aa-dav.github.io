import { polygonSignedArea } from './math.js';

export const FLOATS_PER_VERTEX = 10;

function pushVertex(target, x, y, z, nx, ny, nz, u, v, layer, animated) {
  target.push(x, y, z, nx, ny, nz, u, v, layer, animated);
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
  const animated = material.animated ? 1 : 0;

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
        animated,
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
  const animated = material.animated ? 1 : 0;
  const baseU1 = length / worldScale;
  const baseV0 = y0 / worldScale;
  const baseV1 = y1 / worldScale;
  const uv00 = transformUv(0, baseV0, material);
  const uv01 = transformUv(0, baseV1, material);
  const uv10 = transformUv(baseU1, baseV0, material);
  const uv11 = transformUv(baseU1, baseV1, material);

  // Two triangles, all vertices flat-shaded with the same inward normal.
  // Clockwise sector polygons produce the opposite winding from
  // counter-clockwise ones, so choose the triangle order from the inward
  // normal to keep the visible side front-facing for GL back-face culling.
  const flipWinding = (-dz * nx + dx * nz) > 0;
  if (flipWinding) {
    pushVertex(target, x1, y0, z1, nx, 0, nz, uv00[0], uv00[1], layer, animated);
    pushVertex(target, x2, y0, z2, nx, 0, nz, uv10[0], uv10[1], layer, animated);
    pushVertex(target, x1, y1, z1, nx, 0, nz, uv01[0], uv01[1], layer, animated);

    pushVertex(target, x2, y0, z2, nx, 0, nz, uv10[0], uv10[1], layer, animated);
    pushVertex(target, x2, y1, z2, nx, 0, nz, uv11[0], uv11[1], layer, animated);
    pushVertex(target, x1, y1, z1, nx, 0, nz, uv01[0], uv01[1], layer, animated);
  } else {
    pushVertex(target, x1, y0, z1, nx, 0, nz, uv00[0], uv00[1], layer, animated);
    pushVertex(target, x1, y1, z1, nx, 0, nz, uv01[0], uv01[1], layer, animated);
    pushVertex(target, x2, y0, z2, nx, 0, nz, uv10[0], uv10[1], layer, animated);

    pushVertex(target, x1, y1, z1, nx, 0, nz, uv01[0], uv01[1], layer, animated);
    pushVertex(target, x2, y1, z2, nx, 0, nz, uv11[0], uv11[1], layer, animated);
    pushVertex(target, x2, y0, z2, nx, 0, nz, uv10[0], uv10[1], layer, animated);
  }
}

/**
 * Bilinear plan position inside a profile quadrilateral. `u` runs from the
 * torец edge to the antitorец edge (0..1 across the end), `t` runs along the
 * profile (0 = torец, 1 = antitorец).
 */
export function profilePlanPoint(solid, u, t) {
  const p0 = solid.polygon[0];
  const p1 = solid.polygon[1];
  const p2 = solid.polygon[2];
  const p3 = solid.polygon[3];
  const w0 = (1 - u) * (1 - t);
  const w1 = u * (1 - t);
  const w2 = u * t;
  const w3 = (1 - u) * t;
  return {
    x: p0.x * w0 + p1.x * w1 + p2.x * w2 + p3.x * w3,
    z: p0.z * w0 + p1.z * w1 + p2.z * w2 + p3.z * w3,
  };
}

/** 3D point of the profile: section (u,v) at length parameter t. */
export function profilePointAt(solid, u, v, ends, t) {
  const plan = profilePlanPoint(solid, u, t);
  const bottom = ends.a.bottom + (ends.b.bottom - ends.a.bottom) * t;
  const top = ends.a.top + (ends.b.top - ends.a.top) * t;
  return [plan.x, bottom + v * (top - bottom), plan.z];
}

/**
 * Inverse of the bilinear plan map. A convex quad has a unique solution; a few
 * Newton steps converge quickly and are cheap enough for per-frame physics.
 */
export function profileUV(solid, x, z) {
  const p0 = solid.polygon[0];
  const p1 = solid.polygon[1];
  const p2 = solid.polygon[2];
  const p3 = solid.polygon[3];
  let u = 0.5;
  let t = 0.5;
  for (let iteration = 0; iteration < 8; iteration++) {
    const w0 = (1 - u) * (1 - t);
    const w1 = u * (1 - t);
    const w2 = u * t;
    const w3 = (1 - u) * t;
    const px = p0.x * w0 + p1.x * w1 + p2.x * w2 + p3.x * w3;
    const pz = p0.z * w0 + p1.z * w1 + p2.z * w2 + p3.z * w3;
    const dpuX = (p1.x - p0.x) * (1 - t) + (p2.x - p3.x) * t;
    const dpuZ = (p1.z - p0.z) * (1 - t) + (p2.z - p3.z) * t;
    const dptX = (p3.x - p0.x) * (1 - u) + (p2.x - p1.x) * u;
    const dptZ = (p3.z - p0.z) * (1 - u) + (p2.z - p1.z) * u;
    const rx = x - px;
    const rz = z - pz;
    const det = dpuX * dptZ - dpuZ * dptX;
    if (Math.abs(det) < 1e-9) return null;
    const du = (rx * dptZ - rz * dptX) / det;
    const dt = (dpuX * rz - dpuZ * rx) / det;
    u = clampUnit(u + du);
    t = clampUnit(t + dt);
    if (Math.abs(du) < 1e-6 && Math.abs(dt) < 1e-6) break;
  }
  if (u < -1e-4 || u > 1 + 1e-4 || t < -1e-4 || t > 1 + 1e-4) return null;
  return { u: Math.min(1, Math.max(0, u)), t: Math.min(1, Math.max(0, t)) };
}

function clampUnit(value) {
  return Math.min(1, Math.max(0, value));
}

function faceNormal(points) {
  // Use the first non-degenerate triple: a point inserted on an edge can make
  // the first three vertices of a section collinear.
  for (let i = 1; i < points.length - 1; i++) {
    const a = points[0];
    const b = points[i];
    const c = points[i + 1];
    const ux = b[0] - a[0];
    const uy = b[1] - a[1];
    const uz = b[2] - a[2];
    const vx = c[0] - a[0];
    const vy = c[1] - a[1];
    const vz = c[2] - a[2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const length = Math.hypot(nx, ny, nz);
    if (length < 1e-9) continue;
    return [nx / length, ny / length, nz / length];
  }
  return [0, 1, 0];
}

function projectUv(point, normal, worldScale) {
  const ax = Math.abs(normal[0]);
  const ay = Math.abs(normal[1]);
  const az = Math.abs(normal[2]);
  if (ay >= ax && ay >= az) return [point[0] / worldScale, point[2] / worldScale];
  if (ax >= az) return [point[2] / worldScale, point[1] / worldScale];
  return [point[0] / worldScale, point[1] / worldScale];
}

/**
 * Builds the renderable faces of every solid in a sector. The same description
 * is used by the topology mesh and by the editor raycast, so face indices and
 * materials stay consistent.
 */
export function getPolyhedronFaces(level, sectorIndex) {
  const sector = level.sectors[sectorIndex];
  if (!sector || !Array.isArray(sector.polyhedra)) return [];
  const faces = [];

  for (const solid of sector.polyhedra) {
    const { bottom, top } = level.getPolyhedronHeights(solid, sector);
    if (top - bottom < 1e-4) continue;
    const polygon = solid.polygon;
    const center = polygon.reduce((acc, point) => {
      acc.x += point.x;
      acc.z += point.z;
      return acc;
    }, { x: 0, z: 0 });
    center.x /= polygon.length;
    center.z /= polygon.length;
    const midY = (bottom + top) * 0.5;
    let solidCenter = [center.x, midY, center.z];
    if (solid.type === 'profile') {
      const profileEnds = level.getProfileEnds(solid, sector);
      // The section centroid is guaranteed to lie inside a convex section;
      // the unit-square centre (0.5, 0.5) is not, e.g. for a small off-centre
      // pipe. An outside reference point flips face normals and culls them.
      const sectionCenter = solid.section.reduce((acc, point) => {
        acc.u += point.x;
        acc.v += point.y;
        return acc;
      }, { u: 0, v: 0 });
      sectionCenter.u /= solid.section.length;
      sectionCenter.v /= solid.section.length;
      const near = profilePointAt(solid, sectionCenter.u, sectionCenter.v, profileEnds, 0);
      const far = profilePointAt(solid, sectionCenter.u, sectionCenter.v, profileEnds, 1);
      solidCenter = [
        (near[0] + far[0]) * 0.5,
        (near[1] + far[1]) * 0.5,
        (near[2] + far[2]) * 0.5,
      ];
    }
    const hasBottomCap = bottom > sector.floorHeight + 1e-4;
    const hasTopCap = top < sector.ceilingHeight - 1e-4;

    const orientOutward = (points, material, faceType, faceIndex) => {
      let normal = faceNormal(points);
      const centroid = points.reduce((acc, point) => {
        acc[0] += point[0];
        acc[1] += point[1];
        acc[2] += point[2];
        return acc;
      }, [0, 0, 0]).map((value) => value / points.length);
      const dx = centroid[0] - solidCenter[0];
      const dy = centroid[1] - solidCenter[1];
      const dz = centroid[2] - solidCenter[2];
      if (normal[0] * dx + normal[1] * dy + normal[2] * dz < 0) {
        normal = [-normal[0], -normal[1], -normal[2]];
        points = [...points].reverse();
      }
      faces.push({
        polyhedron: solid,
        sector,
        faceType,
        faceIndex,
        points,
        normal,
        material,
      });
    };

    if (solid.type === 'profile') {
      const ends = level.getProfileEnds(solid, sector);
      const map = (point, t) => profilePointAt(solid, point.x, point.y, ends, t);
      const near = solid.section.map((point) => map(point, 0));
      const far = solid.section.map((point) => map(point, 1));
      orientOutward(near, solid.endMaterials[0], 'end', 0);
      orientOutward(far, solid.endMaterials[1], 'end', 1);
      for (let edgeIndex = 0; edgeIndex < solid.section.length; edgeIndex++) {
        const next = (edgeIndex + 1) % solid.section.length;
        orientOutward([
          near[edgeIndex],
          near[next],
          far[next],
          far[edgeIndex],
        ], solid.wallMaterials[edgeIndex], 'side', edgeIndex);
      }
    } else if (solid.type === 'prism') {
      if (hasBottomCap) {
        orientOutward(
          polygon.map((point) => [point.x, bottom, point.z]).reverse(),
          solid.bottomMaterial,
          'bottom',
          0,
        );
      }
      if (hasTopCap) {
        orientOutward(
          polygon.map((point) => [point.x, top, point.z]),
          solid.topMaterial,
          'top',
          0,
        );
      }
      for (let edgeIndex = 0; edgeIndex < polygon.length; edgeIndex++) {
        const a = polygon[edgeIndex];
        const b = polygon[(edgeIndex + 1) % polygon.length];
        orientOutward([
          [a.x, bottom, a.z],
          [b.x, bottom, b.z],
          [b.x, top, b.z],
          [a.x, top, a.z],
        ], solid.wallMaterials[edgeIndex], 'side', edgeIndex);
      }
    } else if (solid.type === 'pyramid_up') {
      if (hasBottomCap) {
        orientOutward(
          polygon.map((point) => [point.x, bottom, point.z]).reverse(),
          solid.bottomMaterial,
          'bottom',
          0,
        );
      }
      for (let edgeIndex = 0; edgeIndex < polygon.length; edgeIndex++) {
        const a = polygon[edgeIndex];
        const b = polygon[(edgeIndex + 1) % polygon.length];
        orientOutward([
          [a.x, bottom, a.z],
          [b.x, bottom, b.z],
          [solid.apex.x, top, solid.apex.z],
        ], solid.wallMaterials[edgeIndex], 'side', edgeIndex);
      }
    } else {
      if (hasTopCap) {
        orientOutward(
          polygon.map((point) => [point.x, top, point.z]),
          solid.topMaterial,
          'top',
          0,
        );
      }
      for (let edgeIndex = 0; edgeIndex < polygon.length; edgeIndex++) {
        const a = polygon[edgeIndex];
        const b = polygon[(edgeIndex + 1) % polygon.length];
        orientOutward([
          [a.x, top, a.z],
          [b.x, top, b.z],
          [solid.apex.x, bottom, solid.apex.z],
        ], solid.wallMaterials[edgeIndex], 'side', edgeIndex);
      }
    }
  }
  return faces;
}

function appendPolyhedra(vertices, level, sectorIndex, texturePack) {
  const faces = getPolyhedronFaces(level, sectorIndex);
  for (const face of faces) {
    const material = face.material?.texture ? face.material : { ...face.material, texture: 'concrete' };
    const layer = texturePack.getLayer(material.texture);
    const worldScale = texturePack.getWorldScale(material.texture);
    const animated = material.animated ? 1 : 0;
    const normal = face.normal;

    const emit = (points) => {
      let triangle = points;
      if (triangle.length === 3) {
        // Final safety net: make the GL winding (CCW front face) agree with
        // the outward face normal. This keeps profiles visible no matter how
        // the user ordered the quadrilateral in the 2D editor.
        const ux = triangle[1][0] - triangle[0][0];
        const uy = triangle[1][1] - triangle[0][1];
        const uz = triangle[1][2] - triangle[0][2];
        const vx = triangle[2][0] - triangle[0][0];
        const vy = triangle[2][1] - triangle[0][1];
        const vz = triangle[2][2] - triangle[0][2];
        const nx = uy * vz - uz * vy;
        const ny = uz * vx - ux * vz;
        const nz = ux * vy - uy * vx;
        if (Math.hypot(nx, ny, nz) < 1e-9) return;
        if (nx * normal[0] + ny * normal[1] + nz * normal[2] < 0) {
          triangle = [triangle[0], triangle[2], triangle[1]];
        }
      }
      const uv = triangle.map((point) => {
        const [u, v] = projectUv(point, normal, worldScale);
        return transformUv(u, v, material);
      });
      for (let i = 0; i < triangle.length; i++) {
        pushVertex(
          vertices,
          triangle[i][0],
          triangle[i][1],
          triangle[i][2],
          normal[0],
          normal[1],
          normal[2],
          uv[i][0],
          uv[i][1],
          layer,
          animated,
        );
      }
    };

    if (face.points.length === 4) {
      emit([face.points[0], face.points[1], face.points[2]]);
      emit([face.points[0], face.points[2], face.points[3]]);
    } else if (face.points.length > 4) {
      const polygon2d = face.points.map((point) => ({ x: point[0], z: point[2] }));
      const area = polygonSignedArea(polygon2d);
      if (Math.abs(area) < 1e-9) {
        // A vertical cap (profile end face) projects onto a line in plan.
        // The section is convex, so a fan from the first point is valid.
        for (let i = 1; i < face.points.length - 1; i++) {
          emit([face.points[0], face.points[i], face.points[i + 1]]);
        }
      } else {
        const sourceSign = Math.sign(area);
        for (const triangle of triangulatePolygon(polygon2d)) {
          // triangulatePolygon normalizes its working polygon to CCW. That is
          // fine for floors/ceilings, but an already oriented cap may be CW:
          // preserve the face winding so back-face culling keeps the cap visible.
          const indices = Math.sign(triangleWindingSign(polygon2d, triangle)) === sourceSign
            ? triangle
            : [...triangle].reverse();
          emit(indices.map((index) => face.points[index]));
        }
      }
    } else {
      emit(face.points);
    }
  }
}

export function buildSectorMesh(level, sectorIndex, texturePack, pass = 'normal') {
  const sector = level.sectors[sectorIndex];
  if (!sector) return { vertices: new Float32Array(0), vertexCount: 0, triangleCount: 0 };

  const isPanoramaMaterial = (material) => Boolean(
    sector.panorama && (material.texture === null || material.texture === ''),
  );
  const include = (material) => (pass === 'panorama'
    ? isPanoramaMaterial(material)
    : !isPanoramaMaterial(material));
  const resolvedMaterial = (material) => {
    if (pass === 'panorama' || material.texture) return material;
    // A surface explicitly marked "no texture" still needs a valid layer when
    // the sector has no panorama. Concrete is the neutral fallback.
    return { ...material, texture: 'concrete' };
  };

  const vertices = [];
  const triangles = triangulatePolygon(sector.polygon);
  const orientation = polygonSignedArea(sector.polygon) >= 0 ? 1 : -1;

  if (include(sector.floorMaterial)) {
    addFlatSurface(
      vertices,
      sector.polygon,
      triangles,
      sector.floorHeight,
      1,
      resolvedMaterial(sector.floorMaterial),
      texturePack,
    );
  }
  if (include(sector.ceilingMaterial)) {
    addFlatSurface(
      vertices,
      sector.polygon,
      triangles,
      sector.ceilingHeight,
      -1,
      resolvedMaterial(sector.ceilingMaterial),
      texturePack,
    );
  }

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
      if (!include(material)) continue;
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
        resolvedMaterial(material),
        texturePack,
      );
    }
  }

  if (pass === 'normal') {
    appendPolyhedra(vertices, level, sectorIndex, texturePack);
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
