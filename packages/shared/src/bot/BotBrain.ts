import { Vector3 } from 'three';
import { CollisionWorld } from '../collision/CollisionWorld';
import { MaterialId } from '../materials';
import { Buttons, eyeHeight, MOVE, type PlayerMoveState, type UserCmd } from '../movement/PlayerMove';
import { WEAPONS, type WeaponId } from '../weapons/WeaponDefs';
import type { WeaponRuntime } from '../weapons/Ballistics';

export type BotDifficulty = 'easy' | 'challenging' | 'hard';

interface DifficultyProfile {
  reactionSec: number;
  aimStiffness: number;
  aimJitterDeg: number;
  burstShots: number;
  burstPauseSec: number;
  strafeIntervalSec: number;
  headAimChance: number;
}

const PROFILES: Record<BotDifficulty, DifficultyProfile> = {
  easy: {
    reactionSec: 0.42,
    aimStiffness: 6.5,
    aimJitterDeg: 3.1,
    burstShots: 3,
    burstPauseSec: 0.34,
    strafeIntervalSec: 0.9,
    headAimChance: 0.12,
  },
  challenging: {
    reactionSec: 0.24,
    aimStiffness: 11.5,
    aimJitterDeg: 1.45,
    burstShots: 5,
    burstPauseSec: 0.22,
    strafeIntervalSec: 0.55,
    headAimChance: 0.32,
  },
  hard: {
    reactionSec: 0.15,
    aimStiffness: 17.0,
    aimJitterDeg: 0.7,
    burstShots: 6,
    burstPauseSec: 0.16,
    strafeIntervalSec: 0.4,
    headAimChance: 0.55,
  },
};

const _a = new Vector3();
const _b = new Vector3();
const _dir = new Vector3();

/**
 * Visual line-of-sight check: opaque geometry blocks vision; only transparent Glass lets a bot see
 * through a panel. Prevents bots from ever seeing or tracking players through solid walls.
 */
export function hasVisualLineOfSight(world: CollisionWorld, from: Vector3, to: Vector3): boolean {
  _dir.subVectors(to, from);
  const dist = _dir.length();
  if (dist < 1e-4) return true;
  _dir.multiplyScalar(1 / dist);
  const hits = world.raycastAll(from, _dir, dist - 0.05);
  for (const h of hits) {
    if (h.material !== MaterialId.Glass) return false;
  }
  return true;
}

/**
 * Automatic 2D walkable grid built directly from `CollisionWorld.capsuleBlocked`.
 * Guarantees bots smoothly exit U-shaped spawn bunkers, navigate doorways, and flank mid cover.
 */
export class NavGrid {
  readonly cols: number;
  readonly rows: number;
  readonly cellSize: number;
  readonly minX: number;
  readonly minZ: number;
  readonly walkable: Uint8Array;
  private readonly openCells: [number, number][] = [];

