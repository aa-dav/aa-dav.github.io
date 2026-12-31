import { clamp, damp, pointInPolygon, vec3 } from './math.js';
import { profileUV } from './geometry.js';

const BODY_HEIGHT = 1.78;
const EYE_HEIGHT = 1.62;
const RADIUS = 0.32;
const STEP_HEIGHT = BODY_HEIGHT / 10;
const GRAVITY = 18;
const JUMP_SPEED = 7.5;
const MAX_SLOPE = Math.tan((40 * Math.PI) / 180);
const SLIDE_SPEED = 4.5;
const WALK_SPEED = 5.2;
const RUN_SPEED = 7.4;
const GROUND_ACCEL = 18;
const AIR_ACCEL = 4.5;
const MOUSE_SENSITIVITY = 0.0022;

const STEP_STRIDE = 1.7;

const TMP = { x: 0, z: 0 };

/** Vertical span of a convex unit-square section at a given u. */
function profileVerticalRange(points, u) {
  let low = null;
  let high = null;
  const consider = (value) => {
    low = low === null ? value : Math.min(low, value);
    high = high === null ? value : Math.max(high, value);
  };
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const dx = b.x - a.x;
    if (Math.abs(dx) < 1e-9) {
      if (u >= Math.min(a.x, b.x) - 1e-9 && u <= Math.max(a.x, b.x) + 1e-9) {
        consider(a.y);
        consider(b.y);
      }
      continue;
    }
    if ((a.x - u) * (b.x - u) <= 1e-9) {
      const t = (u - a.x) / dx;
      consider(a.y + (b.y - a.y) * t);
    }
  }
  return low === null ? null : { bottom: low, top: high };
}

/**
 * First-person player for the actual game mode: feet on the floor, gravity,
 * jumping and circle-vs-wall collision. The editor's 3D mode keeps using the
 * free-fly camera and is not affected by this controller.
 */
export class PlayerController {
  constructor(level, camera) {
    this.level = level;
    this.camera = camera;
    this.feet = vec3.create(0, 0, 0);
    this.velocity = vec3.create(0, 0, 0);
    this.yaw = 0;
    this.pitch = 0;
    this.grounded = true;
    this.sliding = false;
    this.radius = RADIUS;
    this.height = BODY_HEIGHT;
    this.eyeHeight = EYE_HEIGHT;
    this.onSound = null;
    this.water = false;
    this.stepDistance = 0;
    this.wasGrounded = true;
    this.maxHealth = 100;
    this.health = this.maxHealth;
    this.hurtTimer = 0;
    this.invulnerable = 0;
    this.dead = false;
    this.spawnFromLevel();
  }

  setLevel(level) {
    this.level = level;
    this.revalidate();
  }

  spawnFromLevel() {
    const data = this.level.player;
    const position = Array.isArray(data?.position) ? data.position : null;
    let sectorIndex = -1;
    let x;
    let z;
    if (position && position.length === 3 && position.every(Number.isFinite)) {
      x = Number(position[0]);
      z = Number(position[2]);
      sectorIndex = this.level.findSectorIndexAt(x, z);
    }
    if (sectorIndex < 0) {
      sectorIndex = this.level.getSectorIndexById(data?.sector);
    }
    if (sectorIndex < 0) sectorIndex = 0;

    const sector = this.level.sectors[sectorIndex] || this.level.sectors[0];
    if (!sector) {
      this.feet[0] = 0;
      this.feet[1] = 0;
      this.feet[2] = 0;
      return;
    }
    if (!Number.isFinite(x) || !Number.isFinite(z)) {
      const center = this.level.getSectorCenter(sector);
      x = center.x;
      z = center.z;
    }

    this.feet[0] = x;
    this.feet[1] = sector.floorHeight;
    this.feet[2] = z;
    this.yaw = Number.isFinite(data?.yaw) ? Number(data.yaw) : 0;
    this.pitch = Number.isFinite(data?.pitch) ? Number(data.pitch) : 0;
    this.velocity[0] = 0;
    this.velocity[1] = 0;
    this.velocity[2] = 0;
    this.grounded = true;
    this.syncCamera();
  }

