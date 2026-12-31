import { clamp } from './math.js';

const PLAYER_ATTACK_RANGE = 3.0;
const PLAYER_ATTACK_DAMAGE = 38;
const PLAYER_ATTACK_COOLDOWN = 0.34;
const PLAYER_ATTACK_CONE = 0.2;
const KNOCKBACK = 0.28;
const MAX_STEP_UP = 0.36;

/**
 * Runtime enemy state. Level data stays untouched: spawns live in
 * `level.enemies`, while position, health, cooldowns and death flags live in
 * `entries`. Re-entering game mode calls `reset()`, so playtesting always
 * starts from the authored spawn points.
 *
 * Movement reuses the player's collision queries (`findSupport`,
 * `collectBlockingSegments`, `resolveWalls`), which keeps enemy navigation
 * consistent with walls, portals and polyhedra without a navmesh.
 */
export class EnemyManager {
  constructor(level, player) {
    this.level = level;
    this.player = player;
    this.entries = [];
    this.kills = 0;
    this.playerAttackCooldown = 0;
    this.onSound = null;
    this.reset();
  }

  setLevel(level, player = this.player) {
    this.level = level;
    this.player = player;
    this.reset();
  }

  reset() {
    this.entries = (this.level.enemies || []).map((spawn, index) => {
      const support = this.supportAt(spawn.x, spawn.z, spawn.y + 0.5, true);
      return {
        spawn,
        x: spawn.x,
        y: support ? support.floor : spawn.y,
        z: spawn.z,
        yaw: spawn.yaw,
        health: spawn.health,
        cooldown: 0.35 + (index % 5) * 0.09,
        hurt: 0,
        attack: 0,
        dead: false,
        phase: (index * 1.73) % (Math.PI * 2),
      };
    });
    this.kills = 0;
    this.playerAttackCooldown = 0;
  }

  get livingCount() {
    return this.entries.reduce((count, entry) => count + (entry.dead ? 0 : 1), 0);
  }

  get totalCount() {
    return this.entries.length;
  }

  supportAt(x, z, feetY, allowFallback = false) {
    const support = this.player.findSupport(x, z, feetY);
    if (support || !allowFallback) return support;
    const sectorIndex = this.level.findSectorIndexAt(x, z);
    const sector = this.level.sectors[sectorIndex];
    if (!sector) return null;
    return {
      floor: sector.floorHeight,
      ceiling: sector.ceilingHeight,
      sector,
      solid: false,
      slope: 0,
    };
  }

  update(dt) {
    const player = this.player;
    if (!player) return;
    this.playerAttackCooldown = Math.max(0, this.playerAttackCooldown - dt);
    if (player.dead) return;

    for (const entry of this.entries) {
      if (entry.dead) continue;
      const spawn = entry.spawn;
      entry.hurt = Math.max(0, entry.hurt - dt * 3.4);
      entry.attack = Math.max(0, entry.attack - dt * 4.2);
      entry.cooldown = Math.max(-1, entry.cooldown - dt);

      let dx = player.feet[0] - entry.x;
      let dz = player.feet[2] - entry.z;
      let distance = Math.hypot(dx, dz);
      const vertical = Math.abs(player.feet[1] - entry.y);
      if (distance > 1e-5) entry.yaw = Math.atan2(dx, -dz);

      const reach = spawn.attackRange + player.radius;
      if (distance <= reach && vertical < Math.max(1.2, spawn.height)) {
        if (entry.cooldown <= 0) {
          entry.cooldown = spawn.attackCooldown;
          entry.attack = 1;
          player.takeDamage(spawn.damage);
          this.onSound?.('enemy_attack', {
            volume: clamp(spawn.damage / 18, 0.5, 1),
            rate: 0.9 + Math.random() * 0.16,
          });
        }
      } else if (distance > reach * 0.82 && distance > 1e-5) {
        this.moveEntry(entry, dx / distance, dz / distance, spawn.speed, dt);
      }
    }

    this.separate();
  }