  constructor(world: CollisionWorld, minX: number, maxX: number, minZ: number, maxZ: number, cellSize = 0.4) {
    this.cellSize = cellSize;
    this.minX = minX;
    this.minZ = minZ;
    this.cols = Math.max(4, Math.floor((maxX - minX) / cellSize));
    this.rows = Math.max(4, Math.floor((maxZ - minZ) / cellSize));
    this.walkable = new Uint8Array(this.cols * this.rows);

    const clearance = MOVE.radius + 0.08;
    const probe = new Vector3();
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        const wx = this.cellX(c);
        const wz = this.cellZ(r);
        probe.set(wx, 0.06, wz);
        if (!world.capsuleBlocked(probe, clearance, MOVE.standHeight)) {
          this.walkable[r * this.cols + c] = 1;
          this.openCells.push([c, r]);
        }
      }
    }
  }

  cellX(c: number): number {
    return this.minX + (c + 0.5) * this.cellSize;
  }

  cellZ(r: number): number {
    return this.minZ + (r + 0.5) * this.cellSize;
  }

  toCell(x: number, z: number): [number, number] {
    const c = Math.max(0, Math.min(this.cols - 1, Math.floor((x - this.minX) / this.cellSize)));
    const r = Math.max(0, Math.min(this.rows - 1, Math.floor((z - this.minZ) / this.cellSize)));
    return [c, r];
  }

  nearestWalkable(x: number, z: number): [number, number] {
    const [c0, r0] = this.toCell(x, z);
    if (this.walkable[r0 * this.cols + c0]) return [c0, r0];
    let bestC = c0;
    let bestR = r0;
    let bestD = Infinity;
    for (let rad = 1; rad <= 8; rad++) {
      for (let dr = -rad; dr <= rad; dr++) {
        for (let dc = -rad; dc <= rad; dc++) {
          const c = c0 + dc;
          const r = r0 + dr;
          if (c < 0 || r < 0 || c >= this.cols || r >= this.rows) continue;
          if (!this.walkable[r * this.cols + c]) continue;
          const d = dc * dc + dr * dr;
          if (d < bestD) {
            bestD = d;
            bestC = c;
            bestR = r;
          }
        }
      }
      if (bestD < Infinity) break;
    }
    return [bestC, bestR];
  }

  /** Finds a world-space waypoint path from (sx, sz) to (gx, gz) using 8-connected A*. */
  findPath(sx: number, sz: number, gx: number, gz: number): [number, number][] {
    const [sc, sr] = this.nearestWalkable(sx, sz);
    const [gc, gr] = this.nearestWalkable(gx, gz);
    const startIdx = sr * this.cols + sc;
    const goalIdx = gr * this.cols + gc;
    if (startIdx === goalIdx) return [[this.cellX(gc), this.cellZ(gr)]];

    const total = this.cols * this.rows;
    const gScore = new Float32Array(total).fill(Infinity);
    const parent = new Int32Array(total).fill(-1);
    const closed = new Uint8Array(total);
    gScore[startIdx] = 0;

    // Tiny binary heap not even needed for <=3k nodes, but keep open list sorted by fScore
    const open: number[] = [startIdx];
    const fScore = new Float32Array(total).fill(Infinity);
    fScore[startIdx] = Math.hypot(gc - sc, gr - sr);

    const dirs = [
      [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
      [1, 1, 1.414], [-1, 1, 1.414], [1, -1, 1.414], [-1, -1, 1.414],
    ] as const;

    while (open.length > 0) {
      let bestPos = 0;
      for (let i = 1; i < open.length; i++) {
        if (fScore[open[i]] < fScore[open[bestPos]]) bestPos = i;
      }
      const cur = open[bestPos];
      open[bestPos] = open[open.length - 1];
      open.pop();

      if (cur === goalIdx) break;
      if (closed[cur]) continue;
      closed[cur] = 1;

      const cc = cur % this.cols;
      const cr = (cur / this.cols) | 0;
      for (const [dc, dr, cost] of dirs) {
        const nc = cc + dc;
        const nr = cr + dr;
        if (nc < 0 || nr < 0 || nc >= this.cols || nr >= this.rows) continue;
        const nIdx = nr * this.cols + nc;
        if (closed[nIdx] || !this.walkable[nIdx]) continue;
        // Prevent diagonal corner-cutting across blocked cells
        if (dc !== 0 && dr !== 0) {
          if (!this.walkable[cr * this.cols + nc] || !this.walkable[nr * this.cols + cc]) continue;
        }
        const tentative = gScore[cur] + cost;
        if (tentative < gScore[nIdx]) {
          parent[nIdx] = cur;
          gScore[nIdx] = tentative;
          fScore[nIdx] = tentative + Math.hypot(gc - nc, gr - nr);
          open.push(nIdx);
        }
      }
    }

    if (parent[goalIdx] === -1) return [[this.cellX(gc), this.cellZ(gr)]];

    const cells: [number, number][] = [];
    let cur = goalIdx;
    while (cur !== -1 && cur !== startIdx) {
      const c = cur % this.cols;
      const r = (cur / this.cols) | 0;
      cells.push([this.cellX(c), this.cellZ(r)]);
      cur = parent[cur];
    }
    cells.reverse();
    return cells;
  }

  /** Picks a tactical flank/mid destination deterministic from `seed`. */
  pickTacticalGoal(seed: number, enemyX?: number, enemyZ?: number): [number, number] {
    const anchors: [number, number][] = [
      [-8.0, 9.0], [8.0, 9.0], [-4.0, 6.0], [4.0, 6.0],
      [-8.2, 0.0], [8.2, 0.0], [-3.2, 0.5], [3.2, -0.5],
      [-8.0, -9.0], [8.0, -9.0], [-4.0, -6.0], [4.0, -6.0],
      [-1.0, 2.2], [1.0, -2.2],
    ];
    if (enemyX !== undefined && enemyZ !== undefined) {
      // Advance toward the enemy's half along one of the lanes
      const lane = (Math.abs(seed) % 3) - 1; // -1 left, 0 mid, +1 right
      const gx = lane * 7.2 + (enemyX * 0.25);
      const gz = enemyZ * 0.55;
      const [c, r] = this.nearestWalkable(gx, gz);
      return [this.cellX(c), this.cellZ(r)];
    }
    if (this.openCells.length === 0) return [0, 0];
    const [ax, az] = anchors[Math.abs(seed) % anchors.length];
    const [c, r] = this.nearestWalkable(ax, az);
    return [this.cellX(c), this.cellZ(r)];
  }
}

