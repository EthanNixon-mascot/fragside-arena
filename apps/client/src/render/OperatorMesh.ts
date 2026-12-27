import * as THREE from 'three';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import type { TeamIndex, WeaponId } from '@fragside/shared';
import { ASSETS } from './AssetRegistry';
import { buildWeaponModel, type WeaponModelRig } from './WeaponModels';

const X_AXIS = new THREE.Vector3(1, 0, 0);
const _qDelta = new THREE.Quaternion();
const _vTmp = new THREE.Vector3();

// Cached normalized skinned bounds of `ASSETS.operator.scene` so we only sample vertices once
let cachedOpMetrics: { scale: number; offsetX: number; offsetY: number; offsetZ: number } | null = null;

function getOperatorMetrics(template: THREE.Object3D): {
  scale: number;
  offsetX: number;
  offsetY: number;
  offsetZ: number;
} {
  if (cachedOpMetrics) return cachedOpMetrics;
  template.updateMatrixWorld(true);
  const box = new THREE.Box3();
  template.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const pos = mesh.geometry?.attributes?.position;
    if (!pos) return;
    const sk = o as THREE.SkinnedMesh;
    if (sk.isSkinnedMesh && sk.skeleton) {
      sk.skeleton.update();
      const stride = Math.max(1, Math.floor(pos.count / 1200));
      for (let i = 0; i < pos.count; i += stride) {
        sk.getVertexPosition(i, _vTmp);
        _vTmp.applyMatrix4(sk.matrixWorld);
        if (Number.isFinite(_vTmp.y)) box.expandByPoint(_vTmp);
      }
    } else {
      mesh.geometry.computeBoundingBox();
      if (mesh.geometry.boundingBox) {
        box.union(mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld));
      }
    }
  });
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const height = Math.max(0.1, size.y);
  const scale = 1.83 / height;
  cachedOpMetrics = {
    scale,
    offsetX: center.x * scale,
    offsetY: -box.min.y * scale,
    offsetZ: center.z * scale,
  };
  return cachedOpMetrics;
}

interface BoneHandle {
  bone: THREE.Object3D;
  restQuat: THREE.Quaternion;
  restPos: THREE.Vector3;
}

/**
 * Full 1.83 m realistic tactical humanoid operator (`DanlyVostok` CC BY 4.0 glTF rig, with
 * headless procedural fallback) matched 1-to-1 to `Hitboxes.ts`:
 * - Team 0 (Task Force): Urban Slate-Navy BDU + Coyote Tan plate carrier
 * - Team 1 (OPFOR Militia): Woodland Olive/Khaki BDU + Tan undershirt + warm tactical contrast
 * Drives Mixamo spine/head aim pitch, crouch knee-bend + pelvis drop, and leg stride locomotion,
 * with subtle distance-readability rim lift and bullet hit-flash feedback.
 */
export class OperatorMesh {
  readonly root = new THREE.Group();
  private readonly bodyWrap = new THREE.Group();
  private readonly weaponMount = new THREE.Group();
  private readonly hitMaterials: THREE.MeshStandardMaterial[] = [];
  private readonly baseEmissives: THREE.Color[] = [];

  private hipsBone: BoneHandle | null = null;
  private spineBone: BoneHandle | null = null;
  private headBone: BoneHandle | null = null;
  private leftUpLeg: BoneHandle | null = null;
  private rightUpLeg: BoneHandle | null = null;
  private leftLeg: BoneHandle | null = null;
  private rightLeg: BoneHandle | null = null;

  private weaponRig: WeaponModelRig | null = null;
  private currentWeapon: WeaponId | null = null;
  private walkPhase = 0;
  private hitFlash = 0;
  private wasFlashing = false;

  constructor(readonly id: number, readonly team: TeamIndex) {
    this.root.name = `operator:${id}`;
    this.root.add(this.bodyWrap);

    if (ASSETS.operator) {
      this.buildGltfOperator(ASSETS.operator.scene, team);
    } else {
      this.buildFallbackOperator(team);
    }

    // Grounded contact shadow disc at y = 0.01 m (avoids 14-submesh CPU/GPU skinned shadow-map cost!)
    const shadowDisc = new THREE.Mesh(
      new THREE.CircleGeometry(0.36, 18),
      new THREE.MeshBasicMaterial({ color: 0x05070a, transparent: true, opacity: 0.38, depthWrite: false }),
    );
    shadowDisc.rotation.x = -Math.PI * 0.5;
    shadowDisc.position.y = 0.012;
    this.root.add(shadowDisc);

    // Chest/hands weapon mount seated directly inside the operator's posed right trigger hand & left forend hand
    this.weaponMount.position.set(0.092, 1.245, -0.255);
    this.weaponMount.rotation.y = 0.96;
    this.root.add(this.weaponMount);
    this.setWeapon('ak47');
  }

