import { Vector3 } from 'three';
import { CollisionWorld, WALKABLE_NORMAL_Y } from '../collision/CollisionWorld';
import { u2m } from '../constants';

/** Button bitmask carried in every user command. */
export const Buttons = {
  Forward: 1 << 0,
  Back: 1 << 1,
  Left: 1 << 2,
  Right: 1 << 3,
  Jump: 1 << 4,
  Duck: 1 << 5,
  Walk: 1 << 6,
  Attack: 1 << 7,
  Attack2: 1 << 8,
  Reload: 1 << 9,
  Inspect: 1 << 10,
} as const;

export interface UserCmd {
  /** Client tick this command was generated for. */
  tick: number;
  buttons: number;
  /** View angles in radians at the time of the command. */
  yaw: number;
  pitch: number;
  /** Weapon slot request (0 = none, 1..n = slot). */
  weaponSlot: number;
  /** Optional server-annotated historical tick that the client saw when firing (lag compensation). */
  viewTick?: number;
}

/** Plain, serializable player movement state (used for prediction + reconciliation). */
export interface PlayerMoveState {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  yaw: number;
  pitch: number;
  grounded: boolean;
  /** Collision hull is crouched. */
  ducked: boolean;
  /** 0 = standing eye height … 1 = fully crouched eye height (smoothed). */
  duckAmount: number;
  /** Jump button was held last tick (no auto-bhop: a fresh press is required). */
  jumpHeld: boolean;
  /** Distance accumulator for footstep events. */
  stepDist: number;
  /** CS-style jump/landing stamina (0..80): attenuates ground speed & acceleration after landing. */
  stamina: number;
}

export interface MoveParams {
  /** Weapon-dependent max ground speed in Source units/s (AK 215, M4 225, AWM 200, …). */
  maxSpeedUnits: number;
  /** Freeze time: no movement, view only. */
  frozen?: boolean;
}

export interface MoveEvents {
  jumped: boolean;
  landed: boolean;
  /** Vertical impact speed (m/s) when `landed` is true; drives camera dip and landing sound. */
  landSpeed: number;
  footstep: boolean;
}

// ---- CS:GO movement constants (converted to meters) ----
export const MOVE = {
  gravity: u2m(800),
  jumpImpulse: u2m(301.993377),
  accelerate: 5.5,
  airAccelerate: 12,
  friction: 5.2,
  stopSpeed: u2m(80),
  airWishCap: u2m(30),
  walkFraction: 0.52,
  duckFraction: 0.34,
  /** CS:GO clamps horizontal speed to 1.1 × maxspeed when jumping (no bhop speed gain). */
  bhopCapFraction: 1.1,
  /** CS:GO stamina parameters (sv_staminamax / recovery / jump / land) + immediate touchdown tag. */
  staminaMax: 80,
  staminaRecoveryRate: 60,
  staminaJumpCost: 14,
  staminaLandCost: 26,
  landingSlowdown: 0.26,
  stepHeight: u2m(18),
  radius: u2m(16),
  standHeight: u2m(72),
  crouchHeight: u2m(54),
  standEye: u2m(64),
  crouchEye: u2m(46),
  /** Seconds to go fully into/out of crouch (view). */
  duckTime: 0.125,
  /** Speed (u/s) under which weapons are fully accurate — CS:GO uses ~34% of max speed. */
  accurateSpeedFraction: 0.34,
  footstepStride: 1.85,
} as const;

export function createMoveState(x = 0, y = 0, z = 0, yaw = 0): PlayerMoveState {
  return { x, y, z, vx: 0, vy: 0, vz: 0, yaw, pitch: 0, grounded: true, ducked: false, duckAmount: 0, jumpHeld: false, stepDist: 0, stamina: 0 };
}

export function eyeHeight(s: PlayerMoveState): number {
  return MOVE.standEye + (MOVE.crouchEye - MOVE.standEye) * s.duckAmount;
}

export function hullHeight(s: PlayerMoveState): number {
  return s.ducked ? MOVE.crouchHeight : MOVE.standHeight;
}

