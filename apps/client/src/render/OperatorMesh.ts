import * as THREE from 'three';
import type { TeamIndex, WeaponId } from '@fragside/shared';
import { buildWeaponModel, type WeaponModelRig } from './WeaponModels';

const MAT_BOOT = new THREE.MeshStandardMaterial({ color: 0x1a1c20, roughness: 0.78, metalness: 0.1 });
const MAT_VISOR = new THREE.MeshStandardMaterial({ color: 0x0e1822, roughness: 0.16, metalness: 0.85 });
const MAT_BALACLAVA = new THREE.MeshStandardMaterial({ color: 0x22252b, roughness: 0.85 });
const MAT_GLOVE = new THREE.MeshStandardMaterial({ color: 0x1b1e23, roughness: 0.7 });

interface FactionPalette {
  uniform: THREE.MeshStandardMaterial;
  vest: THREE.MeshStandardMaterial;
  helmet: THREE.MeshStandardMaterial;
  accent: THREE.MeshStandardMaterial;
}

// High-contrast military faction palettes with subtle self-illumination lift so silhouettes read
// crisply at 35–40 m against concrete, brick, wood, and shadow.
const PALETTES: Record<TeamIndex, FactionPalette> = {
  0: {
    // Team Alpha (CT Slate / Cobalt Tactical)
    uniform: new THREE.MeshStandardMaterial({ color: 0x2c425c, roughness: 0.78, emissive: 0x0a1624, emissiveIntensity: 0.55 }),
    vest: new THREE.MeshStandardMaterial({ color: 0x1f2b38, roughness: 0.65, metalness: 0.15 }),
    helmet: new THREE.MeshStandardMaterial({ color: 0x283a4f, roughness: 0.52, metalness: 0.22 }),
    accent: new THREE.MeshStandardMaterial({ color: 0x4ba3ff, roughness: 0.4, emissive: 0x1b5fa8, emissiveIntensity: 0.75 }),
  },
  1: {
    // Team Bravo (OpFor Coyote Tan / Crimson Tactical — high warm contrast vs grey/blue walls)
    uniform: new THREE.MeshStandardMaterial({ color: 0xa87e51, roughness: 0.76, emissive: 0x2b1a0a, emissiveIntensity: 0.55 }),
    vest: new THREE.MeshStandardMaterial({ color: 0x3b2c22, roughness: 0.66, metalness: 0.14 }),
    helmet: new THREE.MeshStandardMaterial({ color: 0x5c3a28, roughness: 0.52, metalness: 0.2 }),
    accent: new THREE.MeshStandardMaterial({ color: 0xf05438, roughness: 0.4, emissive: 0x8f2210, emissiveIntensity: 0.85 }),
  },
};

/**
 * Full 1.83 m articulated humanoid tactical operator whose proportions match `Hitboxes.ts` 1-to-1:
 * - Feet at y = 0
 * - Stomach/pelvis y = 0.86..1.14
 * - Chest/plate-carrier y = 1.16..1.48
 * - Helmet/head y = 1.54..1.77 (crouches smoothly with `duckAmount`, leans with `pitch`)
 * Holds the active 3D weapon and animates leg stride from horizontal velocity.
 */
export class OperatorMesh {
  readonly root = new THREE.Group();
  private readonly pelvis = new THREE.Group();
  private readonly upperBody = new THREE.Group();
  private readonly headGroup = new THREE.Group();
  private readonly leftLegPivot = new THREE.Group();
  private readonly rightLegPivot = new THREE.Group();
  private readonly leftKneePivot = new THREE.Group();
  private readonly rightKneePivot = new THREE.Group();
  private readonly weaponMount = new THREE.Group();
  private weaponRig: WeaponModelRig | null = null;
  private currentWeapon: WeaponId | null = null;
  private walkPhase = 0;
  private hitFlash = 0;