  /**
   * Keeps the player inside a valid sector after the level was edited or the
   * player returns from the free-fly editor.
   */
  revalidate() {
    let sectorIndex = this.level.findSectorIndexAt(this.feet[0], this.feet[2]);
    if (sectorIndex < 0) {
      sectorIndex = this.level.findNearestSectorIndex(this.feet[0], this.feet[2]);
    }
    const sector = this.level.sectors[sectorIndex];
    if (!sector) return;

    if (!pointInPolygon(this.feet[0], this.feet[2], sector.polygon)) {
      const center = this.level.getSectorCenter(sector);
      this.feet[0] = center.x;
      this.feet[2] = center.z;
    }

    const maxFeet = sector.ceilingHeight - BODY_HEIGHT - 0.01;
    this.feet[1] = clamp(this.feet[1], sector.floorHeight, Math.max(sector.floorHeight, maxFeet));
    this.velocity[1] = 0;
    this.grounded = Math.abs(this.feet[1] - sector.floorHeight) < 0.02;
    this.syncCamera();
  }

  placeAtCamera(camera) {
    let sectorIndex = this.level.findSectorIndexAt(camera.position[0], camera.position[2]);
    if (sectorIndex < 0) {
      sectorIndex = this.level.findNearestSectorIndex(camera.position[0], camera.position[2]);
    }
    const sector = this.level.sectors[sectorIndex];
    if (!sector) return;
    const inside = pointInPolygon(camera.position[0], camera.position[2], sector.polygon);
    const center = this.level.getSectorCenter(sector);
    this.feet[0] = inside ? camera.position[0] : center.x;
    this.feet[1] = sector.floorHeight;
    this.feet[2] = inside ? camera.position[2] : center.z;
    this.yaw = camera.yaw;
    this.pitch = clamp(camera.pitch, -1.52, 1.52);
    this.velocity[0] = 0;
    this.velocity[1] = 0;
    this.velocity[2] = 0;
    this.grounded = true;
    this.syncCamera();
  }

  teleportEye(position, yaw = this.yaw, pitch = this.pitch) {
    const sectorIndex = this.level.findSectorIndexAt(position[0], position[2]);
    const sector = this.level.sectors[sectorIndex];
    this.feet[0] = position[0];
    this.feet[1] = sector ? Math.max(sector.floorHeight, position[1] - EYE_HEIGHT) : position[1] - EYE_HEIGHT;
    this.feet[2] = position[2];
    this.yaw = yaw;
    this.pitch = clamp(pitch, -1.52, 1.52);
    this.velocity[0] = 0;
    this.velocity[1] = 0;
    this.velocity[2] = 0;
    this.grounded = sector ? Math.abs(this.feet[1] - sector.floorHeight) < 0.02 : false;
    this.syncCamera();
  }

  /**
   * Applies enemy damage. A short invulnerability window stops several enemies
   * from draining the whole bar in the same frame. Returns true on death.
   */
  takeDamage(amount) {
    if (this.dead) return false;
    const damage = clamp(Number(amount) || 0, 0, 10000);
    if (damage <= 0 || this.invulnerable > 0) return false;
    this.health = Math.max(0, this.health - damage);
    this.hurtTimer = 0.5;
    this.invulnerable = 0.24;
    this.onSound?.('hurt', { volume: clamp(damage / 20, 0.45, 1) });
    if (this.health <= 0) {
      this.dead = true;
      this.health = 0;
      this.onSound?.('death', { volume: 1 });
      return true;
    }
    return false;
  }

  heal(amount) {
    const value = clamp(Number(amount) || 0, 0, 10000);
    this.health = Math.min(this.maxHealth, this.health + value);
    return this.health;
  }

