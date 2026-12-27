import * as THREE from 'three';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import type { TeamIndex, WeaponId } from '@fragside/shared';
import { ASSETS } from './AssetRegistry';
import { buildWeaponModel, type WeaponModelRig } from './WeaponModels';

const X_AXIS = new THREE.Vector3(1, 0, 0);
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);
const _qDelta = new THREE.Quaternion();
const _qDelta2 = new THREE.Quaternion();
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
 * Drives Mixamo spine/head aim pitch, shouldered forward two-handed weapon tracking, crouch
 * knee-bend + pelvis drop, and directional run + lateral counter-strafe locomotion.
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
  private rightTriggerBone: THREE.Object3D | null = null;

  private weaponRig: WeaponModelRig | null = null;
  private currentWeapon: WeaponId | null = null;
  private walkPhase = 0;
  private smoothMove = 0;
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

    // Grounded contact shadow disc at y = 0.012 m (avoids 14-submesh CPU/GPU skinned shadow-map cost)
    const shadowDisc = new THREE.Mesh(
      new THREE.CircleGeometry(0.36, 18),
      new THREE.MeshBasicMaterial({ color: 0x05070a, transparent: true, opacity: 0.38, depthWrite: false }),
    );
    shadowDisc.rotation.x = -Math.PI * 0.5;
    shadowDisc.position.y = 0.012;
    this.root.add(shadowDisc);

    // Shouldered forward weapon mount (dynamically locked to `rightTriggerBone` each frame)
    this.weaponMount.position.set(0.132, 1.375, -0.21);
    this.weaponMount.rotation.y = 0.10;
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

    // Pose upper arms & forearms into a true shouldered forward two-handed rifle aim:
    // - Right hand seated at shoulder/cheek pistol-grip [0.134, 1.375, -0.209]
    // - Left support hand extended straight ahead along the forend [0.095, 1.388, -0.425]
    const rArm = findBone(cloned, 'mixamorig:RightArm_09');
    if (rArm) {
      rArm.rotateX(-0.20);
      rArm.rotateY(-0.20);
    }
    const rForeArm = findBone(cloned, 'mixamorig:RightForeArm_010');
    if (rForeArm) {
      rForeArm.rotateZ(0.20);
    }
    const lArm = findBone(cloned, 'mixamorig:LeftArm_033');
    if (lArm) {
      lArm.rotateY(0.18);
      lArm.rotateZ(0.58);
    }
    const lForeArm = findBone(cloned, 'mixamorig:LeftForeArm_034');
    if (lForeArm) {
      lForeArm.rotateZ(-1.18);
    }

    this.hipsBone = captureBone(cloned, 'mixamorig:Hips_01');
    this.spineBone = captureBone(cloned, 'mixamorig:Spine1_03') ?? captureBone(cloned, 'mixamorig:Spine_02');
    this.headBone = captureBone(cloned, 'mixamorig:Head_06');
    this.leftUpLeg = captureBone(cloned, 'mixamorig:LeftUpLeg_063');
    this.rightUpLeg = captureBone(cloned, 'mixamorig:RightUpLeg_057');
    this.leftLeg = captureBone(cloned, 'mixamorig:LeftLeg_064');
    this.rightLeg = captureBone(cloned, 'mixamorig:RightLeg_058');
    this.rightTriggerBone =
      findBone(cloned, 'mixamorig:RightHandIndex1_027') ?? findBone(cloned, 'mixamorig:RightHand_011') ?? null;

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
    const targetMove = hSpeed > 0.12 ? Math.min(1, hSpeed / 5.0) : 0;
    this.smoothMove += (targetMove - this.smoothMove) * (1 - Math.exp(-16 * Math.min(dt, 0.1)));
    const moveFactor = this.smoothMove;

    // Decompose horizontal velocity into operator-local forward (-Z) and right (+X) components
    const fwdX = -Math.sin(pose.yaw);
    const fwdZ = -Math.cos(pose.yaw);
    const rightX = Math.cos(pose.yaw);
    const rightZ = -Math.sin(pose.yaw);
    const fwdSpeed = pose.vx * fwdX + pose.vz * fwdZ;
    const latSpeed = pose.vx * rightX + pose.vz * rightZ;
    const dirSign = fwdSpeed < -0.35 ? -1 : 1;

    if (targetMove > 0.02) {
      this.walkPhase += dt * (5.2 + hSpeed * 2.2) * dirSign;
    }

    const sSin = Math.sin(this.walkPhase);
    const sCos = Math.cos(this.walkPhase);
    const strideAmp = 0.80 * moveFactor * (1 - d * 0.38);
    const strafeFrac = Math.max(-1, Math.min(1, latSpeed / 5.2)) * moveFactor;
    const strafeStep = sSin * 0.30 * strafeFrac;

    // Double-frequency vertical run bounce + smooth crouch pelvis drop
    const runBounce = Math.abs(sCos) * 0.046 * moveFactor * (1 - d * 0.45);
    this.bodyWrap.position.y = -d * 0.38 + runBounce;

    // Subtle hip counter-twist while sprinting
    if (this.hipsBone) {
      _qDelta.setFromAxisAngle(Y_AXIS, sSin * 0.09 * moveFactor);
      this.hipsBone.bone.quaternion.copy(this.hipsBone.restQuat).multiply(_qDelta);
    }

    // Spine carries both arms + shoulders, pitching the entire upper-body aim triangle toward `pose.pitch`
    if (this.spineBone) {
      _qDelta.setFromAxisAngle(X_AXIS, -pose.pitch * 0.68 + d * 0.24 + moveFactor * 0.06);
      this.spineBone.bone.quaternion.copy(this.spineBone.restQuat).multiply(_qDelta);
    }
    if (this.headBone) {
      _qDelta.setFromAxisAngle(X_AXIS, -pose.pitch * 0.32 - d * 0.18 - moveFactor * 0.04);
      this.headBone.bone.quaternion.copy(this.headBone.restQuat).multiply(_qDelta);
    }

    // Verified Mixamo leg axes: +X swings thigh FORWARD (-Z), -X bends knee BACKWARD (+Z), Z abducts laterally
    const crouchHip = 0.82 * d;
    const crouchKnee = -1.44 * d;
    const leftThigh = crouchHip + sSin * strideAmp;
    const rightThigh = crouchHip - sSin * strideAmp;
    // Trailing/lifting leg bends its knee sharply backward (-X) to clear the ground cleanly
    const leftKneeLift = Math.max(0, -sCos * dirSign) * 0.98 * moveFactor * (1 - d * 0.35);
    const rightKneeLift = Math.max(0, sCos * dirSign) * 0.98 * moveFactor * (1 - d * 0.35);

    if (this.leftUpLeg) {
      _qDelta.setFromAxisAngle(X_AXIS, leftThigh);
      _qDelta2.setFromAxisAngle(Z_AXIS, Math.max(-0.12, strafeStep));
      this.leftUpLeg.bone.quaternion.copy(this.leftUpLeg.restQuat).multiply(_qDelta).multiply(_qDelta2);
    }
    if (this.rightUpLeg) {
      _qDelta.setFromAxisAngle(X_AXIS, rightThigh);
      _qDelta2.setFromAxisAngle(Z_AXIS, Math.min(0.12, strafeStep));
      this.rightUpLeg.bone.quaternion.copy(this.rightUpLeg.restQuat).multiply(_qDelta).multiply(_qDelta2);
    }
    if (this.leftLeg) {
      _qDelta.setFromAxisAngle(X_AXIS, crouchKnee - leftKneeLift);
      this.leftLeg.bone.quaternion.copy(this.leftLeg.restQuat).multiply(_qDelta);
    }
    if (this.rightLeg) {
      _qDelta.setFromAxisAngle(X_AXIS, crouchKnee - rightKneeLift);
      this.rightLeg.bone.quaternion.copy(this.rightLeg.restQuat).multiply(_qDelta);
    }

    // Lock weapon pistol-grip directly to the posed right trigger finger bone and aim forward along `pose.pitch`!
    const aimConvergenceYaw =
      pose.weaponId === 'knife' || pose.weaponId === 'usp' || pose.weaponId === 'glock' || pose.weaponId === 'deagle'
        ? 0.04
        : 0.11;
    if (this.rightTriggerBone) {
      this.root.updateMatrixWorld(true);
      this.rightTriggerBone.getWorldPosition(_vTmp);
      this.root.worldToLocal(_vTmp);
      this.weaponMount.position.set(_vTmp.x, _vTmp.y - 0.022, _vTmp.z - 0.012);
    } else {
      this.weaponMount.position.set(0.132, 1.36 - d * 0.38 + runBounce, -0.21);
    }
    this.weaponMount.rotation.set(pose.pitch * 0.92, aimConvergenceYaw, 0, 'YXZ');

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
