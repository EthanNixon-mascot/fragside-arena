import { BufferAttribute, BufferGeometry, DoubleSide, Line3, Ray, Triangle, Vector3, Box3 } from 'three';
import { MeshBVH, type ExtendedTriangle } from 'three-mesh-bvh';
import type { MapData } from '../maps/MapData';
import { MaterialId } from '../materials';

export interface RayHit {
  distance: number;
  point: Vector3;
  normal: Vector3;
  material: MaterialId;
  /** true when the ray enters the solid (hits a front face). */
  entering: boolean;
}

export interface CapsuleMoveResult {
  grounded: boolean;
  hitCeiling: boolean;
  /** Normal of the walkable ground under the player when grounded. */
  groundNormal: Vector3;
}

/** Surfaces with normal.y above this are walkable (≈ 45.6°, Source uses 0.7). */
export const WALKABLE_NORMAL_Y = 0.7;

const _segment = new Line3();
const _triPoint = new Vector3();
const _capPoint = new Vector3();
const _dir = new Vector3();
const _box = new Box3();
const _start = new Vector3();
const _delta = new Vector3();
const _ray = new Ray();
const _tri = new Triangle();
const _n = new Vector3();

/**
 * Static world collision built on a BVH over the map triangles. Identical code runs on the
 * client (prediction) and server (authority) so movement and bullet traces agree.
 */
export class CollisionWorld {
  readonly geometry: BufferGeometry;
  readonly bvh: MeshBVH;
  private readonly triMaterial: Uint8Array;

  constructor(map: MapData) {
    const geom = new BufferGeometry();
    geom.setAttribute('position', new BufferAttribute(map.positions, 3));
    // Per-vertex material id so it survives the BVH's index reordering.
    const vertMat = new Uint8Array(map.positions.length / 3);
    for (let t = 0; t < map.materials.length; t++) {
      vertMat[t * 3] = vertMat[t * 3 + 1] = vertMat[t * 3 + 2] = map.materials[t];
    }
    geom.setAttribute('materialId', new BufferAttribute(vertMat, 1));
    this.geometry = geom;
    this.bvh = new MeshBVH(geom, { targetLeafSize: 8 });
    this.triMaterial = vertMat;
  }

  /** Material of a triangle index as reported by BVH callbacks/raycasts (post-reorder). */
  materialOfFace(faceIndex: number): MaterialId {
    const index = this.geometry.index!;
    return this.triMaterial[index.getX(faceIndex * 3)] as MaterialId;
  }

  /**
   * Pushes a vertical capsule (feet at `pos`) out of all intersecting triangles.
   * Returns the accumulated push vector in `outPush`. Mutates `pos`.
   */
  resolveCapsule(pos: Vector3, radius: number, height: number, outPush: Vector3, onContact?: (normal: Vector3) => void): void {
    outPush.set(0, 0, 0);
    // A few relaxation passes handle corners where pushing from one face moves into another.
    for (let pass = 0; pass < 4; pass++) {
      _segment.start.set(pos.x, pos.y + radius, pos.z);
      _segment.end.set(pos.x, pos.y + height - radius, pos.z);
      _box.makeEmpty();
      _box.expandByPoint(_segment.start);
      _box.expandByPoint(_segment.end);
      _box.min.addScalar(-radius);
      _box.max.addScalar(radius);
      _start.copy(_segment.start);
      let touched = false;
      this.bvh.shapecast({
        intersectsBounds: (b) => b.intersectsBox(_box),
        intersectsTriangle: (tri: ExtendedTriangle) => {
          const dist = tri.closestPointToSegment(_segment, _triPoint, _capPoint);
          if (dist < radius) {
            const depth = radius - dist;
            if (dist > 1e-6) {
              _dir.subVectors(_capPoint, _triPoint).divideScalar(dist);
            } else {
              tri.getNormal(_dir);
            }
            _segment.start.addScaledVector(_dir, depth);
            _segment.end.addScaledVector(_dir, depth);
            onContact?.(_dir);
            touched = true;
          }
          return false;
        },
      });
      if (!touched) break;
      _delta.subVectors(_segment.start, _start);
      pos.add(_delta);
      outPush.add(_delta);
    }
  }

  /** True if a capsule at `pos` would overlap world geometry (used for uncrouch / step checks). */
  capsuleBlocked(pos: Vector3, radius: number, height: number, skin = 0.005): boolean {
    _segment.start.set(pos.x, pos.y + radius, pos.z);
    _segment.end.set(pos.x, pos.y + height - radius, pos.z);
    _box.makeEmpty();
    _box.expandByPoint(_segment.start);
    _box.expandByPoint(_segment.end);
    _box.min.addScalar(-radius);
    _box.max.addScalar(radius);
    const r = radius - skin;
    return this.bvh.shapecast({
      intersectsBounds: (b) => b.intersectsBox(_box),
      intersectsTriangle: (tri: ExtendedTriangle) => tri.closestPointToSegment(_segment, _triPoint, _capPoint) < r,
    });
  }

  /** Closest solid hit along a ray (both faces), or null. */
  raycastFirst(origin: Vector3, dir: Vector3, maxDist = Infinity): RayHit | null {
    _ray.origin.copy(origin);
    _ray.direction.copy(dir);
    const hit = this.bvh.raycastFirst(_ray, DoubleSide, 0, maxDist);
    if (!hit || hit.faceIndex == null) return null;
    return this.toRayHit(hit.distance, hit.point, hit.faceIndex, dir);
  }

  /** All surface crossings along a ray sorted by distance (entry and exit faces). */
  raycastAll(origin: Vector3, dir: Vector3, maxDist = Infinity): RayHit[] {
    _ray.origin.copy(origin);
    _ray.direction.copy(dir);
    const hits = this.bvh.raycast(_ray, DoubleSide, 0, maxDist);
    const out: RayHit[] = [];
    for (const h of hits) {
      if (h.faceIndex == null) continue;
      out.push(this.toRayHit(h.distance, h.point, h.faceIndex, dir));
    }
    out.sort((a, b) => a.distance - b.distance);
    // A ray through a shared triangle edge reports the same crossing twice — collapse duplicates
    // (same distance and same facing) so entry/exit pairing stays correct.
    const dedup: RayHit[] = [];
    for (const h of out) {
      const prev = dedup[dedup.length - 1];
      if (prev && Math.abs(prev.distance - h.distance) < 1e-5 && prev.entering === h.entering) continue;
      dedup.push(h);
    }
    return dedup;
  }

  /** Line-of-sight test between two points (true = clear). */
  lineOfSight(a: Vector3, b: Vector3): boolean {
    _dir.subVectors(b, a);
    const len = _dir.length();
    if (len < 1e-6) return true;
    _dir.divideScalar(len);
    return this.raycastFirst(a, _dir, len) === null;
  }

  private toRayHit(distance: number, point: Vector3, faceIndex: number, dir: Vector3): RayHit {
    const index = this.geometry.index!;
    const pos = this.geometry.attributes.position as BufferAttribute;
    const i0 = index.getX(faceIndex * 3);
    const i1 = index.getX(faceIndex * 3 + 1);
    const i2 = index.getX(faceIndex * 3 + 2);
    _tri.a.fromBufferAttribute(pos, i0);
    _tri.b.fromBufferAttribute(pos, i1);
    _tri.c.fromBufferAttribute(pos, i2);
    _tri.getNormal(_n);
    return {
      distance,
      point: point.clone(),
      normal: _n.clone(),
      material: this.triMaterial[i0] as MaterialId,
      entering: _n.dot(dir) < 0,
    };
  }
}