  resetHealth() {
    this.maxHealth = 100;
    this.health = this.maxHealth;
    this.hurtTimer = 0;
    this.invulnerable = 0;
    this.dead = false;
  }

  applyMouse(dx, dy) {
    this.yaw += dx * MOUSE_SENSITIVITY;
    this.pitch = clamp(this.pitch - dy * MOUSE_SENSITIVITY, -1.52, 1.52);
  }

  update(dt, input) {
    this.hurtTimer = Math.max(0, this.hurtTimer - dt);
    this.invulnerable = Math.max(0, this.invulnerable - dt);
    if (this.dead) {
      this.syncCamera();
      return;
    }
    const mouse = input.consumeMouse();
    if (mouse.dx !== 0 || mouse.dy !== 0) this.applyMouse(mouse.dx, mouse.dy);

    const jumpRequested = input.consumePressed('Space');
    const forwardX = Math.sin(this.yaw);
    const forwardZ = -Math.cos(this.yaw);
    const rightX = Math.cos(this.yaw);
    const rightZ = Math.sin(this.yaw);
    let wishX = 0;
    let wishZ = 0;
    if (input.isDown('KeyW')) { wishX += forwardX; wishZ += forwardZ; }
    if (input.isDown('KeyS')) { wishX -= forwardX; wishZ -= forwardZ; }
    if (input.isDown('KeyD')) { wishX += rightX; wishZ += rightZ; }
    if (input.isDown('KeyA')) { wishX -= rightX; wishZ -= rightZ; }
    const wishLength = Math.hypot(wishX, wishZ);
    if (wishLength > 1e-5) {
      wishX /= wishLength;
      wishZ /= wishLength;
    }

    const running = input.isDown('ShiftLeft') || input.isDown('ShiftRight');
    const targetSpeed = running ? RUN_SPEED : WALK_SPEED;
    const targetVX = wishX * targetSpeed;
    const targetVZ = wishZ * targetSpeed;
    const accel = this.grounded ? GROUND_ACCEL : AIR_ACCEL;
    this.velocity[0] = damp(this.velocity[0], targetVX, accel, dt);
    this.velocity[2] = damp(this.velocity[2], targetVZ, accel, dt);

    const standingSupport = this.findSupport(this.feet[0], this.feet[2], this.feet[1]);
    this.sliding = Boolean(
      standingSupport
      && standingSupport.slope > MAX_SLOPE + 1e-4
      && Math.abs(this.feet[1] - standingSupport.floor) <= 0.12,
    );
    if (this.sliding) {
      const length = Math.hypot(standingSupport.gradientX, standingSupport.gradientZ);
      if (length > 1e-6) {
        this.velocity[0] = (-standingSupport.gradientX / length) * SLIDE_SPEED;
        this.velocity[2] = (-standingSupport.gradientZ / length) * SLIDE_SPEED;
        this.velocity[1] = 0;
        this.grounded = true;
      }
    }

    if (jumpRequested && this.grounded && !this.sliding) {
      this.velocity[1] = JUMP_SPEED;
      this.grounded = false;
      this.wasGrounded = false;
      this.stepDistance = 0;
      this.onSound?.('jump', { water: this.isWaterSupport(standingSupport) });
    }

    const startX = this.feet[0];
    const startZ = this.feet[2];
    const blockers = this.collectBlockingSegments(this.feet[1]);
    const horizontalSpeed = Math.hypot(this.velocity[0], this.velocity[2]);
    const substeps = clamp(Math.ceil((horizontalSpeed * dt) / (RADIUS * 0.6)), 1, 6);
    const substepDt = dt / substeps;

    for (let step = 0; step < substeps; step++) {
      const candidateX = this.feet[0] + this.velocity[0] * substepDt;
      const candidateZ = this.feet[2] + this.velocity[2] * substepDt;
      const resolved = this.resolveWalls(candidateX, candidateZ, blockers, startX, startZ);
      const support = this.findSupport(resolved.x, resolved.z, this.feet[1]);
      const tooSteep = !this.sliding
        && support
        && support.floor > this.feet[1] + 0.01
        && (support.slope || 0) > MAX_SLOPE + 1e-4;
      if (!support || support.floor > this.feet[1] + STEP_HEIGHT + 1e-4 || tooSteep) {
        this.velocity[0] = 0;
        this.velocity[2] = 0;
        break;
      }
      this.feet[0] = resolved.x;
      this.feet[2] = resolved.z;
      if (this.grounded && support.floor > this.feet[1] + 0.01) {
        this.feet[1] = Math.min(support.floor, this.feet[1] + STEP_HEIGHT);
      }
    }

    let support = this.findSupport(this.feet[0], this.feet[2], this.feet[1]);
    if (!support) {
      this.feet[0] = startX;
      this.feet[2] = startZ;
      support = this.findSupport(this.feet[0], this.feet[2], this.feet[1]);
    }
    if (!support) return;

    if (this.sliding) {
      if (support.floor <= this.feet[1] + 0.05 && this.feet[1] - support.floor <= 0.5) {
        this.feet[1] = support.floor;
        this.velocity[1] = 0;
        this.grounded = true;
      } else {
        this.grounded = false;
      }
    } else if (this.grounded) {
      if (support.floor < this.feet[1] - 0.03) {
        this.grounded = false;
      } else {
        this.feet[1] = support.floor;
      }
    }

    if (!this.grounded) {
      this.velocity[1] -= GRAVITY * dt;
    }
    this.feet[1] += this.velocity[1] * dt;
    const fallSpeed = Math.max(0, -this.velocity[1]);

    const maxFeet = Math.max(support.floor, support.ceiling - BODY_HEIGHT);
    if (this.feet[1] + BODY_HEIGHT > support.ceiling) {
      this.feet[1] = maxFeet;
      if (this.velocity[1] > 0) this.velocity[1] = 0;
    }

    if (this.feet[1] <= support.floor + 0.001) {
      this.feet[1] = support.floor;
      this.velocity[1] = 0;
      this.grounded = true;
    } else {
      this.grounded = false;
    }

    this.water = this.isWaterSupport(support);
    if (!this.wasGrounded && this.grounded) {
      this.onSound?.('land', {
        water: this.water,
        volume: clamp(fallSpeed / 9, 0.3, 1),
      });
      this.stepDistance = 0;
    }
    this.wasGrounded = this.grounded;

    const moved = Math.hypot(this.feet[0] - startX, this.feet[2] - startZ);
    if (this.grounded && !this.sliding) {
      this.stepDistance += moved;
      if (this.stepDistance >= STEP_STRIDE) {
        this.stepDistance -= STEP_STRIDE;
        this.onSound?.('footstep', { water: this.water, volume: 1 });
      }
    } else if (!this.grounded) {
      this.stepDistance = 0;
    }

    this.syncCamera();
  }

