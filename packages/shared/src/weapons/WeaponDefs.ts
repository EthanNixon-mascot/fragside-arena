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

// AK-47: strong vertical climb for ~9 shots, then left/right sweeps ("7"/inverted T)
const AK47_PATTERN: RecoilPoint[] = [
  P(0, 0), P(0.56, -0.04), P(1.28, 0.06), P(2.18, -0.12), P(3.16, -0.26), P(4.18, -0.42), P(5.12, -0.64), P(5.92, -0.96),
  P(6.48, -1.42), P(6.78, -1.96), P(6.92, -2.28), P(7.0, -2.04), P(7.06, -1.28), P(7.12, -0.34), P(7.18, 0.68), P(7.22, 1.62),
  P(7.26, 2.34), P(7.28, 2.66), P(7.3, 2.42), P(7.32, 1.84), P(7.34, 0.96), P(7.36, 0.02), P(7.38, -0.94), P(7.4, -1.78),
  P(7.42, -2.28), P(7.44, -2.14), P(7.46, -1.42), P(7.48, -0.44), P(7.5, 0.58), P(7.52, 1.38),
];

// M4A1: gentler climb, tighter sweeps
const M4A1_PATTERN: RecoilPoint[] = [
  P(0, 0), P(0.42, 0.02), P(0.96, -0.05), P(1.62, 0.08), P(2.34, -0.12), P(3.06, -0.28), P(3.74, -0.52), P(4.3, -0.82),
  P(4.72, -1.16), P(5.02, -1.42), P(5.2, -1.3), P(5.32, -0.86), P(5.38, -0.24), P(5.42, 0.48), P(5.46, 1.18), P(5.48, 1.72),
  P(5.52, 1.98), P(5.54, 1.85), P(5.58, 1.38), P(5.62, 0.72), P(5.64, 0.04), P(5.66, -0.62), P(5.68, -1.24), P(5.7, -1.62),
  P(5.72, -1.52), P(5.74, -1.04), P(5.76, -0.36), P(5.78, 0.42), P(5.8, 1.06), P(5.82, 1.32),
];

// MP5-SD: low climb, slight right drift then wobble — forgiving
const MP5_PATTERN: RecoilPoint[] = [
  P(0, 0), P(0.3, 0.0), P(0.66, -0.04), P(1.06, -0.1), P(1.48, -0.18), P(1.9, -0.3), P(2.28, -0.44), P(2.6, -0.6),
  P(2.86, -0.74), P(3.06, -0.8), P(3.2, -0.7), P(3.3, -0.44), P(3.38, -0.1), P(3.44, 0.26), P(3.5, 0.58), P(3.54, 0.8),
  P(3.58, 0.86), P(3.62, 0.7), P(3.66, 0.4), P(3.7, 0.04), P(3.72, -0.32), P(3.74, -0.6), P(3.76, -0.74), P(3.78, -0.66),
  P(3.8, -0.4), P(3.82, -0.06), P(3.84, 0.28), P(3.86, 0.54), P(3.88, 0.66), P(3.9, 0.56),
];

const DEAGLE_PATTERN: RecoilPoint[] = [P(0, 0), P(2.6, 0.2), P(4.9, -0.3), P(6.7, 0.4), P(8.0, -0.2), P(8.9, 0.5), P(9.5, 0.1)];
const USP_PATTERN: RecoilPoint[] = [
  P(0, 0), P(0.9, 0.05), P(1.8, -0.08), P(2.6, 0.1), P(3.3, -0.12), P(3.9, 0.15), P(4.4, -0.1), P(4.8, 0.12),
  P(5.1, -0.08), P(5.35, 0.1), P(5.55, -0.06), P(5.7, 0.08),
];
const GLOCK_PATTERN: RecoilPoint[] = [
  P(0, 0), P(0.7, -0.05), P(1.45, 0.08), P(2.15, -0.1), P(2.8, 0.14), P(3.35, -0.12), P(3.8, 0.16), P(4.15, -0.1),
  P(4.45, 0.12), P(4.7, -0.08), P(4.9, 0.1), P(5.05, -0.06), P(5.2, 0.08), P(5.3, -0.05), P(5.4, 0.06), P(5.48, -0.04),
  P(5.55, 0.05), P(5.6, -0.03), P(5.65, 0.04), P(5.7, 0),
];
const AWM_PATTERN: RecoilPoint[] = [P(0, 0), P(3.4, 0)];

