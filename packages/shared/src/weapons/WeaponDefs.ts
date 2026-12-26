/**
 * Weapon definitions — CS:GO-calibrated starting values. All of these are tunable live from the
 * admin panel (Phase 6); this file is the versioned default set.
 */
export type WeaponId = 'ak47' | 'm4a1' | 'awm' | 'deagle' | 'usp' | 'glock' | 'mp5sd' | 'knife';
export type WeaponSlot = 'primary' | 'secondary' | 'melee';

export interface RecoilPoint {
  /** Cumulative upward kick in degrees. */
  pitch: number;
  /** Cumulative horizontal kick in degrees (+ = left, − = right). */
  yaw: number;
}

export interface WeaponDef {
  id: WeaponId;
  name: string;
  slot: WeaponSlot;
  /** Selectable in the per-round weapon pick menu. */
  pickable: boolean;
  automatic: boolean;
  rpm: number;
  magSize: number;
  reserveAmmo: number;
  reloadTime: number;
  drawTime: number;

  /** Base damage per bullet before hit-group, armor, range and penetration modifiers. */
  damage: number;
  /** Fraction of damage that goes through armor (CS "armor ratio"/2). */
  armorPenetration: number;
  /** CS range modifier: damage *= rangeModifier ^ (distance_units / 500). */
  rangeModifier: number;
  /** Wall penetration budget. Cost per wall = thickness_cm * material.resistance / 10. */
  penetrationPower: number;
  maxRange: number;

  /** Max ground speed in Source units/s. */
  moveSpeedUnits: number;
  /** Max ground speed while scoped (snipers). */
  scopedMoveSpeedUnits?: number;
  /** Immediate horizontal velocity loss fraction when firing a round (0..0.45). */
  shotSlowdown: number;
  /** Stamina added per round fired (0..40, decays at MOVE.staminaRecoveryRate). */
  shotStamina: number;

  spread: {
    /** Standing, stationary inaccuracy (degrees, cone half-angle). */
    stand: number;
    crouch: number;
    /** Added at full run speed, scaled linearly from the accurate-speed threshold. */
    move: number;
    air: number;
    /** Added per shot, recovers over `recoverTime`. */
    perShot: number;
    recoverTime: number;
    /** Snipers: inaccuracy when not scoped. */
    unscoped?: number;
  };

  recoil: {
    /** Deterministic spray pattern (cumulative degrees per shot index). */
    pattern: RecoilPoint[];
    /** Fraction of the aim punch the camera follows (CS "view punch"). */
    viewKick: number;
    /** Seconds after the last shot until the spray index fully resets. */
    resetTime: number;
  };

  scope?: { fovs: number[] };
  /** Draw a tracer every N shots. */
  tracerEvery: number;
}

const P = (pitch: number, yaw: number): RecoilPoint => ({ pitch, yaw });

// AK-47: heavy 7.62×39mm climb to ~13.6° over ~10 rounds, then wide right/left T-sweeps (±4.5°) — demands real pull-down effort
const AK47_PATTERN: RecoilPoint[] = [
  P(0, 0), P(1.05, -0.08), P(2.42, 0.12), P(4.10, -0.24), P(5.92, -0.52), P(7.80, -0.84), P(9.52, -1.28), P(10.98, -1.88),
  P(12.02, -2.74), P(12.68, -3.72), P(13.02, -4.32), P(13.20, -3.88), P(13.32, -2.44), P(13.42, -0.64), P(13.50, 1.32), P(13.56, 3.10),
  P(13.62, 4.42), P(13.66, 4.96), P(13.70, 4.52), P(13.74, 3.42), P(13.76, 1.78), P(13.78, 0.04), P(13.80, -1.76), P(13.82, -3.32),
  P(13.84, -4.26), P(13.86, -3.98), P(13.88, -2.64), P(13.90, -0.82), P(13.92, 1.08), P(13.94, 2.56),
];

// M4A1: 5.56×45mm controlled climb to ~10.5° with tighter ±3.4° horizontal sweeps
const M4A1_PATTERN: RecoilPoint[] = [
  P(0, 0), P(0.78, 0.04), P(1.78, -0.10), P(3.00, 0.15), P(4.32, -0.22), P(5.64, -0.52), P(6.88, -0.96), P(7.92, -1.52),
  P(8.68, -2.14), P(9.22, -2.62), P(9.56, -2.40), P(9.78, -1.58), P(9.90, -0.44), P(9.98, 0.88), P(10.06, 2.16), P(10.12, 3.14),
  P(10.18, 3.62), P(10.22, 3.38), P(10.28, 2.52), P(10.34, 1.32), P(10.38, 0.08), P(10.42, -1.14), P(10.46, -2.26), P(10.50, -2.96),
  P(10.54, -2.78), P(10.56, -1.90), P(10.58, -0.66), P(10.60, 0.76), P(10.62, 1.94), P(10.64, 2.42),
];