  /**
   * Water sounds are driven by the material's `animated` flag (the "water
   * ripple" checkbox in the texture editor), not by a fixed list of texture
   * ids: any floor tile with ripples enabled becomes water for the player.
   * Standing on a polyhedron is always solid ground, even above a rippling
   * floor, so the support itself decides which sound set is used.
   */
  isWaterSupport(support) {
    return Boolean(
      support
      && !support.solid
      && support.sector?.floorMaterial?.animated,
    );
  }

  /** True while the player's feet rest on a water floor. */
  isStandingInWater() {
    return this.water;
  }

  syncCamera() {
    this.camera.position[0] = this.feet[0];
    this.camera.position[1] = this.feet[1] + EYE_HEIGHT;
    this.camera.position[2] = this.feet[2];
    this.camera.yaw = this.yaw;
    this.camera.pitch = this.pitch;
    this.camera.updateMatrices(1);
  }

  pyramidSurfaceHeight(solid, bottom, top, x, z) {
    if (top - bottom < 1e-6) return bottom;
    let best = top;
    const apex = solid.apex;
    for (let i = 0; i < solid.polygon.length; i++) {
      const a = solid.polygon[i];
      const b = solid.polygon[(i + 1) % solid.polygon.length];
      const denom = (b.z - apex.z) * (a.x - apex.x) + (apex.x - b.x) * (a.z - apex.z);
      if (Math.abs(denom) < 1e-9) continue;
      const wa = ((b.z - apex.z) * (x - apex.x) + (apex.x - b.x) * (z - apex.z)) / denom;
      const wb = ((apex.z - a.z) * (x - apex.x) + (a.x - apex.x) * (z - apex.z)) / denom;
      const wc = 1 - wa - wb;
      if (wa < -1e-5 || wb < -1e-5 || wc < -1e-5) continue;
      const height = bottom * (wa + wb) + top * wc;
      best = Math.min(best, height);
    }
    return clamp(best, bottom, top);
  }

