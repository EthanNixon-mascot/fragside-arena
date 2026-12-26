import * as THREE from 'three';
import { MATERIALS, MaterialId, type ShotImpactWire } from '@fragside/shared';

interface ActiveTracer {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  start: THREE.Vector3;
  dir: THREE.Vector3;
  totalDist: number;
  headDist: number;
  speed: number;
  length: number;
  age: number;
  maxAge: number;
}

interface ActiveParticle {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  gravity: number;
  age: number;
  life: number;
}

const _up = new THREE.Vector3(0, 1, 0);
const _n = new THREE.Vector3();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();

const PARTICLE_COLORS: Record<string, number> = {
  sparks: 0xffb347,
  splinters: 0xc49458,
  shatter: 0xc8f4ff,
  chips: 0xb9bec4,
  dust: 0xd6cfc2,
  blood: 0xd92626,
};

/**
 * Renders live bullet tracers, entry/exit bullet-hole decals (ring-buffered up to 180 impacts so
 * spray patterns and wallbang exit holes remain readable), and material-driven impact particles.
 */
export class CombatFX {
  readonly root = new THREE.Group();
  private readonly tracers: ActiveTracer[] = [];
  private readonly particles: ActiveParticle[] = [];
  private readonly decals: THREE.Mesh[] = [];
  private decalCursor = 0;
  private readonly maxDecals = 180;

  private readonly tracerGeo = new THREE.CylinderGeometry(0.011, 0.004, 1, 6);
  private readonly particleGeo = new THREE.BoxGeometry(0.032, 0.032, 0.032);
  private readonly decalGeo = new THREE.PlaneGeometry(0.075, 0.075);
  private readonly entryDecalMat: THREE.MeshBasicMaterial;
  private readonly exitDecalMat: THREE.MeshBasicMaterial;
  private readonly particleMats = new Map<number, THREE.MeshBasicMaterial>();
  private readonly muzzleLight = new THREE.PointLight(0xffb55a, 0, 8.5, 2);