// MP5-SD: 9×19mm submachine climb to ~7.1° with ±1.6° wobble — mobile but still requires pull-down
const MP5_PATTERN: RecoilPoint[] = [
  P(0, 0), P(0.55, 0.0), P(1.22, -0.08), P(1.96, -0.18), P(2.74, -0.34), P(3.52, -0.56), P(4.22, -0.82), P(4.82, -1.12),
  P(5.30, -1.38), P(5.66, -1.48), P(5.92, -1.30), P(6.10, -0.82), P(6.24, -0.18), P(6.36, 0.48), P(6.48, 1.08), P(6.56, 1.48),
  P(6.64, 1.60), P(6.70, 1.30), P(6.78, 0.74), P(6.84, 0.08), P(6.88, -0.60), P(6.92, -1.12), P(6.96, -1.38), P(7.00, -1.22),
  P(7.04, -0.74), P(7.08, -0.12), P(7.12, 0.52), P(7.16, 1.00), P(7.20, 1.22), P(7.24, 1.04),
];

// Desert Eagle: violent .50 AE muzzle flip — rewards paced 1-taps, punishes panic spam
const DEAGLE_PATTERN: RecoilPoint[] = [P(0, 0), P(4.6, 0.35), P(8.6, -0.55), P(11.6, 0.75), P(13.6, -0.45), P(14.8, 0.85), P(15.5, 0.2)];
const USP_PATTERN: RecoilPoint[] = [
  P(0, 0), P(1.45, 0.08), P(2.90, -0.14), P(4.20, 0.18), P(5.35, -0.22), P(6.30, 0.26), P(7.10, -0.18), P(7.75, 0.22),
  P(8.25, -0.15), P(8.65, 0.18), P(8.95, -0.12), P(9.20, 0.14),
];
const GLOCK_PATTERN: RecoilPoint[] = [
  P(0, 0), P(1.15, -0.08), P(2.38, 0.14), P(3.52, -0.18), P(4.58, 0.24), P(5.48, -0.20), P(6.22, 0.28), P(6.82, -0.18),
  P(7.32, 0.22), P(7.72, -0.15), P(8.05, 0.18), P(8.30, -0.12), P(8.52, 0.15), P(8.68, -0.10), P(8.82, 0.12), P(8.94, -0.08),
  P(9.04, 0.10), P(9.12, -0.06), P(9.18, 0.08), P(9.24, 0),
];
const AWM_PATTERN: RecoilPoint[] = [P(0, 0), P(6.2, 0.25)];