  pyramidGradientAt(solid, bottom, top, x, z) {
    const height = top - bottom;
    const apex = solid.apex;
    let best = null;
    let bestSlope = Infinity;
    for (let i = 0; i < solid.polygon.length; i++) {
      const a = solid.polygon[i];
      const b = solid.polygon[(i + 1) % solid.polygon.length];
      const denom = (b.z - apex.z) * (a.x - apex.x) + (apex.x - b.x) * (a.z - apex.z);
      if (Math.abs(denom) < 1e-9) continue;
      const wa = ((b.z - apex.z) * (x - apex.x) + (apex.x - b.x) * (z - apex.z)) / denom;
      const wb = ((apex.z - a.z) * (x - apex.x) + (a.x - apex.x) * (z - apex.z)) / denom;
      const wc = 1 - wa - wb;
      if (wa < -1e-5 || wb < -1e-5 || wc < -1e-5) continue;
      const ex = b.x - a.x;
      const ez = b.z - a.z;
      const fx = apex.x - a.x;
      const fz = apex.z - a.z;
      const ny = ez * fx - ex * fz;
      if (Math.abs(ny) < 1e-9) return { x: 0, z: 0, slope: Infinity };
      const nx = -ez * height;
      const nz = ex * height;
      const gx = -nx / ny;
      const gz = -nz / ny;
      const slope = Math.hypot(gx, gz);
      if (slope < bestSlope) {
        bestSlope = slope;
        best = { x: gx, z: gz, slope };
      }
    }
    return best || { x: 0, z: 0, slope: 0 };
  }

  pyramidSlopeAt(solid, bottom, top, x, z) {
    return this.pyramidGradientAt(solid, bottom, top, x, z).slope;
  }

