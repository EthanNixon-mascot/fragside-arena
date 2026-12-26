import { MaterialId } from '../materials';

export type TeamSide = 0 | 1;

export interface SpawnPoint {
  side: TeamSide;
  x: number;
  y: number;
  z: number;
  /** radians, three.js convention (0 faces -Z) */
  yaw: number;
}

/**
 * Engine-agnostic map description shared by client (rendering) and server (collision/penetration).
 * Triangles are non-indexed: 9 floats per triangle, wound CCW when viewed from outside so the
 * geometric normal points out of the solid. Penetrable geometry MUST be closed solids so the
 * bullet tracer can pair entry/exit faces to measure wall thickness.
 */
export interface MapData {
  id: string;
  name: string;
  positions: Float32Array;
  /** One MaterialId per triangle. */
  materials: Uint8Array;
  spawns: SpawnPoint[];
  /** Axis-aligned playable bounds (for kill-plane / sanity checks). */
  bounds: { min: [number, number, number]; max: [number, number, number] };
}

export interface BoxSpec {
  /** center */
  c: [number, number, number];
  /** full size (x, y, z) */
  s: [number, number, number];
  m: MaterialId;
  /** rotation about +Y in radians */
  yaw?: number;
}

/**
 * Builds closed, outward-facing box triangles. Faces are emitted CCW-from-outside so
 * cross(b - a, c - a) points away from the box center.
 */
export function pushBox(out: number[], mats: number[], box: BoxSpec): void {
  const [cx, cy, cz] = box.c;
  const hx = box.s[0] / 2;
  const hy = box.s[1] / 2;
  const hz = box.s[2] / 2;
  const cos = Math.cos(box.yaw ?? 0);
  const sin = Math.sin(box.yaw ?? 0);
  // 8 corners: index bits (x,y,z) → +/- half extents
  const corner = (ix: number, iy: number, iz: number): [number, number, number] => {
    const lx = ix ? hx : -hx;
    const ly = iy ? hy : -hy;
    const lz = iz ? hz : -hz;
    // rotate about Y (three.js: x' = x cos + z sin, z' = -x sin + z cos)
    return [cx + lx * cos + lz * sin, cy + ly, cz - lx * sin + lz * cos];
  };
  const p = [
    corner(0, 0, 0), corner(1, 0, 0), corner(1, 1, 0), corner(0, 1, 0),
    corner(0, 0, 1), corner(1, 0, 1), corner(1, 1, 1), corner(0, 1, 1),
  ];
  // quads listed CCW when viewed from outside
  const quads: [number, number, number, number][] = [
    [4, 5, 6, 7], // +Z
    [1, 0, 3, 2], // -Z
    [5, 1, 2, 6], // +X
    [0, 4, 7, 3], // -X
    [3, 7, 6, 2], // +Y
    [0, 1, 5, 4], // -Y
  ];
  for (const [a, b, c, d] of quads) {
    out.push(...p[a], ...p[b], ...p[c]);
    out.push(...p[a], ...p[c], ...p[d]);
    mats.push(box.m, box.m);
  }
}

/** Ramp wedge: rises along local -Z from y0 (at +Z end) to y0+height (at -Z end). Closed solid. */
export function pushRamp(
  out: number[],
  mats: number[],
  c: [number, number, number],
  s: [number, number, number],
  m: MaterialId,
  yaw = 0,
): void {
  const [cx, cy, cz] = c;
  const hx = s[0] / 2;
  const hz = s[2] / 2;
  const h = s[1];
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  const tr = (lx: number, ly: number, lz: number): [number, number, number] => [
    cx + lx * cos + lz * sin,
    cy + ly,
    cz - lx * sin + lz * cos,
  ];
  // bottom quad corners and top edge at -Z
  const b0 = tr(-hx, 0, hz), b1 = tr(hx, 0, hz), b2 = tr(hx, 0, -hz), b3 = tr(-hx, 0, -hz);
  const t2 = tr(hx, h, -hz), t3 = tr(-hx, h, -hz);
  const tri = (a: number[], b: number[], d: number[]) => {
    out.push(...a, ...b, ...d);
    mats.push(m);
  };
  // slope (faces up / +Z)
  tri(b0, b1, t2); tri(b0, t2, t3);
  // back wall (-Z)
  tri(b2, b3, t3); tri(b2, t3, t2);
  // bottom (-Y)
  tri(b0, b3, b2); tri(b0, b2, b1);
  // sides
  tri(b1, b2, t2); // +X
  tri(b3, b0, t3); // -X
}

export function buildMap(
  meta: Omit<MapData, 'positions' | 'materials'>,
  boxes: BoxSpec[],
  extra?: (out: number[], mats: number[]) => void,
): MapData {
  const out: number[] = [];
  const mats: number[] = [];
  for (const b of boxes) pushBox(out, mats, b);
  extra?.(out, mats);
  return { ...meta, positions: new Float32Array(out), materials: new Uint8Array(mats) };
}