export const WEAPONS: Record<WeaponId, WeaponDef> = {
  ak47: {
    id: 'ak47', name: 'AK-47', slot: 'primary', pickable: true, automatic: true,
    rpm: 600, magSize: 30, reserveAmmo: 90, reloadTime: 2.43, drawTime: 1.0,
    damage: 36, armorPenetration: 0.775, rangeModifier: 0.98, penetrationPower: 2.0, maxRange: 200,
    moveSpeedUnits: 215, shotSlowdown: 0.065, shotStamina: 8.2,
    spread: { stand: 0.07, crouch: 0.048, move: 6.8, air: 10.5, perShot: 0.48, recoverTime: 0.44 },
    recoil: { pattern: AK47_PATTERN, viewKick: 0.64, resetTime: 0.56 },
    tracerEvery: 1,
  },
  m4a1: {
    id: 'm4a1', name: 'M4A1', slot: 'primary', pickable: true, automatic: true,
    rpm: 666, magSize: 30, reserveAmmo: 90, reloadTime: 3.07, drawTime: 1.0,
    damage: 33, armorPenetration: 0.70, rangeModifier: 0.97, penetrationPower: 2.0, maxRange: 200,
    moveSpeedUnits: 225, shotSlowdown: 0.055, shotStamina: 7.2,
    spread: { stand: 0.055, crouch: 0.038, move: 5.8, air: 9.8, perShot: 0.40, recoverTime: 0.39 },
    recoil: { pattern: M4A1_PATTERN, viewKick: 0.62, resetTime: 0.50 },
    tracerEvery: 1,
  },
  awm: {
    id: 'awm', name: 'AWM', slot: 'primary', pickable: true, automatic: false,
    rpm: 41, magSize: 5, reserveAmmo: 30, reloadTime: 3.67, drawTime: 1.25,
    damage: 115, armorPenetration: 0.975, rangeModifier: 0.99, penetrationPower: 2.5, maxRange: 300,
    moveSpeedUnits: 200, scopedMoveSpeedUnits: 100, shotSlowdown: 0.20, shotStamina: 24.0,
    spread: { stand: 0.0, crouch: 0.0, move: 8.5, air: 15, perShot: 0, recoverTime: 0.28, unscoped: 6.2 },
    recoil: { pattern: AWM_PATTERN, viewKick: 0.78, resetTime: 1.25 },
    scope: { fovs: [40, 12] },
    tracerEvery: 1,
  },
  deagle: {
    id: 'deagle', name: 'Desert Eagle', slot: 'primary', pickable: true, automatic: false,
    rpm: 267, magSize: 7, reserveAmmo: 35, reloadTime: 2.2, drawTime: 0.9,
    damage: 53, armorPenetration: 0.932, rangeModifier: 0.85, penetrationPower: 2.0, maxRange: 150,
    moveSpeedUnits: 230, shotSlowdown: 0.11, shotStamina: 13.0,
    spread: { stand: 0.09, crouch: 0.065, move: 4.8, air: 9.5, perShot: 2.35, recoverTime: 0.72 },
    recoil: { pattern: DEAGLE_PATTERN, viewKick: 0.72, resetTime: 0.72 },
    tracerEvery: 1,
  },
  mp5sd: {
    id: 'mp5sd', name: 'MP5-SD', slot: 'primary', pickable: true, automatic: true,
    rpm: 750, magSize: 30, reserveAmmo: 120, reloadTime: 2.63, drawTime: 1.0,
    damage: 27, armorPenetration: 0.625, rangeModifier: 0.85, penetrationPower: 1.0, maxRange: 120,
    moveSpeedUnits: 235, shotSlowdown: 0.032, shotStamina: 5.4,
    spread: { stand: 0.13, crouch: 0.095, move: 2.9, air: 7.2, perShot: 0.28, recoverTime: 0.34 },
    recoil: { pattern: MP5_PATTERN, viewKick: 0.58, resetTime: 0.44 },
    tracerEvery: 1,
  },
  usp: {
    id: 'usp', name: 'USP-S', slot: 'secondary', pickable: false, automatic: false,
    rpm: 352, magSize: 12, reserveAmmo: 24, reloadTime: 2.2, drawTime: 0.75,
    damage: 35, armorPenetration: 0.505, rangeModifier: 0.91, penetrationPower: 1.0, maxRange: 100,
    moveSpeedUnits: 240, shotSlowdown: 0.045, shotStamina: 5.5,
    spread: { stand: 0.075, crouch: 0.05, move: 3.1, air: 6.8, perShot: 0.78, recoverTime: 0.38 },
    recoil: { pattern: USP_PATTERN, viewKick: 0.60, resetTime: 0.46 },
    tracerEvery: 1,
  },
  glock: {
    id: 'glock', name: 'Glock-18', slot: 'secondary', pickable: false, automatic: false,
    rpm: 400, magSize: 20, reserveAmmo: 40, reloadTime: 2.27, drawTime: 0.75,
    damage: 30, armorPenetration: 0.47, rangeModifier: 0.85, penetrationPower: 1.0, maxRange: 100,
    moveSpeedUnits: 240, shotSlowdown: 0.04, shotStamina: 5.0,
    spread: { stand: 0.10, crouch: 0.08, move: 3.2, air: 6.8, perShot: 0.66, recoverTime: 0.35 },
    recoil: { pattern: GLOCK_PATTERN, viewKick: 0.60, resetTime: 0.44 },
    tracerEvery: 1,
  },
  knife: {
    id: 'knife', name: 'Combat Knife', slot: 'melee', pickable: false, automatic: true,
    rpm: 135, magSize: 1, reserveAmmo: 0, reloadTime: 0, drawTime: 0.45,
    damage: 55, armorPenetration: 0.85, rangeModifier: 1.0, penetrationPower: 0, maxRange: 1.85,
    moveSpeedUnits: 250, shotSlowdown: 0, shotStamina: 0,
    spread: { stand: 0, crouch: 0, move: 0, air: 0, perShot: 0, recoverTime: 0.1 },
    recoil: { pattern: [P(0, 0)], viewKick: 0, resetTime: 0.2 },
    tracerEvery: 0,
  },
};

export const WEAPON_IDS: WeaponId[] = ['ak47', 'm4a1', 'awm', 'deagle', 'mp5sd', 'usp', 'glock', 'knife'];
export const weaponToIndex = (id: WeaponId): number => Math.max(0, WEAPON_IDS.indexOf(id));
export const indexToWeapon = (idx: number): WeaponId => WEAPON_IDS[idx] ?? 'ak47';

export const PICKABLE_WEAPONS: WeaponId[] = WEAPON_IDS.filter((id) => WEAPONS[id].pickable);

/** Sidearm by spawn side (side 0 = USP-S, side 1 = Glock-18). */
export function sidearmFor(side: 0 | 1): WeaponId {
  return side === 0 ? 'usp' : 'glock';
}

export function fireInterval(def: WeaponDef): number {
  return 60 / def.rpm;
}

/** Recoil offset at a (possibly fractional) spray index. */
export function samplePattern(def: WeaponDef, index: number): RecoilPoint {
  const pat = def.recoil.pattern;
  const last = pat.length - 1;
  if (index <= 0) return pat[0];
  if (index >= last) {
    // Past the table end: hold the final point (patterns cover a full magazine for autos)
    return pat[last];
  }
  const i0 = Math.floor(index);
  const t = index - i0;
  const a = pat[i0];
  const b = pat[i0 + 1];
  return { pitch: a.pitch + (b.pitch - a.pitch) * t, yaw: a.yaw + (b.yaw - a.yaw) * t };
}