  findSupport(x, z, feetY) {
    let result = null;
    for (const sector of this.level.sectors) {
      if (!pointInPolygon(x, z, sector.polygon)) continue;
      if (sector.floorHeight > feetY + STEP_HEIGHT + 1e-4) continue;
      if (!result || sector.floorHeight > result.floor) {
        result = {
          floor: sector.floorHeight,
          ceiling: sector.ceilingHeight,
          slope: 0,
          gradientX: 0,
          gradientZ: 0,
          sector,
          solid: false,
        };
      } else if (result && Math.abs(sector.floorHeight - result.floor) < 1e-4) {
        result.ceiling = Math.min(result.ceiling, sector.ceilingHeight);
      }
    }
    if (!result) return null;

    for (const solid of result.sector.polyhedra || []) {
      const { bottom, top } = this.level.getPolyhedronHeights(solid, result.sector);
      if (top - bottom < 1e-4) continue;
      if (!pointInPolygon(x, z, solid.polygon)) continue;

      if (solid.type === 'profile') {
        // The profile is interpolated between its two ends: both the section
        // scale and the floor/ceiling of the cross-section change with t.
        const local = this.profileLocal(solid, x, z);
        if (!local) continue;
        const range = profileVerticalRange(solid.section, local.u);
        if (!range) continue;
        const ends = this.level.getProfileEnds(solid, result.sector);
        const bottom = ends.a.bottom + (ends.b.bottom - ends.a.bottom) * local.t;
        const top = ends.a.top + (ends.b.top - ends.a.top) * local.t;
        const height = top - bottom;
        const topY = bottom + range.top * height;
        const bottomY = bottom + range.bottom * height;
        if (feetY < bottomY - 1e-4) {
          result.ceiling = Math.min(result.ceiling, bottomY);
          continue;
        }
        if (topY <= feetY + STEP_HEIGHT + 1e-4 && topY > result.floor) {
          result.floor = topY;
          result.slope = 0;
          result.gradientX = 0;
          result.gradientZ = 0;
          result.solid = true;
        }
        continue;
      }

      if (solid.type === 'pyramid_up') {
        // A walkable sloped top: let the normal step logic decide whether the
        // surface rises slowly enough. The side faces are not separate walls.
        if (bottom > feetY + BODY_HEIGHT - 1e-4) continue;
        const surface = this.pyramidSurfaceHeight(solid, bottom, top, x, z);
        if (surface > result.floor) {
          const gradient = this.pyramidGradientAt(solid, bottom, top, x, z);
          result.floor = surface;
          result.slope = gradient.slope;
          result.gradientX = gradient.x;
          result.gradientZ = gradient.z;
          result.solid = true;
        }
        if (feetY < bottom - 1e-4) result.ceiling = Math.min(result.ceiling, bottom);
        continue;
      }

      if (top <= feetY + STEP_HEIGHT + 1e-4 && top > result.floor) {
        result.floor = top;
        result.slope = 0;
        result.gradientX = 0;
        result.gradientZ = 0;
        result.ceiling = Math.min(result.ceiling, result.sector.ceilingHeight);
        result.solid = true;
      }
      if (feetY < bottom - 1e-4) {
        result.ceiling = Math.min(result.ceiling, bottom);
      }
    }
    return result;
  }

  /** Local (u across the section, t along the profile) coordinates. */
  profileLocal(solid, x, z) {
    return profileUV(solid, x, z);
  }

  solidCrossSection(solid, bottom, top, y) {
    if (solid.type === 'prism' || top - bottom < 1e-6) return solid.polygon;
    const t = clamp((y - bottom) / (top - bottom), 0, 1);
    if (solid.type === 'pyramid_up') {
      return solid.polygon.map((point) => ({
        x: point.x + (solid.apex.x - point.x) * t,
        z: point.z + (solid.apex.z - point.z) * t,
      }));
    }
    return solid.polygon.map((point) => ({
      x: solid.apex.x + (point.x - solid.apex.x) * t,
      z: solid.apex.z + (point.z - solid.apex.z) * t,
    }));
  }