export interface BotTargetView {
  id: number;
  move: PlayerMoveState;
  hp: number;
}

export type BotBehavior = 'combat' | 'dummy_static' | 'dummy_strafe';

/**
 * Stateful tactical controller for one bot. Generates valid `UserCmd` inputs every tick so bots
 * obey the exact same physics, recoil, spread, ammo, and penetration rules as human players.
 */
export class BotBrain {
  private path: [number, number][] = [];
  private repathAt = 0;
  private firstSeenAt = -1;
  private lastSeenAt = -10;
  private readonly lastSeenPos = new Vector3();
  private strafeDir = 1;
  private nextStrafeAt = 0;
  private burstLeft = 0;
  private burstCooldownUntil = 0;
  private aimHead = false;
  private jitterYaw = 0;
  private jitterPitch = 0;
  private nextJitterAt = 0;
  private stuckCheckAt = 0;
  private lastCheckX = 0;
  private lastCheckZ = 0;
  private anchorX = 0;
  private anchorZ = 0;
  private hasAnchor = false;
  private rngState: number;

  constructor(
    readonly botId: number,
    public difficulty: BotDifficulty = 'challenging',
    public behavior: BotBehavior = 'combat',
  ) {
    this.rngState = (botId * 2654435761) >>> 0 || 1234567;
  }

  private rand(): number {
    let x = this.rngState;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x >>> 0;
    return this.rngState / 0xffffffff;
  }

  resetForRound(spawnX: number, spawnZ: number): void {
    this.path = [];
    this.repathAt = 0;
    this.firstSeenAt = -1;
    this.lastSeenAt = -10;
    this.burstLeft = 0;
    this.burstCooldownUntil = 0;
    this.stuckCheckAt = 0;
    this.lastCheckX = spawnX;
    this.lastCheckZ = spawnZ;
    this.anchorX = spawnX;
    this.anchorZ = spawnZ;
    this.hasAnchor = true;
  }

  pickRoundWeapon(round: number): WeaponId {
    const pool: WeaponId[] = ['ak47', 'm4a1', 'mp5sd', 'deagle', 'ak47', 'm4a1', 'awm'];
    return pool[(round + this.botId) % pool.length];
  }