export function horizontalSpeedUnits(s: PlayerMoveState): number {
  return Math.hypot(s.vx, s.vz) * 39.37;
}

const _pos = new Vector3();
const _probe = new Vector3();
const _push = new Vector3();
const _stepPos = new Vector3();
const _wish = new Vector3();

/**
 * One fixed-tick Source/CS:GO style player move. Pure function of (state, cmd, world) so the
 * client can replay unacknowledged commands after a server correction.
 */
export function playerMove(
  s: PlayerMoveState,
  cmd: UserCmd,
  world: CollisionWorld,
  dt: number,
  params: MoveParams,
): MoveEvents {
  const ev: MoveEvents = { jumped: false, landed: false, landSpeed: 0, footstep: false };
  s.yaw = cmd.yaw;
  s.pitch = cmd.pitch;

  if (s.stamina > 0) s.stamina = Math.max(0, s.stamina - MOVE.staminaRecoveryRate * dt);

  const wantDuck = (cmd.buttons & Buttons.Duck) !== 0;
  const jumpDown = (cmd.buttons & Buttons.Jump) !== 0;
  const jumpPressed = jumpDown && !s.jumpHeld;
  s.jumpHeld = jumpDown;

  updateDuck(s, wantDuck, world, dt);

  if (params.frozen) {
    s.vx = 0;
    s.vz = 0;
    if (!s.grounded) s.vy -= MOVE.gravity * dt;
    else s.vy = 0;
    if (!s.grounded) integrate(s, world, dt, ev, false);
    return ev;
  }

  // Wish direction (horizontal), three.js convention: forward = (-sin, 0, -cos)
  const fx = -Math.sin(s.yaw);
  const fz = -Math.cos(s.yaw);
  const rx = Math.cos(s.yaw);
  const rz = -Math.sin(s.yaw);
  let fm = 0;
  let sm = 0;
  if (cmd.buttons & Buttons.Forward) fm += 1;
  if (cmd.buttons & Buttons.Back) fm -= 1;
  if (cmd.buttons & Buttons.Right) sm += 1;
  if (cmd.buttons & Buttons.Left) sm -= 1;
  _wish.set(fx * fm + rx * sm, 0, fz * fm + rz * sm);
  const hasWish = _wish.lengthSq() > 1e-6;
  if (hasWish) _wish.normalize();

  const staminaScale = 1 - s.stamina / 100;
  let maxSpeed = u2m(params.maxSpeedUnits) * staminaScale;
  if (s.ducked && s.grounded) maxSpeed *= MOVE.duckFraction;
  else if (cmd.buttons & Buttons.Walk) maxSpeed *= MOVE.walkFraction;

  if (s.grounded) {
    if (jumpPressed) {
      // CS:GO: jump from ground, clamp horizontal speed to 1.1 × max (no bhop gain), skip friction
      const cap = u2m(params.maxSpeedUnits) * MOVE.bhopCapFraction * staminaScale;
      const hs = Math.hypot(s.vx, s.vz);
      if (hs > cap) {
        s.vx *= cap / hs;
        s.vz *= cap / hs;
      }
      // Fresh jump (stamina == 0) gets full impulse; chained spam-jumps dip slightly like CS stamina
      s.vy = MOVE.jumpImpulse * (1 - s.stamina / 260);
      s.stamina = Math.min(MOVE.staminaMax, s.stamina + MOVE.staminaJumpCost);
      s.grounded = false;
      ev.jumped = true;
      if (hasWish) airAccelerate(s, _wish, maxSpeed, dt);
    } else {
      applyFriction(s, dt);
      if (hasWish) accelerate(s, _wish, maxSpeed, MOVE.accelerate * (0.52 + 0.48 * staminaScale), dt);
      s.vy = 0;
    }
  } else {
    if (hasWish) airAccelerate(s, _wish, maxSpeed, dt);
  }

  if (!s.grounded) s.vy -= MOVE.gravity * dt;

  const prevX = s.x;
  const prevZ = s.z;
  integrate(s, world, dt, ev, !ev.jumped);

  if (s.grounded && !s.ducked && (cmd.buttons & Buttons.Walk) === 0) {
    s.stepDist += Math.hypot(s.x - prevX, s.z - prevZ);
    if (s.stepDist > MOVE.footstepStride) {
      s.stepDist = 0;
      ev.footstep = true;
    }
  } else if (!s.grounded || s.ducked || (cmd.buttons & Buttons.Walk) !== 0) {
    s.stepDist = Math.min(s.stepDist, MOVE.footstepStride * 0.5);
  }
  return ev;
}