export const WEAPONS: Record<WeaponId, WeaponDef> = {
  ak47: {
    id: 'ak47', name: 'AK-47', slot: 'primary', pickable: true, automatic: true,
    rpm: 600, magSize: 30, reserveAmmo: 90, reloadTime: 2.43, drawTime: 1.0,
    damage: 36, armorPenetration: 0.775, rangeModifier: 0.98, penetrationPower: 2.0, maxRange: 200,
    moveSpeedUnits: 215, shotSlowdown: 0.12, shotStamina: 9.5,
    spread: { stand: 0.06, crouch: 0.045, move: 4.6, air: 9.0, perShot: 0.35, recoverTime: 0.38 },
    recoil: { pattern: AK47_PATTERN, viewKick: 0.45, resetTime: 0.45 },
    tracerEvery: 1,
  },
  m4a1: {
    id: 'm4a1', name: 'M4A1', slot: 'primary', pickable: true, automatic: true,
    rpm: 666, magSize: 30, reserveAmmo: 90, reloadTime: 3.07, drawTime: 1.0,
    damage: 33, armorPenetration: 0.70, rangeModifier: 0.97, penetrationPower: 2.0, maxRange: 200,
    moveSpeedUnits: 225, shotSlowdown: 0.10, shotStamina: 8.2,
    spread: { stand: 0.05, crouch: 0.035, move: 4.0, air: 8.5, perShot: 0.3, recoverTime: 0.34 },
    recoil: { pattern: M4A1_PATTERN, viewKick: 0.45, resetTime: 0.42 },
    tracerEvery: 1,
  },
  awm: {
    id: 'awm', name: 'AWM', slot: 'primary', pickable: true, automatic: false,
    rpm: 41, magSize: 5, reserveAmmo: 30, reloadTime: 3.67, drawTime: 1.25,
    damage: 115, armorPenetration: 0.975, rangeModifier: 0.99, penetrationPower: 2.5, maxRange: 300,
    moveSpeedUnits: 200, scopedMoveSpeedUnits: 100, shotSlowdown: 0.32, shotStamina: 34.0,
    spread: { stand: 0.0, crouch: 0.0, move: 7.5, air: 14, perShot: 0, recoverTime: 0.2, unscoped: 5.5 },
    recoil: { pattern: AWM_PATTERN, viewKick: 0.6, resetTime: 1.2 },
    scope: { fovs: [40, 12] },
    tracerEvery: 1,
  },
  deagle: {
    id: 'deagle', name: 'Desert Eagle', slot: 'primary', pickable: true, automatic: false,
    rpm: 267, magSize: 7, reserveAmmo: 35, reloadTime: 2.2, drawTime: 0.9,
    damage: 53, armorPenetration: 0.932, rangeModifier: 0.85, penetrationPower: 2.0, maxRange: 150,
    moveSpeedUnits: 230, shotSlowdown: 0.20, shotStamina: 18.0,
    spread: { stand: 0.09, crouch: 0.07, move: 3.4, air: 8.0, perShot: 1.6, recoverTime: 0.55 },
    recoil: { pattern: DEAGLE_PATTERN, viewKick: 0.55, resetTime: 0.6 },
    tracerEvery: 1,
  },
  mp5sd: {
    id: 'mp5sd', name: 'MP5-SD', slot: 'primary', pickable: true, automatic: true,
    rpm: 750, magSize: 30, reserveAmmo: 120, reloadTime: 2.63, drawTime: 1.0,
    damage: 27, armorPenetration: 0.625, rangeModifier: 0.85, penetrationPower: 1.0, maxRange: 120,
    moveSpeedUnits: 235, shotSlowdown: 0.06, shotStamina: 5.0,
    spread: { stand: 0.12, crouch: 0.09, move: 2.2, air: 6.5, perShot: 0.22, recoverTime: 0.3 },
    recoil: { pattern: MP5_PATTERN, viewKick: 0.42, resetTime: 0.36 },
    tracerEvery: 1,
  },
  usp: {
    id: 'usp', name: 'USP-S', slot: 'secondary', pickable: false, automatic: false,
    rpm: 352, magSize: 12, reserveAmmo: 24, reloadTime: 2.2, drawTime: 0.75,
    damage: 35, armorPenetration: 0.505, rangeModifier: 0.91, penetrationPower: 1.0, maxRange: 100,
    moveSpeedUnits: 240, shotSlowdown: 0.08, shotStamina: 7.0,
    spread: { stand: 0.07, crouch: 0.05, move: 2.4, air: 6.0, perShot: 0.55, recoverTime: 0.32 },
    recoil: { pattern: USP_PATTERN, viewKick: 0.48, resetTime: 0.4 },
    tracerEvery: 1,
  },
  glock: {
    id: 'glock', name: 'Glock-18', slot: 'secondary', pickable: false, automatic: false,
    rpm: 400, magSize: 20, reserveAmmo: 40, reloadTime: 2.27, drawTime: 0.75,
    damage: 30, armorPenetration: 0.47, rangeModifier: 0.85, penetrationPower: 1.0, maxRange: 100,
    moveSpeedUnits: 240, shotSlowdown: 0.075, shotStamina: 6.5,
    spread: { stand: 0.1, crouch: 0.08, move: 2.6, air: 6.0, perShot: 0.45, recoverTime: 0.3 },
    recoil: { pattern: GLOCK_PATTERN, viewKick: 0.48, resetTime: 0.38 },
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
