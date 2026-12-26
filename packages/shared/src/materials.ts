/**
 * Surface materials. Every collision triangle carries one of these IDs; they drive bullet
 * penetration, impact effects and footstep sounds. Values are tunable from the admin panel later
 * (Phase 6) — keep this table the single source of truth for defaults.
 */
export enum MaterialId {
  Concrete = 0,
  Brick = 1,
  Wood = 2,
  SheetMetal = 3,
  Drywall = 4,
  Glass = 5,
  Steel = 6,
  Ground = 7,
}

export type FootstepKind = 'concrete' | 'wood' | 'metal' | 'dirt' | 'glass';
export type ImpactKind = 'chips' | 'dust' | 'splinters' | 'sparks' | 'shatter';

export interface MaterialDef {
  id: MaterialId;
  key: string;
  name: string;
  /** false = bullets always stop (thick steel, terrain). */
  penetrable: boolean;
  /**
   * Penetration resistance. Cost of passing through a wall = thickness_cm * resistance / 10,
   * paid from the weapon's penetration power (AK = 2.0 → ~10 cm concrete or ~33 cm wood).
   */
  resistance: number;
  footstep: FootstepKind;
  impact: ImpactKind;
  /** Graybox albedo used until real PBR materials arrive (Phase 2). */
  grayboxColor: number;
}

export const MATERIALS: Record<MaterialId, MaterialDef> = {
  [MaterialId.Concrete]: { id: MaterialId.Concrete, key: 'concrete', name: 'Concrete', penetrable: true, resistance: 2.0, footstep: 'concrete', impact: 'chips', grayboxColor: 0x8a8d90 },
  [MaterialId.Brick]: { id: MaterialId.Brick, key: 'brick', name: 'Brick', penetrable: true, resistance: 1.6, footstep: 'concrete', impact: 'dust', grayboxColor: 0x9a5a48 },
  [MaterialId.Wood]: { id: MaterialId.Wood, key: 'wood', name: 'Wood', penetrable: true, resistance: 0.6, footstep: 'wood', impact: 'splinters', grayboxColor: 0x9c7a4e },
  [MaterialId.SheetMetal]: { id: MaterialId.SheetMetal, key: 'sheet_metal', name: 'Sheet metal', penetrable: true, resistance: 1.0, footstep: 'metal', impact: 'sparks', grayboxColor: 0x5f7480 },
  [MaterialId.Drywall]: { id: MaterialId.Drywall, key: 'drywall', name: 'Drywall / plaster', penetrable: true, resistance: 0.5, footstep: 'concrete', impact: 'dust', grayboxColor: 0xd8d2c4 },
  [MaterialId.Glass]: { id: MaterialId.Glass, key: 'glass', name: 'Glass', penetrable: true, resistance: 0.2, footstep: 'glass', impact: 'shatter', grayboxColor: 0x9fd3e0 },
  [MaterialId.Steel]: { id: MaterialId.Steel, key: 'steel', name: 'Thick steel', penetrable: false, resistance: 0, footstep: 'metal', impact: 'sparks', grayboxColor: 0x3c4248 },
  [MaterialId.Ground]: { id: MaterialId.Ground, key: 'ground', name: 'Ground', penetrable: false, resistance: 0, footstep: 'dirt', impact: 'dust', grayboxColor: 0x6b6a5e },
};

export function materialByKey(key: string): MaterialDef | undefined {
  return Object.values(MATERIALS).find((m) => m.key === key);
}
