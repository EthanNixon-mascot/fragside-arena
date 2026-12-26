import { Vector3 } from 'three';
import type { CollisionWorld, RayHit } from '../collision/CollisionWorld';
import { m2u, DEG2RAD } from '../constants';
import { MATERIALS, MaterialId } from '../materials';
import { mulberry32 } from '../math/rng';
import {
  HIT_GROUP_ARMORED,
  HIT_GROUP_MULTIPLIER,
  HitGroup,
  rayCapsule,
  type PosedCapsule,
} from '../hitboxes/Hitboxes';
import { MOVE, type PlayerMoveState } from '../movement/PlayerMove';
import { samplePattern, type WeaponDef } from './WeaponDefs';

// ---------------------------------------------------------------------------------------------
// Penetration
// ---------------------------------------------------------------------------------------------

/** Damage retained per wall = 1 − BASE − cost × PER_COST (clamped ≥ 0). */
export const PENETRATION_DAMAGE_LOSS_BASE = 0.15;
export const PENETRATION_DAMAGE_LOSS_PER_COST = 0.25;
export const MAX_PENETRATIONS = 4;

/** Penetration cost of a wall: thickness in cm × resistance / 10. */
export function penetrationCost(thicknessMeters: number, material: MaterialId): number {
  const m = MATERIALS[material];
  if (!m.penetrable) return Infinity;
  return (thicknessMeters * 100 * m.resistance) / 10;
}

export interface BulletTarget {
  id: number;
  hitboxes: PosedCapsule[];
  armored: boolean;
}

export interface BulletImpact {
  point: Vector3;
  normal: Vector3;
  material: MaterialId;
  /** 'entry' = bullet hits the wall face, 'exit' = bullet emerges (wallbang). */
  kind: 'entry' | 'exit';
}

export interface BulletPlayerHit {
  targetId: number;
  group: HitGroup;
  distance: number;
  damage: number;
  /** Number of walls the bullet passed through before the hit. */
  wallsPenetrated: number;
}

export interface BulletResult {
  impacts: BulletImpact[];
  hit: BulletPlayerHit | null;
  /** Where the bullet ended (tracer end). */
  end: Vector3;
  wallsPenetrated: number;
}

interface SolidInterval {
  enter: RayHit;
  exit: RayHit | null;
  resistanceMaterial: MaterialId;
}

/** Groups sorted surface crossings into solid intervals using an inside-depth counter. */
function buildIntervals(hits: RayHit[]): SolidInterval[] {
  const out: SolidInterval[] = [];
  let depth = 0;
  let cur: SolidInterval | null = null;
  for (const h of hits) {
    if (h.entering) {
      if (depth === 0) {
        cur = { enter: h, exit: null, resistanceMaterial: h.material };
      } else if (cur && worse(h.material, cur.resistanceMaterial)) {
        cur.resistanceMaterial = h.material;
      }
      depth++;
    } else if (depth > 0) {
      depth--;
      if (depth === 0 && cur) {
        cur.exit = h;
        out.push(cur);
        cur = null;
      }
    }
    // exits while depth == 0 mean the ray started inside a solid; ignore them
  }
  if (cur) out.push(cur); // entered but never exited: treated as impenetrable
  return out;
}

function worse(a: MaterialId, b: MaterialId): boolean {
  const ma = MATERIALS[a];
  const mb = MATERIALS[b];
  if (!ma.penetrable) return true;
  if (!mb.penetrable) return false;
  return ma.resistance > mb.resistance;
}

function nearestTarget(
  origin: Vector3,
  dir: Vector3,
  targets: BulletTarget[],
  minDist: number,
  maxDist: number,
): { target: BulletTarget; group: HitGroup; distance: number } | null {
  let best: { target: BulletTarget; group: HitGroup; distance: number } | null = null;
  for (const t of targets) {
    for (const cap of t.hitboxes) {
      const d = rayCapsule(origin, dir, cap);
      if (d < minDist || d > maxDist) continue;
      if (!best || d < best.distance - 0.001 || (Math.abs(d - best.distance) <= 0.001 && cap.group === HitGroup.Head)) {
        best = { target: t, group: cap.group, distance: d };
      }
    }
  }
  return best;
}

/** Final health damage for one bullet (CS rules: range falloff, hit group, armor; floored). */
export function computeDamage(def: WeaponDef, group: HitGroup, distance: number, damageScale: number, armored: boolean): number {
  let dmg = def.damage * Math.pow(def.rangeModifier, m2u(distance) / 500) * damageScale * HIT_GROUP_MULTIPLIER[group];
  if (armored && HIT_GROUP_ARMORED[group]) dmg *= def.armorPenetration;
  return Math.max(0, Math.floor(dmg));
}

/**
 * Traces one bullet through the world with CS-style penetration. Stops at the first player hit.
 * `dir` must be normalized.
 */
