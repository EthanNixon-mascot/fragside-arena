import { Vector3 } from 'three';

export enum HitGroup {
  Head = 0,
  Chest = 1,
  Stomach = 2,
  Arm = 3,
  Leg = 4,
}

export const HIT_GROUP_MULTIPLIER: Record<HitGroup, number> = {
  [HitGroup.Head]: 4.0,
  [HitGroup.Chest]: 1.0,
  [HitGroup.Stomach]: 1.25,
  [HitGroup.Arm]: 1.0,
  [HitGroup.Leg]: 0.75,
};

/** Legs are not covered by kevlar in CS; everything else is (head by the helmet). */
export const HIT_GROUP_ARMORED: Record<HitGroup, boolean> = {
  [HitGroup.Head]: true,
  [HitGroup.Chest]: true,
  [HitGroup.Stomach]: true,
  [HitGroup.Arm]: true,
  [HitGroup.Leg]: false,
};

/**
 * Capsule in player-local space (origin at feet, facing -Z, +X = right).
 * Two poses (stand / crouch) are blended by duckAmount. Upper-body capsules additionally pitch
 * around the waist pivot so aiming up/down moves the head like a real body would.
 */
interface CapsuleDef {
  group: HitGroup;
  radius: number;
  stand: [number, number, number, number, number, number];
  crouch: [number, number, number, number, number, number];
  /** Participates in the upper-body pitch lean. */
  upper: boolean;
}

// Proportions modeled on a 1.83 m operator holding a rifle (right-handed).
const DEFS: CapsuleDef[] = [
  { group: HitGroup.Head, radius: 0.105, stand: [0, 1.62, -0.03, 0, 1.72, -0.02], crouch: [0, 1.16, -0.12, 0, 1.26, -0.11], upper: true },
  { group: HitGroup.Chest, radius: 0.17, stand: [0, 1.22, 0, 0, 1.44, -0.02], crouch: [0, 0.8, -0.05, 0, 1.0, -0.09], upper: true },
  { group: HitGroup.Stomach, radius: 0.155, stand: [0, 0.92, 0, 0, 1.12, 0], crouch: [0, 0.56, 0.0, 0, 0.74, -0.03], upper: false },
  // Arms reach forward to the rifle
  { group: HitGroup.Arm, radius: 0.055, stand: [0.2, 1.42, -0.02, 0.16, 1.24, -0.3], crouch: [0.2, 0.98, -0.1, 0.16, 0.82, -0.36], upper: true },
  { group: HitGroup.Arm, radius: 0.05, stand: [0.16, 1.24, -0.3, 0.02, 1.32, -0.5], crouch: [0.16, 0.82, -0.36, 0.02, 0.9, -0.56], upper: true },
  { group: HitGroup.Arm, radius: 0.055, stand: [-0.2, 1.42, -0.02, -0.14, 1.26, -0.28], crouch: [-0.2, 0.98, -0.1, -0.14, 0.84, -0.34], upper: true },
  { group: HitGroup.Arm, radius: 0.05, stand: [-0.14, 1.26, -0.28, -0.02, 1.3, -0.62], crouch: [-0.14, 0.84, -0.34, -0.02, 0.88, -0.66], upper: true },
  // Legs
  { group: HitGroup.Leg, radius: 0.085, stand: [0.11, 0.86, 0, 0.12, 0.47, 0.02], crouch: [0.13, 0.5, 0, 0.16, 0.42, -0.36], upper: false },
  { group: HitGroup.Leg, radius: 0.065, stand: [0.12, 0.47, 0.02, 0.12, 0.08, 0.05], crouch: [0.16, 0.42, -0.36, 0.15, 0.06, -0.2], upper: false },
  { group: HitGroup.Leg, radius: 0.085, stand: [-0.11, 0.86, 0, -0.12, 0.47, 0.02], crouch: [-0.13, 0.5, 0, -0.17, 0.3, 0.12], upper: false },
  { group: HitGroup.Leg, radius: 0.065, stand: [-0.12, 0.47, 0.02, -0.12, 0.08, 0.05], crouch: [-0.17, 0.3, 0.12, -0.15, 0.04, 0.28], upper: false },
];

export interface PosedCapsule {
  group: HitGroup;
  radius: number;
  a: Vector3;
  b: Vector3;
}

export interface HitboxPose {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  duckAmount: number;
}

export function createHitboxSet(): PosedCapsule[] {
  return DEFS.map((d) => ({ group: d.group, radius: d.radius, a: new Vector3(), b: new Vector3() }));
}