  private buildGltfOperator(template: THREE.Group, team: TeamIndex): void {
    const metrics = getOperatorMetrics(template);
    const cloned = SkeletonUtils.clone(template);

    // `soldier_tac.glb` faces +Z natively; rotate Math.PI around Y so yaw = 0 faces -Z
    cloned.scale.setScalar(metrics.scale);
    cloned.rotation.y = Math.PI;
    // After 180° Y rotation, +X and +Z invert, so center offset adds (+offsetX, +offsetY, +offsetZ)
    cloned.position.set(metrics.offsetX, metrics.offsetY, metrics.offsetZ);

    cloned.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh && mesh.material) {
        mesh.castShadow = false;
        mesh.receiveShadow = false;
        mesh.frustumCulled = false;

        const srcMat = mesh.material as THREE.MeshStandardMaterial;
        const m = srcMat.clone();
        const nm = m.name || '';

        if (team === 0) {
          // Faction 0 (Task Force): Urban Slate-Navy BDU + Coyote Plate Carrier + subtle cool readability lift
          if (nm === 'Mil_Suit_R5' || nm === 'GreenCap') {
            m.color.setHex(0x6e8cb4);
            m.emissive.setHex(0x0c1929);
            m.emissiveIntensity = 0.65;
          } else if (nm === 'Mil_Suit_R5__Plate' || nm === 'Mil_Suit_R5_Puches') {
            m.color.setHex(0xd2bf9d);
            m.emissive.setHex(0x16120b);
            m.emissiveIntensity = 0.45;
          } else {
            m.emissive.setHex(0x09111c);
            m.emissiveIntensity = 0.4;
          }
        } else {
          // Faction 1 (OPFOR Militia): Warm Woodland/Khaki BDU + Dark Rig + warm silhouette contrast at 40 m
          if (nm === 'Mil_Suit_R5' || nm === 'GreenCap') {
            m.color.setHex(0xc8ba96);
            m.emissive.setHex(0x23180b);
            m.emissiveIntensity = 0.65;
          } else if (nm === 'Mil_Suit_R5__Plate' || nm === 'Mil_Suit_R5_Puches') {
            m.color.setHex(0x8a6f5a);
            m.emissive.setHex(0x241109);
            m.emissiveIntensity = 0.5;
          } else {
            m.emissive.setHex(0x1c1108);
            m.emissiveIntensity = 0.45;
          }
        }

        mesh.material = m;
        this.hitMaterials.push(m);
        this.baseEmissives.push(m.emissive.clone());
      }
    });

    // Lower the operator's tactical vest-grip hands into a natural two-handed rifle cradle
    const rForeArm = findBone(cloned, 'mixamorig:RightForeArm_010');
    if (rForeArm) {
      rForeArm.rotateZ(0.62);
      rForeArm.rotateX(0.30);
    }
    const lArm = findBone(cloned, 'mixamorig:LeftArm_033');
    if (lArm) {
      lArm.rotateX(-0.22);
    }
    const lForeArm = findBone(cloned, 'mixamorig:LeftForeArm_034');
    if (lForeArm) {
      lForeArm.rotateZ(-0.72);
      lForeArm.rotateX(0.24);
    }

    this.hipsBone = captureBone(cloned, 'mixamorig:Hips_01');
    this.spineBone = captureBone(cloned, 'mixamorig:Spine1_03') ?? captureBone(cloned, 'mixamorig:Spine_02');
    this.headBone = captureBone(cloned, 'mixamorig:Head_06');
    this.leftUpLeg = captureBone(cloned, 'mixamorig:LeftUpLeg_063');
    this.rightUpLeg = captureBone(cloned, 'mixamorig:RightUpLeg_057');
    this.leftLeg = captureBone(cloned, 'mixamorig:LeftLeg_064');
    this.rightLeg = captureBone(cloned, 'mixamorig:RightLeg_058');

    this.bodyWrap.add(cloned);
  }

  private buildFallbackOperator(team: TeamIndex): void {
    const mat = new THREE.MeshStandardMaterial({
      color: team === 0 ? 0x2c425c : 0xa87e51,
      roughness: 0.76,
      emissive: team === 0 ? 0x0a1624 : 0x2b1a0a,
    });
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.18, 1.15, 6, 12), mat);
    body.position.y = 0.88;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.11, 12, 10), mat);
    head.position.y = 1.66;
    this.bodyWrap.add(body, head);
    this.hitMaterials.push(mat);
    this.baseEmissives.push(mat.emissive.clone());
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
    this.hitFlash = 0.11;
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

    const d = Math.max(0, Math.min(1, pose.duckAmount));
    const hSpeed = Math.hypot(pose.vx, pose.vz);
    const moveFactor = Math.min(1, hSpeed / 5.2);
    this.walkPhase += dt * (3.2 + hSpeed * 1.9) * (moveFactor > 0.05 ? 1 : 0);
    const swing = Math.sin(this.walkPhase) * 0.52 * moveFactor * (1 - d * 0.42);

    // Lower operator torso smoothly on crouch while bending thigh & knee bones
    this.bodyWrap.position.y = -d * 0.36;

    // Spine & head pitch aim lean (note model is rotated 180° around Y, so -pitch leans forward)
    if (this.spineBone) {
      _qDelta.setFromAxisAngle(X_AXIS, -pose.pitch * 0.42 + d * 0.22);
      this.spineBone.bone.quaternion.copy(this.spineBone.restQuat).multiply(_qDelta);
    }
    if (this.headBone) {
      _qDelta.setFromAxisAngle(X_AXIS, -pose.pitch * 0.32 - d * 0.16);
      this.headBone.bone.quaternion.copy(this.headBone.restQuat).multiply(_qDelta);
    }

    const crouchHip = -0.85 * d;
    const crouchKnee = 1.48 * d;
    if (this.leftUpLeg) {
      _qDelta.setFromAxisAngle(X_AXIS, crouchHip - swing);
      this.leftUpLeg.bone.quaternion.copy(this.leftUpLeg.restQuat).multiply(_qDelta);
    }
    if (this.rightUpLeg) {
      _qDelta.setFromAxisAngle(X_AXIS, crouchHip + swing);
      this.rightUpLeg.bone.quaternion.copy(this.rightUpLeg.restQuat).multiply(_qDelta);
    }
    if (this.leftLeg) {
      _qDelta.setFromAxisAngle(X_AXIS, crouchKnee + Math.max(0, -swing) * 0.72);
      this.leftLeg.bone.quaternion.copy(this.leftLeg.restQuat).multiply(_qDelta);
    }
    if (this.rightLeg) {
      _qDelta.setFromAxisAngle(X_AXIS, crouchKnee + Math.max(0, swing) * 0.72);
      this.rightLeg.bone.quaternion.copy(this.rightLeg.restQuat).multiply(_qDelta);
    }

    // Held weapon follows crouch eye drop, posed hands, and aim pitch
    this.weaponMount.position.set(0.092, 1.245 - d * 0.36, -0.255);
    this.weaponMount.rotation.set(pose.pitch * 0.75, 0.96, 0, 'YXZ');

    // Hit confirmation flash
    if (this.hitFlash > 0) {
      this.hitFlash = Math.max(0, this.hitFlash - dt);
      this.wasFlashing = true;
      for (const m of this.hitMaterials) {
        m.emissive.setHex(0xffb469);
      }
    } else if (this.wasFlashing) {
      this.wasFlashing = false;
      for (let i = 0; i < this.hitMaterials.length; i++) {
        this.hitMaterials[i].emissive.copy(this.baseEmissives[i]);
      }
    }
  }
}

function findBone(root: THREE.Object3D, name: string): THREE.Object3D | undefined {
  return root.getObjectByName(name) ?? root.getObjectByName(name.replace(/:/g, ''));
}

function captureBone(root: THREE.Object3D, name: string): BoneHandle | null {
  const b = findBone(root, name);
  if (!b) return null;
  return {
    bone: b,
    restQuat: b.quaternion.clone(),
    restPos: b.position.clone(),
  };
}