export function traceBullet(
  world: CollisionWorld,
  origin: Vector3,
  dir: Vector3,
  def: WeaponDef,
  targets: BulletTarget[],
): BulletResult {
  const hits = world.raycastAll(origin, dir, def.maxRange);
  const intervals = buildIntervals(hits);
  const impacts: BulletImpact[] = [];
  let power = def.penetrationPower;
  let damageScale = 1;
  let walls = 0;
  let segStart = 0;

  const finishAt = (dist: number): Vector3 => origin.clone().addScaledVector(dir, dist);

  for (const iv of intervals) {
    // Players in the open segment before this wall
    const p = nearestTarget(origin, dir, targets, segStart, iv.enter.distance);
    if (p) {
      return {
        impacts,
        hit: { targetId: p.target.id, group: p.group, distance: p.distance, damage: computeDamage(def, p.group, p.distance, damageScale, p.target.armored), wallsPenetrated: walls },
        end: finishAt(p.distance),
        wallsPenetrated: walls,
      };
    }
    impacts.push({ point: iv.enter.point, normal: iv.enter.normal, material: iv.enter.material, kind: 'entry' });
    if (!iv.exit || walls >= MAX_PENETRATIONS) {
      return { impacts, hit: null, end: iv.enter.point.clone(), wallsPenetrated: walls };
    }
    const cost = penetrationCost(iv.exit.distance - iv.enter.distance, iv.resistanceMaterial);
    if (cost > power) {
      return { impacts, hit: null, end: iv.enter.point.clone(), wallsPenetrated: walls };
    }
    power -= cost;
    damageScale *= Math.max(0, 1 - PENETRATION_DAMAGE_LOSS_BASE - cost * PENETRATION_DAMAGE_LOSS_PER_COST);
    walls++;
    impacts.push({ point: iv.exit.point, normal: iv.exit.normal, material: iv.exit.material, kind: 'exit' });
    segStart = iv.exit.distance;
    if (damageScale <= 0) return { impacts, hit: null, end: iv.exit.point.clone(), wallsPenetrated: walls };
  }

  const p = nearestTarget(origin, dir, targets, segStart, def.maxRange);
  if (p) {
    return {
      impacts,
      hit: { targetId: p.target.id, group: p.group, distance: p.distance, damage: computeDamage(def, p.group, p.distance, damageScale, p.target.armored), wallsPenetrated: walls },
      end: finishAt(p.distance),
      wallsPenetrated: walls,
    };
  }
  return { impacts, hit: null, end: finishAt(def.maxRange), wallsPenetrated: walls };
}

// ---------------------------------------------------------------------------------------------
// Spread & recoil runtime
// ---------------------------------------------------------------------------------------------

export interface WeaponRuntime {
  ammo: number;
  reserve: number;
  /** Sim time (s) when the next shot may fire. */
  nextFireTime: number;
  /** Sim time when the current reload completes (0 = not reloading). */
  reloadEnd: number;
  /** Sim time when the draw/deploy completes. */
  drawEnd: number;
  /** Fractional spray index (0 = first shot). */
  sprayIndex: number;
  /** Additional per-shot inaccuracy (degrees) that recovers over time. */
  bloom: number;
  lastShotTime: number;
  /** Semi-auto trigger latch. */
  triggerLatched: boolean;
  /** Snipers: 0 = unscoped, 1..n = zoom level. */
  scopeLevel: number;
  /** Total shots fired (seeds the spread RNG). */
  shotCounter: number;
}

export function createWeaponRuntime(def: WeaponDef, now = 0): WeaponRuntime {
  return {
    ammo: def.magSize,
    reserve: def.reserveAmmo,
    nextFireTime: now,
    reloadEnd: 0,
    drawEnd: now + def.drawTime,
    sprayIndex: 0,
    bloom: 0,
    lastShotTime: -1e9,
    triggerLatched: false,
    scopeLevel: 0,
    shotCounter: 0,
  };
}

/** Advances recovery of spray index and bloom by dt. */
export function recoverWeapon(def: WeaponDef, rt: WeaponRuntime, now: number, dt: number): void {
  const sinceShot = now - rt.lastShotTime;
  if (sinceShot > (60 / def.rpm) * 1.08) {
    const tau = def.recoil.resetTime * 0.42;
    rt.sprayIndex = Math.max(0, rt.sprayIndex * Math.exp(-dt / tau) - (dt / Math.max(0.2, def.recoil.resetTime)) * 1.4);
    if (rt.sprayIndex < 0.05) rt.sprayIndex = 0;
  }
  rt.bloom *= Math.exp(-dt / (def.spread.recoverTime * 0.42));
  if (rt.bloom < 0.001) rt.bloom = 0;
}