function updateDuck(s: PlayerMoveState, wantDuck: boolean, world: CollisionWorld, dt: number): void {
  const diff = MOVE.standHeight - MOVE.crouchHeight;
  if (wantDuck && !s.ducked) {
    s.ducked = true;
    // In the air, crouching pulls the feet up (crouch-jump), keeping the head in place.
    if (!s.grounded) s.y += diff;
  } else if (!wantDuck && s.ducked) {
    _pos.set(s.x, s.grounded ? s.y : s.y - diff, s.z);
    if (!world.capsuleBlocked(_pos, MOVE.radius, MOVE.standHeight)) {
      s.ducked = false;
      s.y = _pos.y;
    }
  }
  const target = s.ducked ? 1 : 0;
  const rate = dt / MOVE.duckTime;
  s.duckAmount = target > s.duckAmount ? Math.min(target, s.duckAmount + rate) : Math.max(target, s.duckAmount - rate);
}

function applyFriction(s: PlayerMoveState, dt: number): void {
  const speed = Math.hypot(s.vx, s.vz);
  if (speed < 0.0025) {
    s.vx = 0;
    s.vz = 0;
    return;
  }
  const control = speed < MOVE.stopSpeed ? MOVE.stopSpeed : speed;
  const drop = control * MOVE.friction * dt;
  const scale = Math.max(0, speed - drop) / speed;
  s.vx *= scale;
  s.vz *= scale;
}

/** CS:GO scales ground acceleration by max(250 u/s, wishspeed) so walk/crouch still accelerate crisply. */
const ACCEL_SCALE_MIN = u2m(250);

function accelerate(s: PlayerMoveState, wish: Vector3, wishSpeed: number, accel: number, dt: number): void {
  const current = s.vx * wish.x + s.vz * wish.z;
  const add = wishSpeed - current;
  if (add <= 0) return;
  const accelSpeed = Math.min(accel * dt * Math.max(ACCEL_SCALE_MIN, wishSpeed), add);
  s.vx += accelSpeed * wish.x;
  s.vz += accelSpeed * wish.z;
}

function airAccelerate(s: PlayerMoveState, wish: Vector3, wishSpeed: number, dt: number): void {
  const capped = Math.min(wishSpeed, MOVE.airWishCap);
  const current = s.vx * wish.x + s.vz * wish.z;
  const add = capped - current;
  if (add <= 0) return;
  const accelSpeed = Math.min(MOVE.airAccelerate * wishSpeed * dt, add);
  s.vx += accelSpeed * wish.x;
  s.vz += accelSpeed * wish.z;
}

/**
 * Integrates velocity against the world: move, resolve, clip velocity, step up stairs and
 * snap to ground. Mutates position/velocity/grounded on `s`.
 */