const WAIST_STAND = 1.05;
const WAIST_CROUCH = 0.68;
/** Fraction of view pitch applied as spine lean. */
const SPINE_PITCH_SHARE = 0.45;

function poseLocal(out: Vector3, px: number, py: number, pz: number, upper: boolean, waistY: number, lean: number): void {
  if (upper) {
    // rotate around X axis through the waist pivot (positive pitch = looking up → lean back)
    const dy = py - waistY;
    const c = Math.cos(lean);
    const s = Math.sin(lean);
    out.set(px, waistY + dy * c + pz * s, -dy * s + pz * c);
  } else {
    out.set(px, py, pz);
  }
}

/** Poses all capsules into world space for the given player pose. `out` from createHitboxSet(). */
export function poseHitboxes(out: PosedCapsule[], pose: HitboxPose): PosedCapsule[] {
  const t = pose.duckAmount;
  const waist = WAIST_STAND + (WAIST_CROUCH - WAIST_STAND) * t;
  const lean = pose.pitch * SPINE_PITCH_SHARE;
  const cos = Math.cos(pose.yaw);
  const sin = Math.sin(pose.yaw);
  for (let i = 0; i < DEFS.length; i++) {
    const d = DEFS[i];
    const o = out[i];
    const L = (k: number) => d.stand[k] + (d.crouch[k] - d.stand[k]) * t;
    poseLocal(o.a, L(0), L(1), L(2), d.upper, waist, lean);
    poseLocal(o.b, L(3), L(4), L(5), d.upper, waist, lean);
    for (const v of [o.a, o.b]) {
      const lx = v.x;
      const lz = v.z;
      v.set(pose.x + lx * cos + lz * sin, pose.y + v.y, pose.z - lx * sin + lz * cos);
    }
  }
  return out;
}

const _ba = new Vector3();
const _oa = new Vector3();
const _oc = new Vector3();

function raySphere(origin: Vector3, dir: Vector3, center: Vector3, r: number): number {
  _oc.subVectors(origin, center);
  const b = dir.dot(_oc);
  const c = _oc.dot(_oc) - r * r;
  const h = b * b - c;
  if (h < 0) return -1;
  const t = -b - Math.sqrt(h);
  return t >= 0 ? t : -1;
}

/**
 * Ray vs capsule (Inigo Quilez's closed-form). `dir` must be normalized.
 * Returns the entry distance, or -1 on miss / when the origin is inside.
 */
export function rayCapsule(origin: Vector3, dir: Vector3, cap: PosedCapsule): number {
  _ba.subVectors(cap.b, cap.a);
  _oa.subVectors(origin, cap.a);
  const r = cap.radius;
  const baba = _ba.dot(_ba);
  const bard = _ba.dot(dir);
  const baoa = _ba.dot(_oa);
  const rdoa = dir.dot(_oa);
  const oaoa = _oa.dot(_oa);
  const a = baba - bard * bard;
  if (a < 1e-9) {
    // Ray parallel to the capsule axis: nearest cap sphere decides.
    const t0 = raySphere(origin, dir, cap.a, r);
    const t1 = raySphere(origin, dir, cap.b, r);
    if (t0 < 0) return t1;
    if (t1 < 0) return t0;
    return Math.min(t0, t1);
  }
  const b = baba * rdoa - baoa * bard;
  const c = baba * oaoa - baoa * baoa - r * r * baba;
  const h = b * b - a * c;
  if (h < 0) return -1;
  const t = (-b - Math.sqrt(h)) / a;
  const y = baoa + t * bard;
  if (y > 0 && y < baba) return t >= 0 ? t : -1;
  return raySphere(origin, dir, y <= 0 ? cap.a : cap.b, r);
}

export interface HitboxHit {
  group: HitGroup;
  distance: number;
}

/** Nearest capsule hit along a ray (head wins ties within 1 mm so headshots aren't stolen by arms). */
export function raycastHitboxes(origin: Vector3, dir: Vector3, set: PosedCapsule[], maxDist = Infinity): HitboxHit | null {
  let best: HitboxHit | null = null;
  for (const cap of set) {
    const t = rayCapsule(origin, dir, cap);
    if (t < 0 || t > maxDist) continue;
    if (!best || t < best.distance - 0.001 || (Math.abs(t - best.distance) <= 0.001 && cap.group === HitGroup.Head)) {
      best = { group: cap.group, distance: t };
    }
  }
  return best;
}