/** Current inaccuracy cone half-angle (degrees) from stance, movement, bloom and scope. */
export function currentInaccuracy(def: WeaponDef, rt: WeaponRuntime, mv: PlayerMoveState): number {
  const sp = def.spread;
  let base = mv.ducked && mv.grounded ? sp.crouch : sp.stand;
  if (def.scope && rt.scopeLevel === 0 && sp.unscoped !== undefined) base = Math.max(base, sp.unscoped);
  if (!mv.grounded) return base + sp.air + rt.bloom;
  const maxU = def.scope && rt.scopeLevel > 0 && def.scopedMoveSpeedUnits ? def.scopedMoveSpeedUnits : def.moveSpeedUnits;
  const speedU = Math.hypot(mv.vx, mv.vz) * 39.37;
  const thr = maxU * MOVE.accurateSpeedFraction;
  const frac = Math.min(1, Math.max(0, (speedU - thr) / Math.max(1, maxU - thr)));
  // CS2-style steep ramp above the 34% counter-strafe threshold so run-and-gun rifles demand braking
  const moveCurve = frac <= 0 ? 0 : Math.pow(frac, 0.72);
  return base + sp.move * moveCurve + rt.bloom;
}

export type FireBlock = 'ok' | 'empty' | 'cooldown' | 'reloading' | 'drawing' | 'latched';

/**
 * Attempts to fire. On success consumes ammo, advances the spray pattern and returns 'ok'.
 * Call with `triggerDown` every tick; semi-autos require a release between shots.
 */
export function tryFire(def: WeaponDef, rt: WeaponRuntime, now: number, triggerDown: boolean): FireBlock {
  if (!triggerDown) {
    rt.triggerLatched = false;
    return 'latched';
  }
  if (!def.automatic && rt.triggerLatched) return 'latched';
  if (now < rt.drawEnd) return 'drawing';
  if (rt.reloadEnd > 0) return 'reloading';
  if (now < rt.nextFireTime) return 'cooldown';
  if (rt.ammo <= 0) return 'empty';
  rt.ammo--;
  rt.triggerLatched = true;
  // Keep cadence exact even when ticks don't divide the fire interval evenly.
  rt.nextFireTime = Math.max(rt.nextFireTime, now - 1 / 128) + 60 / def.rpm;
  rt.lastShotTime = now;
  rt.shotCounter++;
  return 'ok';
}

/** Called after a successful shot was traced: advance spray + bloom for the next shot. */
export function advanceRecoil(def: WeaponDef, rt: WeaponRuntime): void {
  rt.sprayIndex = Math.min(def.recoil.pattern.length - 1, rt.sprayIndex + 1);
  rt.bloom += def.spread.perShot;
}

export function startReload(def: WeaponDef, rt: WeaponRuntime, now: number): boolean {
  if (rt.reloadEnd > 0 || rt.ammo >= def.magSize || rt.reserve <= 0) return false;
  rt.reloadEnd = now + def.reloadTime;
  return true;
}

export function updateReload(def: WeaponDef, rt: WeaponRuntime, now: number): boolean {
  if (rt.reloadEnd > 0 && now >= rt.reloadEnd) {
    const need = def.magSize - rt.ammo;
    const take = Math.min(need, rt.reserve);
    rt.ammo += take;
    rt.reserve -= take;
    rt.reloadEnd = 0;
    rt.sprayIndex = 0;
    return true;
  }
  return false;
}

/** Recoil offset (degrees) the *next* bullet will receive — the recoil crosshair draws here. */
export function currentRecoil(def: WeaponDef, rt: WeaponRuntime): { pitch: number; yaw: number } {
  return samplePattern(def, rt.sprayIndex);
}

/**
 * Final bullet direction: view angles + spray pattern + seeded random cone.
 * Seed with hashSeed(playerId, shotCounter) so the client predicts identical spread.
 */
export function shotDirection(
  out: Vector3,
  yaw: number,
  pitch: number,
  recoil: { pitch: number; yaw: number },
  inaccuracyDeg: number,
  seed: number,
): Vector3 {
  const rng = mulberry32(seed);
  // uniform disk sample within the cone
  const r = Math.sqrt(rng()) * inaccuracyDeg;
  const a = rng() * Math.PI * 2;
  const p = pitch + (recoil.pitch + Math.sin(a) * r) * DEG2RAD;
  const y = yaw + (recoil.yaw + Math.cos(a) * r) * DEG2RAD;
  const cp = Math.cos(p);
  return out.set(-Math.sin(y) * cp, Math.sin(p), -Math.cos(y) * cp).normalize();
}

/** Applies deterministic movement speed loss & capped stamina bump when a firearm discharges. */
export function applyShotSlowdown(mv: PlayerMoveState, def: WeaponDef): void {
  if (def.shotSlowdown > 0) {
    const keep = Math.max(0.65, 1 - def.shotSlowdown);
    mv.vx *= keep;
    mv.vz *= keep;
  }
  if (def.shotStamina > 0) {
    const cap = Math.min(26, def.shotStamina * 2.5);
    if (mv.stamina < cap) {
      mv.stamina = Math.min(cap, mv.stamina + def.shotStamina);
    }
  }
}

/** Forward vector from view angles (three.js convention). */
export function viewForward(out: Vector3, yaw: number, pitch: number): Vector3 {
  const cp = Math.cos(pitch);
  return out.set(-Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp);
}