  collectBlockingSegments(feetY) {
    const low = feetY + STEP_HEIGHT + 0.002;
    const high = feetY + BODY_HEIGHT;
    const segments = [];

    for (let sectorIndex = 0; sectorIndex < this.level.sectors.length; sectorIndex++) {
      const sector = this.level.sectors[sectorIndex];
      for (let edgeIndex = 0; edgeIndex < sector.polygon.length; edgeIndex++) {
        const sections = this.level.getWallSections(sectorIndex, edgeIndex);
        let blocking = false;
        for (const section of sections) {
          if (section.ceiling > low && section.floor < high) {
            blocking = true;
            break;
          }
        }
        if (!blocking) continue;
        const a = sector.polygon[edgeIndex];
        const b = sector.polygon[(edgeIndex + 1) % sector.polygon.length];
        segments.push({ x1: a.x, z1: a.z, x2: b.x, z2: b.z });
      }

      // Solids use the same circle-vs-segment push-out as walls. Pyramids are
      // conservatively blocked by their base footprint; the prism and the
      // flat pyramid base are also valid standing surfaces.
      for (const solid of sector.polyhedra || []) {
        if (solid.type === 'pyramid_up') continue;
        const { bottom, top } = this.level.getPolyhedronHeights(solid, sector);
        if (top - bottom < 1e-4 || top <= low || bottom >= high) continue;
        if (solid.type === 'profile') {
          const ends = this.level.getProfileEnds(solid, sector);
          let sectionMin = Infinity;
          let sectionMax = -Infinity;
          for (const point of solid.section) {
            if (point.y < sectionMin) sectionMin = point.y;
            if (point.y > sectionMax) sectionMax = point.y;
          }
          const lowest = (end) => end.bottom + sectionMin * (end.top - end.bottom);
          const highest = (end) => end.bottom + sectionMax * (end.top - end.bottom);
          const solidBottom = Math.min(lowest(ends.a), lowest(ends.b));
          const solidTop = Math.max(highest(ends.a), highest(ends.b));
          if (solidTop <= low || solidBottom >= high) continue;
          // Conservative footprint: if any part of the profile intersects the
          // body vertically, the whole quadrilateral is impassable.
          for (let edgeIndex = 0; edgeIndex < solid.polygon.length; edgeIndex++) {
            const a = solid.polygon[edgeIndex];
            const b = solid.polygon[(edgeIndex + 1) % solid.polygon.length];
            segments.push({ x1: a.x, z1: a.z, x2: b.x, z2: b.z });
          }
          continue;
        }
        const sampleY = solid.type === 'pyramid_down' ? Math.min(top, high) : bottom;
        const section = this.solidCrossSection(solid, bottom, top, sampleY);
        for (let edgeIndex = 0; edgeIndex < section.length; edgeIndex++) {
          const a = section[edgeIndex];
          const b = section[(edgeIndex + 1) % section.length];
          segments.push({ x1: a.x, z1: a.z, x2: b.x, z2: b.z });
        }
      }
    }
    return segments;
  }

  resolveWalls(candidateX, candidateZ, blockers, safeX, safeZ) {
    let x = candidateX;
    let z = candidateZ;

    for (let iteration = 0; iteration < 4; iteration++) {
      let pushed = false;
      for (const segment of blockers) {
        const dx = segment.x2 - segment.x1;
        const dz = segment.z2 - segment.z1;
        const lengthSq = dx * dx + dz * dz;
        if (lengthSq < 1e-8) continue;
        const t = clamp(((x - segment.x1) * dx + (z - segment.z1) * dz) / lengthSq, 0, 1);
        const closestX = segment.x1 + dx * t;
        const closestZ = segment.z1 + dz * t;
        let offsetX = x - closestX;
        let offsetZ = z - closestZ;
        let distance = Math.hypot(offsetX, offsetZ);

        if (distance >= RADIUS) continue;

        if (distance < 1e-6) {
          const length = Math.sqrt(lengthSq);
          let nx = -dz / length;
          let nz = dx / length;
          if ((safeX - closestX) * nx + (safeZ - closestZ) * nz < 0) {
            nx = -nx;
            nz = -nz;
          }
          x = closestX + nx * RADIUS;
          z = closestZ + nz * RADIUS;
        } else {
          const push = RADIUS - distance + 1e-4;
          x += (offsetX / distance) * push;
          z += (offsetZ / distance) * push;
        }
        pushed = true;
      }
      if (!pushed) break;
    }

    TMP.x = x;
    TMP.z = z;
    return TMP;
  }

  getEyePosition(out = vec3.create()) {
    out[0] = this.feet[0];
    out[1] = this.feet[1] + EYE_HEIGHT;
    out[2] = this.feet[2];
    return out;
  }
}
