import { Vector3 } from 'three';
import {
  buildMap,
  CollisionWorld,
  createHitboxSet,
  MaterialId,
  poseHitboxes,
  pushRamp,
  type BoxSpec,
  type BulletTarget,
  type MapData,
} from '../src/index';

/** Builds a test map from boxes on a 200×200 m impenetrable ground slab. */
export function testWorld(boxes: BoxSpec[] = [], extra?: (out: number[], mats: number[]) => void): { map: MapData; world: CollisionWorld } {
  const map = buildMap(
    { id: 'test', name: 'Test', spawns: [], bounds: { min: [-100, -1, -100], max: [100, 50, 100] } },
    [{ c: [0, -0.5, 0], s: [200, 1, 200], m: MaterialId.Ground }, ...boxes],
    extra,
  );
  return { map, world: new CollisionWorld(map) };
}

export { pushRamp };

/** A standing, armored target at (x, 0, z) facing yaw. */
export function target(id: number, x: number, z: number, yaw = 0, duckAmount = 0): BulletTarget {
  const hb = poseHitboxes(createHitboxSet(), { x, y: 0, z, yaw, pitch: 0, duckAmount });
  return { id, hitboxes: hb, armored: true };
}

export const v = (x: number, y: number, z: number) => new Vector3(x, y, z);