  moveEntry(entry, dirX, dirZ, speed, dt) {
    const blockers = this.player.collectBlockingSegments(entry.y);
    const step = speed * dt;
    const substeps = clamp(Math.ceil(step / 0.16), 1, 6);
    const stepDt = dt / substeps;
    const startX = entry.x;
    const startZ = entry.z;

    const tryMove = (mx, mz) => {
      if (Math.abs(mx) < 1e-7 && Math.abs(mz) < 1e-7) return false;
      const resolved = this.player.resolveWalls(
        entry.x + mx,
        entry.z + mz,
        blockers,
        startX,
        startZ,
      );
      const nextX = resolved.x;
      const nextZ = resolved.z;
      const support = this.player.findSupport(nextX, nextZ, entry.y);
      if (!support || support.floor > entry.y + MAX_STEP_UP) return false;
      entry.x = nextX;
      entry.z = nextZ;
      entry.y = support.floor;
      return true;
    };

    for (let index = 0; index < substeps; index++) {
      if (tryMove(dirX * speed * stepDt, dirZ * speed * stepDt)) continue;
      const slidX = tryMove(dirX * speed * stepDt, 0);
      const slidZ = tryMove(0, dirZ * speed * stepDt);
      if (!slidX && !slidZ) break;
    }
  }

  separate() {
    const entries = this.entries;
    for (let i = 0; i < entries.length; i++) {
      const a = entries[i];
      if (a.dead) continue;
      for (let j = i + 1; j < entries.length; j++) {
        const b = entries[j];
        if (b.dead) continue;
        let dx = b.x - a.x;
        let dz = b.z - a.z;
        let distance = Math.hypot(dx, dz);
        const minimum = a.spawn.radius + b.spawn.radius;
        if (distance >= minimum) continue;
        if (distance < 1e-5) {
          dx = 1;
          dz = 0;
          distance = 1;
        }
        const push = (minimum - distance) * 0.5;
        a.x -= (dx / distance) * push;
        a.z -= (dz / distance) * push;
        b.x += (dx / distance) * push;
        b.z += (dz / distance) * push;
      }
    }

    // Do not let a body occupy the player's capsule; the attack range is a
    // little larger, so the enemy can still reach without intersecting.
    const player = this.player;
    for (const entry of entries) {
      if (entry.dead) continue;
      let dx = entry.x - player.feet[0];
      let dz = entry.z - player.feet[2];
      let distance = Math.hypot(dx, dz);
      const minimum = entry.spawn.radius + player.radius * 0.9;
      if (distance >= minimum) continue;
      if (distance < 1e-5) {
        dx = 1;
        dz = 0;
        distance = 1;
      }
      const push = minimum - distance;
      entry.x += (dx / distance) * push;
      entry.z += (dz / distance) * push;
    }
  }

  /**
   * Player melee. The nearest living enemy inside a short cone in front of the
   * camera takes damage and is nudged back; a kill increments `kills`.
   */
  playerAttack(camera) {
    if (this.playerAttackCooldown > 0) return { hit: false, cooldown: true };
    this.playerAttackCooldown = PLAYER_ATTACK_COOLDOWN;
    const fx = Math.sin(camera.yaw);
    const fz = -Math.cos(camera.yaw);
    let best = null;
    let bestDistance = Infinity;

    for (const entry of this.entries) {
      if (entry.dead) continue;
      const dx = entry.x - this.player.feet[0];
      const dz = entry.z - this.player.feet[2];
      const distance = Math.hypot(dx, dz);
      if (distance > PLAYER_ATTACK_RANGE || distance < 1e-5) continue;
      const vertical = Math.abs(entry.y - this.player.feet[1]);
      if (vertical > entry.spawn.height + 0.6) continue;
      const dot = (dx * fx + dz * fz) / distance;
      if (dot < PLAYER_ATTACK_CONE) continue;
      if (distance < bestDistance) {
        best = entry;
        bestDistance = distance;
      }
    }

    if (!best) return { hit: false };

    best.health -= PLAYER_ATTACK_DAMAGE;
    best.hurt = 1;
    const dx = best.x - this.player.feet[0];
    const dz = best.z - this.player.feet[2];
    const distance = Math.max(1e-5, Math.hypot(dx, dz));
    best.x += (dx / distance) * KNOCKBACK;
    best.z += (dz / distance) * KNOCKBACK;
    const killed = best.health <= 0;
    if (killed) {
      best.dead = true;
      best.health = 0;
      this.kills += 1;
      this.onSound?.('enemy_death', { volume: 1, rate: 0.95 });
    } else {
      this.onSound?.('enemy_hurt', { volume: 0.9, rate: 1 });
    }
    return {
      hit: true,
      enemy: best.spawn,
      killed,
      health: best.health,
      kills: this.kills,
    };
  }
}