  think(
    tick: number,
    now: number,
    dt: number,
    self: PlayerMoveState,
    weaponId: WeaponId,
    rt: WeaponRuntime,
    activeSlot: 1 | 2 | 3,
    enemies: BotTargetView[],
    world: CollisionWorld,
    nav: NavGrid,
    frozen: boolean,
  ): UserCmd {
    if (!this.hasAnchor) {
      this.anchorX = self.x;
      this.anchorZ = self.z;
      this.hasAnchor = true;
    }

    if (this.behavior === 'dummy_static') {
      return { tick, buttons: 0, yaw: self.yaw, pitch: 0, weaponSlot: 0 };
    }

    if (this.behavior === 'dummy_strafe') {
      if (now >= this.nextStrafeAt) {
        this.strafeDir = -this.strafeDir;
        this.nextStrafeAt = now + 1.15;
      }
      const dx = self.x - this.anchorX;
      if (dx > 2.2) this.strafeDir = -1;
      if (dx < -2.2) this.strafeDir = 1;
      const buttons = this.strafeDir > 0 ? Buttons.Right : Buttons.Left;
      return { tick, buttons: frozen ? 0 : buttons, yaw: self.yaw, pitch: 0, weaponSlot: 0 };
    }

    const prof = PROFILES[this.difficulty];
    let buttons = 0;
    let weaponSlot = 0;
    const def = WEAPONS[weaponId];

    // Switch back to primary at round start or reload when safe
    if (frozen) {
      return { tick, buttons: 0, yaw: self.yaw, pitch: 0, weaponSlot: activeSlot !== 1 ? 1 : 0 };
    }

    // Find closest visible enemy (strictly gated by hasVisualLineOfSight — NEVER wallhacks)
    const myEye = _a.set(self.x, self.y + eyeHeight(self), self.z);
    let visibleEnemy: BotTargetView | null = null;
    let visibleDist = Infinity;
    let nearestAny: BotTargetView | null = null;
    let nearestAnyDist = Infinity;

    for (const e of enemies) {
      const d = Math.hypot(e.move.x - self.x, e.move.z - self.z);
      if (d < nearestAnyDist) {
        nearestAnyDist = d;
        nearestAny = e;
      }
      const targetChest = _b.set(e.move.x, e.move.y + (e.move.ducked ? 0.92 : 1.32), e.move.z);
      let sees = hasVisualLineOfSight(world, myEye, targetChest);
      if (!sees) {
        const targetHead = _b.set(e.move.x, e.move.y + (e.move.ducked ? 1.2 : 1.66), e.move.z);
        sees = hasVisualLineOfSight(world, myEye, targetHead);
      }
      if (sees && d < visibleDist) {
        visibleDist = d;
        visibleEnemy = e;
      }
    }

    if (visibleEnemy) {
      if (this.firstSeenAt < 0) {
        this.firstSeenAt = now;
        this.aimHead = this.rand() < prof.headAimChance;
      }
      this.lastSeenAt = now;
      const aimY = visibleEnemy.move.y + (this.aimHead
        ? (visibleEnemy.move.ducked ? 1.2 : 1.64)
        : (visibleEnemy.move.ducked ? 0.9 : 1.28));
      this.lastSeenPos.set(visibleEnemy.move.x, aimY, visibleEnemy.move.z);
    } else {
      this.firstSeenAt = -1;
    }

    // Reload management & sidearm fallback
    if (rt.ammo === 0 && rt.reloadEnd === 0) {
      if (visibleEnemy && visibleDist < 16 && activeSlot === 1) {
        weaponSlot = 2; // emergency sidearm draw!
      } else {
        buttons |= Buttons.Reload;
      }
    } else if (!visibleEnemy && now - this.lastSeenAt > 1.2 && rt.ammo < Math.ceil(def.magSize * 0.35) && rt.reserve > 0 && rt.reloadEnd === 0) {
      buttons |= Buttons.Reload;
    }

    // Aim jitter update
    if (now >= this.nextJitterAt) {
      this.nextJitterAt = now + 0.16;
      const j = prof.aimJitterDeg * (Math.PI / 180);
      this.jitterYaw = (this.rand() * 2 - 1) * j;
      this.jitterPitch = (this.rand() * 2 - 1) * j * 0.65;
    }

    let desiredYaw = self.yaw;
    let desiredPitch = 0;

    if (visibleEnemy) {
      // Combat movement: counter-strafe / peek & occasional crouch during burst
      if (now >= this.nextStrafeAt) {
        this.strafeDir = this.rand() < 0.5 ? -1 : 1;
        this.nextStrafeAt = now + prof.strafeIntervalSec * (0.75 + this.rand() * 0.5);
      }

      const dx = this.lastSeenPos.x - myEye.x;
      const dy = this.lastSeenPos.y - myEye.y;
      const dz = this.lastSeenPos.z - myEye.z;
      const horiz = Math.max(0.01, Math.hypot(dx, dz));
      // Compensate downward for part of current weapon recoil pattern like a human pulling down
      const recoilComp = Math.min(rt.sprayIndex * 0.42, 5.5) * (Math.PI / 180);
      desiredYaw = Math.atan2(-dx, -dz) + this.jitterYaw;
      desiredPitch = Math.atan2(dy, horiz) - recoilComp + this.jitterPitch;

      const reacted = now - this.firstSeenAt >= prof.reactionSec;
      const angErr = Math.hypot(angleDiff(self.yaw, desiredYaw), desiredPitch - self.pitch);

      // Scope in with AWM before firing at range
      if (def.scope && rt.scopeLevel === 0 && visibleDist > 7 && now >= rt.drawEnd) {
        buttons |= Buttons.Attack2;
      }

      if (reacted && angErr < 0.24 && rt.ammo > 0 && rt.reloadEnd === 0) {
        if (now >= this.burstCooldownUntil) {
          if (this.burstLeft <= 0) this.burstLeft = def.automatic ? prof.burstShots : 1;

          // CS counter-strafe: brake horizontal velocity below the weapon's accuracy threshold
          const speedUnits = Math.hypot(self.vx, self.vz) * 39.37;
          const accThresh = def.moveSpeedUnits * MOVE.accurateSpeedFraction;
          if (visibleDist > 6.5 && speedUnits > accThresh * 1.05) {
            buttons |= counterStrafeButtons(self);
          } else {
            if (visibleDist > 15) buttons |= Buttons.Duck;
            const fireThisTick = def.automatic || (tick % 6 === 0);
            if (fireThisTick) {
              buttons |= Buttons.Attack;
              if (tick % 8 === 0) this.burstLeft--;
            }
          }

          if (this.burstLeft <= 0 || rt.sprayIndex >= prof.burstShots + 2) {
            this.burstLeft = 0;
            this.burstCooldownUntil = now + prof.burstPauseSec;
          }
        } else {
          // Strafe between bursts so the bot is a moving target
          buttons |= this.strafeDir > 0 ? Buttons.Right : Buttons.Left;
        }
      } else {
        buttons |= this.strafeDir > 0 ? Buttons.Right : Buttons.Left;
        if (visibleDist > 20) buttons |= Buttons.Forward;
      }
    } else {
      // Navigation: A* path toward tactical flank or enemy half
      if (now >= this.stuckCheckAt) {
        const moved = Math.hypot(self.x - this.lastCheckX, self.z - this.lastCheckZ);
        if (this.stuckCheckAt > 0 && moved < 0.32) {
          this.path = [];
          this.repathAt = 0;
        }
        this.lastCheckX = self.x;
        this.lastCheckZ = self.z;
        this.stuckCheckAt = now + 0.65;
      }

      if (this.path.length === 0 || now >= this.repathAt) {
        const seed = ((tick * 31 + this.botId * 97) ^ (this.rngState >>> 8)) | 0;
        const [gx, gz] = now - this.lastSeenAt < 3.5
          ? [this.lastSeenPos.x, this.lastSeenPos.z]
          : nav.pickTacticalGoal(seed, nearestAny?.move.x, nearestAny?.move.z);
        this.path = nav.findPath(self.x, self.z, gx, gz);
        this.repathAt = now + 2.2 + this.rand() * 0.8;
      }

      while (this.path.length > 0) {
        const [wx, wz] = this.path[0];
        if (Math.hypot(wx - self.x, wz - self.z) < 0.3) {
          this.path.shift();
        } else {
          break;
        }
      }

      if (this.path.length > 0) {
        const [wx, wz] = this.path[0];
        const moveYaw = Math.atan2(-(wx - self.x), -(wz - self.z));
        if (now - this.lastSeenAt < 1.8) {
          desiredYaw = Math.atan2(-(this.lastSeenPos.x - self.x), -(this.lastSeenPos.z - self.z));
        } else {
          desiredYaw = moveYaw;
        }
        // Snap view more briskly toward travel direction while unengaged so corridor turns are crisp
        const navAlpha = now - this.lastSeenAt < 1.8 ? 1 - Math.exp(-prof.aimStiffness * dt) : 1 - Math.exp(-18 * dt);
        const newYaw = wrapAngle(self.yaw + angleDiff(self.yaw, desiredYaw) * navAlpha);
        const newPitch = Math.max(-1.45, Math.min(1.45, self.pitch + (0 - self.pitch) * navAlpha));

        const rel = angleDiff(newYaw, moveYaw);
        const f = Math.cos(rel);
        const r = -Math.sin(rel);
        if (f > 0.25) buttons |= Buttons.Forward;
        else if (f < -0.25) buttons |= Buttons.Back;
        if (r > 0.25) buttons |= Buttons.Right;
        else if (r < -0.25) buttons |= Buttons.Left;

        return { tick, buttons, yaw: newYaw, pitch: newPitch, weaponSlot };
      }
    }

    // Smooth human-like angular tracking
    const alpha = 1 - Math.exp(-prof.aimStiffness * dt);
    const newYaw = wrapAngle(self.yaw + angleDiff(self.yaw, desiredYaw) * alpha);
    const newPitch = Math.max(-1.45, Math.min(1.45, self.pitch + (desiredPitch - self.pitch) * alpha));

    return { tick, buttons, yaw: newYaw, pitch: newPitch, weaponSlot };
  }
}

/** Returns movement buttons opposing the player's current horizontal velocity (CS counter-strafe). */
function counterStrafeButtons(s: PlayerMoveState): number {
  const fx = -Math.sin(s.yaw);
  const fz = -Math.cos(s.yaw);
  const rx = Math.cos(s.yaw);
  const rz = -Math.sin(s.yaw);
  const fwdVel = s.vx * fx + s.vz * fz;
  const rightVel = s.vx * rx + s.vz * rz;
  let b = 0;
  if (fwdVel > 0.25) b |= Buttons.Back;
  else if (fwdVel < -0.25) b |= Buttons.Forward;
  if (rightVel > 0.25) b |= Buttons.Left;
  else if (rightVel < -0.25) b |= Buttons.Right;
  return b;
}

function angleDiff(from: number, to: number): number {
  let d = to - from;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}