  constructor(scene: THREE.Scene) {
    this.root.name = 'combat-fx';
    scene.add(this.root);
    this.root.add(this.muzzleLight);
    this.entryDecalMat = new THREE.MeshBasicMaterial({
      map: bulletHoleTexture('#141619', 'rgba(200,200,200,0.45)'),
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    this.exitDecalMat = new THREE.MeshBasicMaterial({
      map: bulletHoleTexture('#0b0c0e', 'rgba(242,163,58,0.65)'),
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
  }

  flashMuzzleLight(pos: THREE.Vector3, suppressed: boolean, heavy: boolean): void {
    this.muzzleLight.position.copy(pos);
    this.muzzleLight.intensity = suppressed ? 1.1 : heavy ? 7.5 : 4.8;
  }

  clearDecals(): void {
    for (const d of this.decals) d.visible = false;
  }

  dispose(): void {
    this.root.removeFromParent();
  }

  /** Spawns a fast glowing bullet streak from `muzzle` to `end`. */
  spawnTracer(muzzle: THREE.Vector3, end: THREE.Vector3, heavy = false): void {
    const dir = new THREE.Vector3().subVectors(end, muzzle);
    const totalDist = dir.length();
    if (totalDist < 0.4) return;
    dir.multiplyScalar(1 / totalDist);

    const mat = new THREE.MeshBasicMaterial({
      color: heavy ? 0xffe49c : 0xffc65c,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.tracerGeo, mat);
    mesh.frustumCulled = false;
    this.root.add(mesh);

    this.tracers.push({
      mesh,
      mat,
      start: muzzle.clone(),
      dir,
      totalDist,
      headDist: Math.min(1.4, totalDist * 0.3),
      speed: heavy ? 360 : 290,
      length: heavy ? 4.2 : 2.8,
      age: 0,
      maxAge: 0.16,
    });
    this.positionTracer(this.tracers[this.tracers.length - 1]);
  }

  /** Spawns entry/exit bullet holes and material-appropriate sparks/splinters/shards/dust. */
  spawnImpacts(impacts: ShotImpactWire[]): void {
    for (const im of impacts) {
      _p.set(im.point[0], im.point[1], im.point[2]);
      _n.set(im.normal[0], im.normal[1], im.normal[2]).normalize();
      if (im.material !== MaterialId.Glass) {
        this.placeDecal(_p, _n, im.kind === 'exit');
      }
      const def = MATERIALS[im.material] ?? MATERIALS[MaterialId.Concrete];
      const color = PARTICLE_COLORS[def.impact] ?? PARTICLE_COLORS.chips;
      const count = def.impact === 'sparks' || def.impact === 'shatter' ? 8 : 5;
      const speed = def.impact === 'sparks' ? 5.2 : 3.2;
      this.burst(_p, _n, color, count, speed, def.impact === 'dust' ? 3.5 : 11.0);
    }
  }

  /** Spawns a crisp blood-spark confirmation at an enemy hit point. */
  spawnBloodHit(point: THREE.Vector3): void {
    this.burst(point, _up, PARTICLE_COLORS.blood, 7, 2.8, 9.5);
  }

  update(dt: number): void {
    if (this.muzzleLight.intensity > 0.01) {
      this.muzzleLight.intensity *= Math.exp(-38 * dt);
      if (this.muzzleLight.intensity < 0.05) this.muzzleLight.intensity = 0;
    }

    for (let i = this.tracers.length - 1; i >= 0; i--) {
      const t = this.tracers[i];
      t.age += dt;
      t.headDist += t.speed * dt;
      const tailDist = Math.max(0, t.headDist - t.length);
      if (t.age >= t.maxAge || tailDist >= t.totalDist) {
        this.root.remove(t.mesh);
        t.mat.dispose();
        this.tracers.splice(i, 1);
        continue;
      }
      t.mat.opacity = Math.max(0, 0.95 * (1 - t.age / t.maxAge));
      this.positionTracer(t);
    }

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.age += dt;
      if (p.age >= p.life) {
        this.root.remove(p.mesh);
        this.particles.splice(i, 1);
        continue;
      }
      p.vel.y -= p.gravity * dt;
      p.mesh.position.addScaledVector(p.vel, dt);
      const s = 1 - p.age / p.life;
      p.mesh.scale.setScalar(Math.max(0.05, s));
    }
  }

  private positionTracer(t: ActiveTracer): void {
    const head = Math.min(t.totalDist, t.headDist);
    const tail = Math.max(0, Math.min(t.totalDist, t.headDist - t.length));
    const segLen = Math.max(0.08, head - tail);
    const mid = (head + tail) * 0.5;
    t.mesh.position.copy(t.start).addScaledVector(t.dir, mid);
    t.mesh.scale.set(1, segLen, 1);
    t.mesh.quaternion.setFromUnitVectors(_up, t.dir);
  }

  private placeDecal(point: THREE.Vector3, normal: THREE.Vector3, isExit: boolean): void {
    let mesh: THREE.Mesh;
    if (this.decals.length < this.maxDecals) {
      mesh = new THREE.Mesh(this.decalGeo, isExit ? this.exitDecalMat : this.entryDecalMat);
      this.decals.push(mesh);
      this.root.add(mesh);
    } else {
      mesh = this.decals[this.decalCursor];
      mesh.material = isExit ? this.exitDecalMat : this.entryDecalMat;
    }
    this.decalCursor = (this.decalCursor + 1) % this.maxDecals;
    mesh.visible = true;
    mesh.position.copy(point).addScaledVector(normal, 0.006);
    _q.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
    mesh.quaternion.copy(_q);
    mesh.rotateZ(Math.random() * Math.PI * 2);
    mesh.scale.setScalar(isExit ? 1.3 : 1.0);
  }

  private burst(origin: THREE.Vector3, normal: THREE.Vector3, color: number, count: number, speed: number, gravity: number): void {
    let mat = this.particleMats.get(color);
    if (!mat) {
      mat = new THREE.MeshBasicMaterial({ color });
      this.particleMats.set(color, mat);
    }
    for (let i = 0; i < count; i++) {
      const mesh = new THREE.Mesh(this.particleGeo, mat);
      mesh.position.copy(origin).addScaledVector(normal, 0.02);
      const vel = new THREE.Vector3(
        normal.x + (Math.random() - 0.5) * 1.35,
        normal.y + Math.random() * 0.85,
        normal.z + (Math.random() - 0.5) * 1.35,
      )
        .normalize()
        .multiplyScalar(speed * (0.45 + Math.random() * 0.75));
      this.root.add(mesh);
      this.particles.push({ mesh, vel, gravity, age: 0, life: 0.18 + Math.random() * 0.16 });
    }
  }
}

function bulletHoleTexture(core: string, ring: string): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 3, 32, 32, 28);
  grad.addColorStop(0, core);
  grad.addColorStop(0.38, core);
  grad.addColorStop(0.65, ring);
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