function integrate(s: PlayerMoveState, world: CollisionWorld, dt: number, ev: MoveEvents, allowSnap: boolean): void {
  const r = MOVE.radius;
  const h = hullHeight(s);
  const wasGrounded = s.grounded;
  const impactSpeed = Math.max(0, -s.vy);

  // Unclipped intended velocity (used by the stair step-up retry)
  const wantVx = s.vx;
  const wantVz = s.vz;

  // Sub-step so no single move exceeds half the radius (prevents tunnelling at high speed)
  const dist = Math.hypot(s.vx, s.vy, s.vz) * dt;
  const steps = Math.max(1, Math.ceil(dist / (r * 0.5)));
  const sdt = dt / steps;

  let blockedHorizontally = false;
  let groundContact = false;
  const startX = s.x;
  const startY = s.y;
  const startZ = s.z;

  for (let i = 0; i < steps; i++) {
    _pos.set(s.x + s.vx * sdt, s.y + s.vy * sdt, s.z + s.vz * sdt);
    world.resolveCapsule(_pos, r, h, _push, (n) => {
      if (n.y > WALKABLE_NORMAL_Y) {
        groundContact = true;
        if (s.vy < 0) s.vy = 0;
      } else if (n.y < -WALKABLE_NORMAL_Y) {
        if (s.vy > 0) s.vy = 0;
      } else {
        const vn = s.vx * n.x + s.vy * n.y + s.vz * n.z;
        if (vn < 0) {
          s.vx -= n.x * vn;
          s.vy -= n.y * vn;
          s.vz -= n.z * vn;
          if (Math.abs(n.y) < 0.3) blockedHorizontally = true;
        }
      }
    });
    s.x = _pos.x;
    s.y = _pos.y;
    s.z = _pos.z;
  }

  // Stair step-up: if we were on the ground and hit a near-vertical wall, retry the intended
  // move raised by stepHeight, then drop back down. Keep it only if it got us further.
  if (wasGrounded && blockedHorizontally && s.vy <= 0) {
    _stepPos.set(startX, startY + MOVE.stepHeight, startZ);
    if (!world.capsuleBlocked(_stepPos, r, h)) {
      _stepPos.x += wantVx * dt;
      _stepPos.z += wantVz * dt;
      world.resolveCapsule(_stepPos, r, h, _push);
      _probe.copy(_stepPos);
      _probe.y -= MOVE.stepHeight + 0.01;
      let landed = false;
      world.resolveCapsule(_probe, r, h, _push, (n) => {
        if (n.y > WALKABLE_NORMAL_Y) landed = true;
      });
      const stepGain = Math.hypot(_probe.x - startX, _probe.z - startZ);
      const flatGain = Math.hypot(s.x - startX, s.z - startZ);
      if (landed && stepGain > flatGain + 1e-4 && _probe.y >= startY - 1e-3) {
        s.x = _probe.x;
        s.y = _probe.y;
        s.z = _probe.z;
        s.vx = wantVx;
        s.vz = wantVz;
        groundContact = true;
      }
    }
  }

  // Ground probe / snap. Snapping is a vertical-only sweep (bisection on capsule overlap) so it
  // never pushes the player sideways off coplanar edges; the final 2 cm contact test then
  // classifies the surface by its push normal.
  if (s.vy <= 0) {
    const touch = 0.02;
    if (wasGrounded && allowSnap && !world.capsuleBlocked(_probe.set(s.x, s.y - touch, s.z), r, h, 0)) {
      const maxDrop = MOVE.stepHeight;
      if (world.capsuleBlocked(_probe.set(s.x, s.y - maxDrop, s.z), r, h, 0)) {
        let lo = touch;
        let hi = maxDrop;
        for (let i = 0; i < 10; i++) {
          const mid = (lo + hi) * 0.5;
          if (world.capsuleBlocked(_probe.set(s.x, s.y - mid, s.z), r, h, 0)) hi = mid;
          else lo = mid;
        }
        s.y -= lo;
      }
    }
    _probe.set(s.x, s.y - touch, s.z);
    let found = false;
    world.resolveCapsule(_probe, r, h, _push, (n) => {
      if (n.y > WALKABLE_NORMAL_Y) found = true;
    });
    if (found) {
      s.x = _probe.x;
      s.y = _probe.y;
      s.z = _probe.z;
      groundContact = true;
    }
  }

  const nowGrounded = groundContact && s.vy <= 0;
  if (nowGrounded) s.vy = 0;
  if (nowGrounded && !wasGrounded) {
    ev.landed = true;
    ev.landSpeed = impactSpeed;
    if (impactSpeed > 1.2) {
      const landFrac = Math.min(1.45, Math.max(0.25, impactSpeed / MOVE.jumpImpulse));
      s.stamina = Math.min(MOVE.staminaMax, s.stamina + MOVE.staminaLandCost * landFrac);
      const damp = 1 - Math.min(0.4, MOVE.landingSlowdown * landFrac);
      s.vx *= damp;
      s.vz *= damp;
    }
  }
  s.grounded = nowGrounded;
}
