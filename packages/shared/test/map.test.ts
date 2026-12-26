import { describe, expect, it } from 'vitest';
import { Triangle, Vector3 } from 'three';
import { buildGrayboxMap, CollisionWorld, MaterialId, pushBox, pushRamp } from '../src/index';
import { testWorld, v } from './helpers';

function trianglesOf(out: number[]): Triangle[] {
  const tris: Triangle[] = [];
  for (let i = 0; i < out.length; i += 9) {
    tris.push(new Triangle(v(out[i], out[i + 1], out[i + 2]), v(out[i + 3], out[i + 4], out[i + 5]), v(out[i + 6], out[i + 7], out[i + 8])));
  }
  return tris;
}

describe('map builders', () => {
  it('emits outward-facing closed boxes (incl. rotated)', () => {
    for (const yaw of [0, 0.4, Math.PI / 2, 2.5]) {
      const out: number[] = [];
      const mats: number[] = [];
      const center = new Vector3(3, 1, -2);
      pushBox(out, mats, { c: [center.x, center.y, center.z], s: [2, 1.5, 0.5], m: MaterialId.Wood, yaw });
      expect(mats).toHaveLength(12);
      for (const t of trianglesOf(out)) {
        const n = new Vector3();
        t.getNormal(n);
        const mid = new Vector3();
        t.getMidpoint(mid);
        expect(n.dot(mid.sub(center))).toBeGreaterThan(0);
      }
    }
  });

  it('emits an outward-facing closed ramp', () => {
    const out: number[] = [];
    const mats: number[] = [];
    pushRamp(out, mats, [0, 0, 0], [2, 1, 4], MaterialId.Wood, 0.7);
    expect(mats).toHaveLength(8);
    // centroid of the wedge volume (roughly) — inside for every face
    const inside = new Vector3(0, 0.3, 0);
    inside.applyAxisAngle(new Vector3(0, 1, 0), 0.7);
    for (const t of trianglesOf(out)) {
      const n = new Vector3();
      t.getNormal(n);
      const p = t.a.clone();
      expect(n.dot(p.sub(inside))).toBeGreaterThan(0);
    }
  });

  it('builds the graybox arena with consistent buffers and fair spawns', () => {
    const map = buildGrayboxMap();
    expect(map.positions.length % 9).toBe(0);
    expect(map.materials.length).toBe(map.positions.length / 9);
    expect(map.spawns.filter((s) => s.side === 0)).toHaveLength(2);
    expect(map.spawns.filter((s) => s.side === 1)).toHaveLength(2);
    // every material class is present for penetration tuning
    const present = new Set(map.materials);
    for (const m of [MaterialId.Concrete, MaterialId.Brick, MaterialId.Wood, MaterialId.SheetMetal, MaterialId.Drywall, MaterialId.Glass, MaterialId.Steel, MaterialId.Ground]) {
      expect(present.has(m)).toBe(true);
    }
  });
});

describe('collision world', () => {
  it('raycasts report material and entry/exit faces', () => {
    const { world } = testWorld([{ c: [0, 1, -5], s: [4, 2, 0.2], m: MaterialId.Drywall }]);
    const hits = world.raycastAll(v(0, 1, 0), v(0, 0, -1), 50);
    expect(hits).toHaveLength(2);
    expect(hits[0].entering).toBe(true);
    expect(hits[1].entering).toBe(false);
    expect(hits[0].material).toBe(MaterialId.Drywall);
    expect(hits[1].distance - hits[0].distance).toBeCloseTo(0.2, 4);
  });

  it('line of sight is blocked by walls', () => {
    const { world } = testWorld([{ c: [0, 1, -5], s: [4, 2, 0.2], m: MaterialId.Concrete }]);
    expect(world.lineOfSight(v(0, 1, 0), v(0, 1, -10))).toBe(false);
    expect(world.lineOfSight(v(0, 3, 0), v(0, 3, -10))).toBe(true);
  });

  it('spawns are not inside geometry', () => {
    const map = buildGrayboxMap();
    const world = new CollisionWorld(map);
    for (const s of map.spawns) {
      expect(world.capsuleBlocked(v(s.x, s.y + 0.01, s.z), 0.4, 1.83)).toBe(false);
    }
  });
});