  constructor(readonly id: number, readonly team: TeamIndex) {
    this.root.name = `operator:${id}`;
    const pal = PALETTES[team];

    // ---- PELVIS / WAIST (origin at standing waist y = 1.02) ----
    this.pelvis.position.set(0, 1.02, 0);
    this.root.add(this.pelvis);

    const belt = new THREE.Mesh(new THREE.BoxGeometry(0.31, 0.15, 0.21), pal.vest);
    belt.position.set(0, -0.06, 0);
    belt.castShadow = true;
    const stomach = new THREE.Mesh(new THREE.CylinderGeometry(0.145, 0.14, 0.22, 12), pal.uniform);
    stomach.position.set(0, 0.04, 0);
    stomach.castShadow = true;
    this.pelvis.add(belt, stomach);

    // ---- UPPER BODY (pivots at waist for view-pitch spine lean, matching Hitboxes.ts SPINE_PITCH_SHARE) ----
    this.upperBody.position.set(0, 0.05, 0);
    this.pelvis.add(this.upperBody);

    // Ribcage / combat shirt + plate carrier vest + mag pouches + high-vis shoulder ID bands
    const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.175, 0.15, 0.36, 12), pal.uniform);
    torso.position.set(0, 0.22, -0.01);
    torso.castShadow = true;
    const vest = new THREE.Mesh(new THREE.BoxGeometry(0.33, 0.31, 0.24), pal.vest);
    vest.position.set(0, 0.22, -0.015);
    vest.castShadow = true;
    // 3 front magazine pouches + faction chest stripe
    for (let i = -1; i <= 1; i++) {
      const pouch = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.11, 0.045), pal.helmet);
      pouch.position.set(i * 0.09, 0.16, -0.145);
      this.upperBody.add(pouch);
    }
    const chestPatch = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.036, 0.25), pal.accent);
    chestPatch.position.set(0, 0.31, -0.015);
    this.upperBody.add(torso, vest, chestPatch);

    // Shoulders + articulated rifle-grip arms
    for (const side of [-1, 1] as const) {
      const shoulder = new THREE.Mesh(new THREE.SphereGeometry(0.075, 10, 8), pal.uniform);
      shoulder.position.set(side * 0.205, 0.35, -0.01);
      shoulder.castShadow = true;
      const band = new THREE.Mesh(new THREE.CylinderGeometry(0.066, 0.064, 0.055, 10), pal.accent);
      band.position.set(side * 0.195, 0.28, -0.05);
      band.rotation.x = 0.45;
      this.upperBody.add(shoulder, band);
    }

    // Right arm (shoulder -> elbow -> pistol grip)
    this.upperBody.add(
      makeLimb([0.20, 0.34, -0.01], [0.16, 0.18, -0.22], 0.054, 0.048, pal.uniform),
      makeLimb([0.16, 0.18, -0.22], [0.05, 0.22, -0.39], 0.046, 0.040, pal.uniform),
    );
    const rHand = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.065, 0.075), MAT_GLOVE);
    rHand.position.set(0.045, 0.22, -0.40);
    // Left arm (shoulder -> elbow -> forend support)
    this.upperBody.add(
      makeLimb([-0.20, 0.34, -0.01], [-0.14, 0.19, -0.24], 0.054, 0.048, pal.uniform),
      makeLimb([-0.14, 0.19, -0.24], [0.03, 0.24, -0.58], 0.046, 0.040, pal.uniform),
    );
    const lHand = new THREE.Mesh(new THREE.BoxGeometry(0.058, 0.055, 0.075), MAT_GLOVE);
    lHand.position.set(0.04, 0.24, -0.59);
    this.upperBody.add(rHand, lHand);

    // Weapon mount right in the operator's hands
    this.weaponMount.position.set(0.045, 0.23, -0.40);
    this.upperBody.add(this.weaponMount);

    // ---- HEAD + MICH-2000 BALLISTIC HELMET + TACTICAL GOGGLES ----
    this.headGroup.position.set(0, 0.42, -0.02);
    this.upperBody.add(this.headGroup);

    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.058, 0.065, 0.10, 10), MAT_BALACLAVA);
    neck.position.set(0, 0.05, 0);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.102, 14, 12), MAT_BALACLAVA);
    head.position.set(0, 0.16, -0.01);
    head.castShadow = true;
    const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.116, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.62), pal.helmet);
    helmet.position.set(0, 0.175, -0.005);
    helmet.rotation.x = -0.12;
    helmet.castShadow = true;
    const helmetRim = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.026, 0.035), pal.accent);
    helmetRim.position.set(0, 0.21, -0.112);
    const goggles = new THREE.Mesh(new THREE.BoxGeometry(0.165, 0.052, 0.06), MAT_VISOR);
    goggles.position.set(0, 0.165, -0.088);
    this.headGroup.add(neck, head, helmet, helmetRim, goggles);

    // ---- ARTICULATED LEGS (thigh + knee pad + shin + combat boot) ----
    this.buildLeg(this.leftLegPivot, this.leftKneePivot, -0.115, pal);
    this.buildLeg(this.rightLegPivot, this.rightKneePivot, 0.115, pal);
    this.pelvis.add(this.leftLegPivot, this.rightLegPivot);

    this.setWeapon('ak47');
  }

  private buildLeg(hipPivot: THREE.Group, kneePivot: THREE.Group, offsetX: number, pal: FactionPalette): void {
    hipPivot.position.set(offsetX, -0.10, 0);
    const thigh = new THREE.Mesh(new THREE.CylinderGeometry(0.082, 0.068, 0.44, 10), pal.uniform);
    thigh.position.set(0, -0.22, 0);
    thigh.castShadow = true;
    hipPivot.add(thigh);

    kneePivot.position.set(0, -0.44, 0);
    hipPivot.add(kneePivot);

    const kneePad = new THREE.Mesh(new THREE.BoxGeometry(0.10, 0.10, 0.05), pal.vest);
    kneePad.position.set(0, 0, -0.055);
    const shin = new THREE.Mesh(new THREE.CylinderGeometry(0.066, 0.054, 0.40, 10), pal.uniform);
    shin.position.set(0, -0.20, 0);
    shin.castShadow = true;
    const boot = new THREE.Mesh(new THREE.BoxGeometry(0.105, 0.10, 0.21), MAT_BOOT);
    boot.position.set(0, -0.43, -0.035);
    boot.castShadow = true;
    kneePivot.add(kneePad, shin, boot);
  }

  setWeapon(weaponId: WeaponId): void {
    if (this.currentWeapon === weaponId) return;
    this.currentWeapon = weaponId;
    if (this.weaponRig) {
      this.weaponMount.remove(this.weaponRig.root);
    }
    this.weaponRig = buildWeaponModel(weaponId);
    this.weaponMount.add(this.weaponRig.root);
  }

  /** World-space muzzle position of this operator's held weapon (for 3rd-person bullet tracers). */
  getWorldMuzzle(out: THREE.Vector3): THREE.Vector3 {
    this.root.updateMatrixWorld(true);
    if (!this.weaponRig) return out.copy(this.root.position).setY(this.root.position.y + 1.42);
    out.copy(this.weaponRig.muzzleLocal);
    return this.weaponRig.root.localToWorld(out);
  }

  triggerHitFlash(): void {
    this.hitFlash = 0.12;
  }

  update(
    dt: number,
    pose: {
      x: number;
      y: number;
      z: number;
      vx: number;
      vz: number;
      yaw: number;
      pitch: number;
      duckAmount: number;
      alive: boolean;
      weaponId: WeaponId;
    },
  ): void {
    this.root.visible = pose.alive;
    if (!pose.alive) return;

    this.setWeapon(pose.weaponId);
    this.root.position.set(pose.x, pose.y, pose.z);
    this.root.rotation.y = pose.yaw;

    // Crouch bend: lowers pelvis from 1.02 m -> 0.65 m while bending hips & knees so boots stay on y = 0!
    const d = Math.max(0, Math.min(1, pose.duckAmount));
    this.pelvis.position.y = 1.02 - d * 0.37;
    this.pelvis.position.z = d * 0.05;

    // Upper-body pitch aim lean (matches Hitboxes.ts SPINE_PITCH_SHARE = 0.45)
    this.upperBody.rotation.x = pose.pitch * 0.45 - d * 0.18;
    this.headGroup.rotation.x = pose.pitch * 0.35 + d * 0.18;

    // Procedural leg walk/run stride
    const hSpeed = Math.hypot(pose.vx, pose.vz);
    const moveFactor = Math.min(1, hSpeed / 5.2);
    this.walkPhase += dt * (3.0 + hSpeed * 1.85) * (moveFactor > 0.05 ? 1 : 0);
    const swing = Math.sin(this.walkPhase) * 0.55 * moveFactor * (1 - d * 0.45);
    const crouchHip = 0.92 * d;
    const crouchKnee = -1.62 * d;

    this.leftLegPivot.rotation.x = crouchHip + swing;
    this.rightLegPivot.rotation.x = crouchHip - swing;
    this.leftKneePivot.rotation.x = crouchKnee - Math.max(0, -swing) * 0.7;
    this.rightKneePivot.rotation.x = crouchKnee - Math.max(0, swing) * 0.7;

    if (this.hitFlash > 0) {
      this.hitFlash = Math.max(0, this.hitFlash - dt);
    }
  }
}

function makeLimb(
  a: [number, number, number],
  b: [number, number, number],
  rA: number,
  rB: number,
  mat: THREE.Material,
): THREE.Mesh {
  const va = new THREE.Vector3(...a);
  const vb = new THREE.Vector3(...b);
  const dir = new THREE.Vector3().subVectors(vb, va);
  const len = dir.length();
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(rB, rA, len, 10), mat);
  mesh.position.copy(va).addScaledVector(dir, 0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
  mesh.castShadow = true;
  return mesh;
}
