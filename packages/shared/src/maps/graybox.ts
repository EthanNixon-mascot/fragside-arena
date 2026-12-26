import { MaterialId as M } from '../materials';
import { buildMap, pushRamp, type BoxSpec, type MapData } from './MapData';

/**
 * fs_duel_graybox — Phase 0/1 test arena. Point-symmetric so both sides are fair.
 * It deliberately contains every penetration material and wall thickness class so
 * gunplay can be tuned before the art pass replaces this with a modeled map (Phase 2).
 *
 * Side 0 spawns at +Z, side 1 at -Z. Playable area ≈ 26 m (X) × 44 m (Z).
 */

const W = 26; // inner width (X)
const L = 44; // inner length (Z)
const WALL_H = 6;

/** Elements defined for the +Z half; mirrored through the origin for the -Z half. */
const halfElements: BoxSpec[] = [
  // Spawn bunker: 25 cm brick front shield + cheek walls (blocks spawn wallbangs while leaving
  // wide left/right W+A and W+D exits out of spawn)
  { c: [0, 1.1, 17.2], s: [4.6, 2.2, 0.25], m: M.Brick },
  { c: [-2.2, 1.1, 17.65], s: [0.25, 2.2, 1.1], m: M.Brick },
  { c: [2.2, 1.1, 17.65], s: [0.25, 2.2, 1.1], m: M.Brick },

  // Side lanes: thin concrete half-walls (8 cm — rifles penetrate, pistols don't)
  { c: [-9.5, 0.55, 12], s: [4, 1.1, 0.08], m: M.Concrete },
  { c: [9.5, 0.55, 12], s: [4, 1.1, 0.08], m: M.Concrete },

  // Thick concrete pillars (60 cm — impenetrable)
  { c: [-5.5, 1.75, 8], s: [1.2, 3.5, 1.2], m: M.Concrete },
  { c: [6.5, 1.75, 6.5], s: [1.2, 3.5, 1.2], m: M.Concrete },

  // Drywall partition (10 cm) with a wide mid doorway + glass window panel
  { c: [-8.75, 1.5, 4], s: [8.5, 3, 0.1], m: M.Drywall },
  { c: [-2.65, 1.5, 4], s: [0.7, 3, 0.1], m: M.Drywall },
  { c: [-3.8, 0.5, 4], s: [1.6, 1.0, 0.1], m: M.Drywall },
  { c: [-3.8, 2.6, 4], s: [1.6, 0.8, 0.1], m: M.Drywall },
  { c: [-3.8, 1.6, 4], s: [1.6, 1.2, 0.02], m: M.Glass },

  // Wooden crates (solid 1.2 m — stop bullets) and a wooden fence panel (4 cm — easy wallbang)
  { c: [8.4, 0.6, 14.5], s: [1.2, 1.2, 1.2], m: M.Wood },
  { c: [9.6, 0.6, 14.5], s: [1.2, 1.2, 1.2], m: M.Wood },
  { c: [9.0, 1.8, 14.5], s: [1.2, 1.2, 1.2], m: M.Wood, yaw: 0.2 },
  { c: [4, 1.0, 10.5], s: [3, 2.0, 0.04], m: M.Wood },

  // Steel plate cover (impenetrable)
  { c: [-10, 0.7, 7.5], s: [2.0, 1.4, 0.05], m: M.Steel },

  // Raised platform with stairs (step-up test) — concrete
  { c: [10.5, 0.6, 2.5], s: [4, 1.2, 3], m: M.Concrete },
  { c: [10.5, 0.15, 4.45], s: [4, 0.3, 0.3], m: M.Concrete },
  { c: [10.5, 0.45, 4.15], s: [4, 0.3, 0.3], m: M.Concrete },
  { c: [10.5, 0.75, 3.85], s: [4, 0.3, 0.3], m: M.Concrete },
];

/** Hollow shipping container built from 3 cm sheet-metal walls (penetrable). */
function containerBoxes(cx: number, cz: number, yaw: number): BoxSpec[] {
  const t = 0.03;
  const w = 2.4;
  const h = 2.6;
  const len = 4.6;
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  const at = (lx: number, lz: number): [number, number] => [cx + lx * cos + lz * sin, cz - lx * sin + lz * cos];
  const parts: { l: [number, number]; y: number; s: [number, number, number] }[] = [
    { l: [-w / 2 + t / 2, 0], y: h / 2, s: [t, h, len] },
    { l: [w / 2 - t / 2, 0], y: h / 2, s: [t, h, len] },
    { l: [0, -len / 2 + t / 2], y: h / 2, s: [w - 2 * t, h, t] },
    { l: [0, len / 2 - t / 2], y: h / 2, s: [w - 2 * t, h, t] },
    { l: [0, 0], y: h - t / 2, s: [w - 2 * t, t, len - 2 * t] },
  ];
  return parts.map((p) => {
    const [x, z] = at(p.l[0], p.l[1]);
    return { c: [x, p.y, z], s: p.s, m: M.SheetMetal, yaw };
  });
}

function mirror(b: BoxSpec): BoxSpec {
  return { ...b, c: [-b.c[0], b.c[1], -b.c[2]], yaw: (b.yaw ?? 0) + Math.PI };
}

export function buildGrayboxMap(): MapData {
  const boxes: BoxSpec[] = [
    // floor slab (impenetrable ground)
    { c: [0, -0.5, 0], s: [W + 2, 1, L + 2], m: M.Ground },
    // perimeter (1 m concrete)
    { c: [0, WALL_H / 2, L / 2 + 0.5], s: [W + 2, WALL_H, 1], m: M.Concrete },
    { c: [0, WALL_H / 2, -L / 2 - 0.5], s: [W + 2, WALL_H, 1], m: M.Concrete },
    { c: [W / 2 + 0.5, WALL_H / 2, 0], s: [1, WALL_H, L], m: M.Concrete },
    { c: [-W / 2 - 0.5, WALL_H / 2, 0], s: [1, WALL_H, L], m: M.Concrete },
    // mid: hollow container + two brick blocks
    ...containerBoxes(0, 0, 0.12),
    { c: [6.2, 0.9, 0], s: [1.6, 1.8, 1.6], m: M.Brick },
    { c: [-6.2, 0.9, 0], s: [1.6, 1.8, 1.6], m: M.Brick },
    ...halfElements,
    ...halfElements.map(mirror),
  ];

  return buildMap(
    {
      id: 'fs_duel_graybox',
      name: 'Duel Graybox',
      spawns: [
        { side: 0, x: -1.0, y: 0, z: 19.5, yaw: 0 },
        { side: 0, x: 1.0, y: 0, z: 19.5, yaw: 0 },
        { side: 1, x: 1.0, y: 0, z: -19.5, yaw: Math.PI },
        { side: 1, x: -1.0, y: 0, z: -19.5, yaw: Math.PI },
      ],
      bounds: { min: [-W / 2, -1, -L / 2], max: [W / 2, WALL_H + 4, L / 2] },
    },
    boxes,
    (out, mats) => {
      // ramps up to the raised platforms (wood decking ramps)
      pushRamp(out, mats, [10.5, 0, -0.75], [3, 1.2, 3.5], M.Wood, Math.PI);
      pushRamp(out, mats, [-10.5, 0, 0.75], [3, 1.2, 3.5], M.Wood, 0);
    },
  );
}
