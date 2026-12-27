import * as THREE from 'three';
import { WEAPONS, type WeaponId } from '@fragside/shared';
import { ASSETS } from './AssetRegistry';
import { buildWeaponModel, type WeaponModelRig } from './WeaponModels';

const MAT_SLEEVE = new THREE.MeshStandardMaterial({ color: 0x24303d, roughness: 0.85, metalness: 0.05 });
const MAT_CUFF = new THREE.MeshStandardMaterial({ color: 0x181e26, roughness: 0.78, metalness: 0.1 });
const MAT_GLOVE = new THREE.MeshStandardMaterial({ color: 0x1e2126, roughness: 0.68, metalness: 0.12 });
const MAT_GLOVE_PAD = new THREE.MeshStandardMaterial({ color: 0x2e333b, roughness: 0.55, metalness: 0.18 });
const MAT_FLASH = new THREE.MeshBasicMaterial({
  color: 0xffcf6e,
  transparent: true,
  opacity: 0.92,
  blending: THREE.AdditiveBlending,
  depthWrite: false,
});

interface BuiltViewmodel {
  rig: WeaponModelRig;
  leftHandGroup: THREE.Group;
  leftHandRest: THREE.Vector3;
  magRest: THREE.Vector3;
  hipPos: THREE.Vector3;
}

const HIP_POS: Record<WeaponId, [number, number, number]> = {
  m4a1: [0.165, -0.155, -0.23],
  ak47: [0.165, -0.155, -0.23],
  awm: [0.168, -0.162, -0.21],
  mp5sd: [0.162, -0.152, -0.24],
  deagle: [0.138, -0.148, -0.31],
  usp: [0.138, -0.145, -0.30],
  glock: [0.138, -0.148, -0.30],
  knife: [0.165, -0.155, -0.29],
};

const WEAPON_MASS: Record<WeaponId, number> = {
  awm: 1.85,
  ak47: 1.42,
  deagle: 1.34,
  m4a1: 1.22,
  mp5sd: 0.95,
  usp: 0.80,
  glock: 0.78,
  knife: 0.52,
};

/**
 * Dedicated first-person weapon & gloved-hands viewmodel renderer.
 * Renders in a separate depth-cleared pass at a fixed 68° vertical FOV so weapons never clip into
 * walls and maintain crisp CS/Valorant framing regardless of the player's world FOV setting.
 */
export class ViewmodelRig {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(68, innerWidth / innerHeight, 0.02, 4.0);
  private readonly holder = new THREE.Group();
  private readonly models = new Map<WeaponId, BuiltViewmodel>();
  private currentId: WeaponId = 'ak47';
  private readonly flashMesh: THREE.Group;
  private flashTimer = 0;

  // 2nd-order mass-spring-damper recoil & weapon rotational inertia
  private recoilBack = 0;
  private recoilBackVel = 0;
  private recoilUp = 0;
  private recoilUpVel = 0;
  private recoilPitch = 0;
  private recoilPitchVel = 0;
  private recoilRoll = 0;
  private recoilRollVel = 0;
  private swayX = 0;
  private swayXVel = 0;
  private swayY = 0;
  private swayYVel = 0;
  private slideKick = 0;
  private slashAnim = 0;
  private bobPhase = 0;
  private bobAmp = 0;
  private landOffset = 0;
  private inspectTimer = 0;

  // Spinning ejected brass shell casings in viewmodel space
  private readonly brassGeo = new THREE.CylinderGeometry(0.0038, 0.0038, 0.022, 8);
  private readonly brassMat = new THREE.MeshStandardMaterial({ color: 0xd9a84e, metalness: 0.92, roughness: 0.22 });
  private readonly shells: {
    mesh: THREE.Mesh;
    vel: THREE.Vector3;
    rotVel: THREE.Vector3;
    age: number;
  }[] = [];

  constructor() {
    this.scene.add(new THREE.HemisphereLight(0xe4eeff, 0x484239, 1.45));
    const key = new THREE.DirectionalLight(0xfff3df, 2.3);
    key.position.set(1.2, 2.2, 1.4);
    const rim = new THREE.DirectionalLight(0x9dc4ff, 0.9);
    rim.position.set(-1.5, 0.8, -1.0);
    this.scene.add(key, rim);

    this.scene.add(this.camera);
    this.camera.add(this.holder);

    this.flashMesh = buildMuzzleFlash();
    this.flashMesh.visible = false;

    this.ensureModel(this.currentId);
    this.attachFlashTo(this.currentId);
  }

  private ensureModel(id: WeaponId): BuiltViewmodel {
    let existing = this.models.get(id);
    if (existing) return existing;
    const rig = buildWeaponModel(id);
    const leftHandGroup = attachGlovedHands(rig);
    const [hx, hy, hz] = HIP_POS[id];
    rig.root.visible = id === this.currentId;
    this.holder.add(rig.root);
    existing = {
      rig,
      leftHandGroup,
      leftHandRest: leftHandGroup.position.clone(),
      magRest: rig.magNode ? rig.magNode.position.clone() : new THREE.Vector3(),
      hipPos: new THREE.Vector3(hx, hy, hz),
    };
    this.models.set(id, existing);
    return existing;
  }

  resize(w: number, h: number): void {
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  setWeapon(id: WeaponId): void {
    if (id === this.currentId && this.models.has(id)) return;
    const prev = this.models.get(this.currentId);
    if (prev) prev.rig.root.visible = false;
    this.currentId = id;
    const next = this.ensureModel(id);
    next.rig.root.visible = true;
    this.attachFlashTo(id);
    this.inspectTimer = 0;
    this.recoilBack = this.recoilBackVel = 0;
    this.recoilUp = this.recoilUpVel = 0;
    this.recoilPitch = this.recoilPitchVel = 0;
    this.recoilRoll = this.recoilRollVel = 0;
    this.swayX = this.swayXVel = 0;
    this.swayY = this.swayYVel = 0;
  }

  /** Triggers heavy mass-spring recoil slam, bolt/slide kick, brass ejection, and muzzle flash. */
  onFire(weaponId: WeaponId): void {
    if (weaponId !== this.currentId) this.setWeapon(weaponId);
    if (weaponId === 'knife') {
      this.slashAnim = 1.0;
      return;
    }
    const heavy =
      weaponId === 'awm' ? 2.1 : weaponId === 'deagle' ? 1.6 : weaponId === 'ak47' ? 1.22 : weaponId === 'm4a1' ? 1.05 : 0.85;

    // Authoritative straight-back shoulder punch (~4.5-6.8 cm) with controlled ~5-7° muzzle rise (no wild flip)
    this.recoilBack = Math.min(0.068, this.recoilBack + 0.017 * heavy);
    this.recoilBackVel = Math.min(1.35, this.recoilBackVel + 0.58 * heavy);
    this.recoilUp = Math.min(0.020, this.recoilUp + 0.0038 * heavy);
    this.recoilUpVel = Math.min(0.50, this.recoilUpVel + 0.18 * heavy);
    this.recoilPitch = Math.min(0.125, this.recoilPitch + 0.025 * heavy);
    this.recoilPitchVel = Math.min(2.25, this.recoilPitchVel + 1.02 * heavy);
    const twistDir = Math.random() < 0.74 ? 1 : -0.65;
    this.recoilRollVel += twistDir * (0.58 + Math.random() * 0.32) * heavy;

    this.slideKick = 1.25;
    this.inspectTimer = 0;
    this.spawnBrassShell(weaponId);

    const suppressed = weaponId === 'mp5sd' || weaponId === 'usp';
    this.flashMesh.scale.setScalar(suppressed ? 0.45 : weaponId === 'awm' ? 1.55 : weaponId === 'deagle' ? 1.32 : 1.15);
    this.flashMesh.rotation.z = Math.random() * Math.PI * 2;
    this.flashMesh.visible = true;
    this.flashTimer = suppressed ? 0.026 : 0.046;
  }

  private spawnBrassShell(weaponId: WeaponId): void {
    const vm = this.models.get(weaponId);
    if (!vm) return;
    this.camera.updateMatrixWorld(true);
    const start = vm.rig.ejectLocal.clone();
    vm.rig.root.localToWorld(start); // in camera space since camera is at origin

    const mesh = new THREE.Mesh(this.brassGeo, this.brassMat);
    const scale = weaponId === 'awm' ? 1.35 : weaponId === 'ak47' || weaponId === 'deagle' ? 1.1 : 0.85;
    mesh.scale.setScalar(scale);
    mesh.position.copy(start);
    mesh.rotation.set(Math.random() * 3, Math.random() * 3, Math.random() * 3);
    this.camera.add(mesh);

    this.shells.push({
      mesh,
      vel: new THREE.Vector3(0.95 + Math.random() * 0.48, 0.82 + Math.random() * 0.36, 0.25 + Math.random() * 0.3),
      rotVel: new THREE.Vector3(20 + Math.random() * 16, 14 + Math.random() * 14, -24 - Math.random() * 14),
      age: 0,
    });
  }

  onInspect(): void {
    if (this.inspectTimer <= 0) this.inspectTimer = 2.2;
  }

  onMouseLook(dx: number, dy: number): void {
    const mass = WEAPON_MASS[this.currentId];
    this.swayXVel = Math.max(-0.55, Math.min(0.55, this.swayXVel - dx * 0.0016 * mass));
    this.swayYVel = Math.max(-0.48, Math.min(0.48, this.swayYVel + dy * 0.0015 * mass));
  }

  /** World-space position of the active first-person muzzle (for local bullet tracers). */
  getWorldMuzzle(worldCamera: THREE.PerspectiveCamera, out: THREE.Vector3): THREE.Vector3 {
    const vm = this.models.get(this.currentId);
    if (!vm) return out.copy(worldCamera.position);
    this.camera.updateMatrixWorld(true);
    out.copy(vm.rig.muzzleLocal);
    vm.rig.root.localToWorld(out);
    out.applyQuaternion(worldCamera.quaternion).add(worldCamera.position);
    return out;
  }

  update(
    dt: number,
    opts: {
      speedUnits: number;
      grounded: boolean;
      landDip: number;
      drawFrac: number;
      reloadFrac: number | null;
      scoped: boolean;
      alive: boolean;
    },
  ): void {
    const vm = this.models.get(this.currentId);
    if (!vm) return;

    this.holder.visible = opts.alive && !opts.scoped;

    // Integrate 2nd-order shoulder recoil + weapon mass-inertia springs (sub-stepped at <= 1/240 s)
    const mass = WEAPON_MASS[this.currentId];
    const recoilStiffScale = 1 / Math.sqrt(mass);
    const swayStiff = 230 / mass;
    const swayDamp = 24 / Math.sqrt(mass);

    const sdt = Math.min(dt, 0.1);
    const springSteps = Math.max(1, Math.ceil(sdt * 240));
    const sh = sdt / springSteps;
    for (let i = 0; i < springSteps; i++) {
      this.recoilBackVel += (-430 * recoilStiffScale * this.recoilBack - 33 * this.recoilBackVel) * sh;
      this.recoilBack = Math.max(-0.008, Math.min(0.068, this.recoilBack + this.recoilBackVel * sh));

      this.recoilUpVel += (-380 * recoilStiffScale * this.recoilUp - 30 * this.recoilUpVel) * sh;
      this.recoilUp = Math.max(-0.005, Math.min(0.020, this.recoilUp + this.recoilUpVel * sh));

      this.recoilPitchVel += (-360 * recoilStiffScale * this.recoilPitch - 29 * this.recoilPitchVel) * sh;
      this.recoilPitch = Math.max(-0.02, Math.min(0.125, this.recoilPitch + this.recoilPitchVel * sh));

      this.recoilRollVel += (-370 * recoilStiffScale * this.recoilRoll - 29 * this.recoilRollVel) * sh;
      this.recoilRoll = Math.max(-0.085, Math.min(0.085, this.recoilRoll + this.recoilRollVel * sh));

      this.swayXVel += (-swayStiff * this.swayX - swayDamp * this.swayXVel) * sh;
      this.swayX = Math.max(-0.028, Math.min(0.028, this.swayX + this.swayXVel * sh));

      this.swayYVel += (-swayStiff * this.swayY - swayDamp * this.swayYVel) * sh;
      this.swayY = Math.max(-0.024, Math.min(0.024, this.swayY + this.swayYVel * sh));
    }

    this.slideKick *= Math.exp(-34 * sdt);
    this.slashAnim = Math.max(0, this.slashAnim - sdt * 3.8);
    this.landOffset += (opts.landDip * (0.42 + 0.16 * mass) - this.landOffset) * (1 - Math.exp(-20 * sdt));

    // Update ejected spinning brass shells
    for (let i = this.shells.length - 1; i >= 0; i--) {
      const sh = this.shells[i];
      sh.age += sdt;
      if (sh.age > 0.45) {
        this.camera.remove(sh.mesh);
        this.shells.splice(i, 1);
        continue;
      }
      sh.vel.y -= 5.8 * sdt;
      sh.mesh.position.addScaledVector(sh.vel, sdt);
      sh.mesh.rotation.x += sh.rotVel.x * sdt;
      sh.mesh.rotation.y += sh.rotVel.y * sdt;
      sh.mesh.rotation.z += sh.rotVel.z * sdt;
    }

    if (this.flashTimer > 0) {
      this.flashTimer -= sdt;
      if (this.flashTimer <= 0) this.flashMesh.visible = false;
    }

    if (this.inspectTimer > 0) {
      this.inspectTimer = Math.max(0, this.inspectTimer - sdt);
    }

    // Stride bob
    const moveFrac = opts.grounded ? Math.min(1, opts.speedUnits / 225) : 0;
    this.bobAmp += (moveFrac - this.bobAmp) * (1 - Math.exp(-10 * sdt));
    this.bobPhase += sdt * (4.5 + moveFrac * 5.8);
    const bobX = Math.cos(this.bobPhase) * 0.0065 * this.bobAmp;
    const bobY = Math.abs(Math.sin(this.bobPhase)) * -0.0075 * this.bobAmp;

    // Equip / draw curve
    const d = 1 - Math.min(1, Math.max(0, opts.drawFrac));
    const drawDrop = d * d * 0.18;
    const drawPitch = -d * 0.55;

    // Reload animation
    let reloadPitch = 0;
    let reloadRoll = 0;
    if (opts.reloadFrac !== null && vm.rig.magNode) {
      const r = opts.reloadFrac;
      const bell = Math.sin(Math.min(1, r) * Math.PI);
      reloadPitch = bell * 0.22;
      reloadRoll = bell * 0.28;
      let magPull = 0;
      if (r < 0.42) magPull = r / 0.42;
      else if (r < 0.82) magPull = 1 - (r - 0.42) / 0.40;
      vm.rig.magNode.position.set(
        vm.magRest.x - magPull * 0.03,
        vm.magRest.y - magPull * 0.15,
        vm.magRest.z + magPull * 0.03,
      );
      vm.leftHandGroup.position.set(
        vm.leftHandRest.x - magPull * 0.02,
        vm.leftHandRest.y - magPull * 0.12,
        vm.leftHandRest.z + magPull * 0.10,
      );
    } else {
      if (vm.rig.magNode) vm.rig.magNode.position.copy(vm.magRest);
      vm.leftHandGroup.position.copy(vm.leftHandRest);
    }

    if (vm.rig.slideNode) {
      vm.rig.slideNode.position.z = vm.rig.slideRestZ + this.slideKick * 0.058;
    }

    const slash = Math.sin(this.slashAnim * Math.PI);
    const slashX = -slash * 0.09;
    const slashZ = -slash * 0.08;
    const slashYaw = slash * 0.65;

    const insp = this.inspectTimer > 0 ? Math.sin(Math.min(1, this.inspectTimer / 2.2) * Math.PI) : 0;

    const base = vm.hipPos;
    this.holder.position.set(
      base.x + bobX + this.swayX + slashX - insp * 0.035,
      base.y + bobY + this.swayY + this.recoilUp + this.landOffset - drawDrop + insp * 0.02,
      base.z + this.recoilBack + slashZ,
    );
    this.holder.rotation.set(
      this.recoilPitch + drawPitch + reloadPitch + this.landOffset * 0.9 + insp * 0.12,
      slashYaw + insp * 0.48,
      this.recoilRoll + reloadRoll - this.swayX * 1.6 + insp * 0.36,
      'YXZ',
    );
  }

  render(renderer: THREE.WebGLRenderer): void {
    if (!this.holder.visible) return;
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.clearDepth();
    renderer.render(this.scene, this.camera);
    renderer.autoClear = prevAutoClear;
  }

  private attachFlashTo(id: WeaponId): void {
    const vm = this.models.get(id);
    if (!vm) return;
    this.flashMesh.removeFromParent();
    this.flashMesh.position.copy(vm.rig.muzzleLocal);
    this.flashMesh.visible = false;
    vm.rig.root.add(this.flashMesh);
  }
}

function limbSegment(a: THREE.Vector3, b: THREE.Vector3, rA: number, rB: number, mat: THREE.Material): THREE.Mesh {
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = Math.max(0.005, dir.length());
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(rB, rA, len, 12), mat);
  mesh.position.copy(a).addScaledVector(dir, 0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
  return mesh;
}

function capsuleSeg(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  radius: number,
  mat: THREE.Material,
): THREE.Mesh {
  const a = new THREE.Vector3(ax, ay, az);
  const b = new THREE.Vector3(bx, by, bz);
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = Math.max(0.002, dir.length());
  const mesh = new THREE.Mesh(new THREE.CapsuleGeometry(radius, len, 5, 10), mat);
  mesh.position.copy(a).addScaledVector(dir, 0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
  return mesh;
}

function roundedBox(w: number, h: number, d: number, mat: THREE.Material, x: number, y: number, z: number): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  return m;
}

/**
 * Mounts the shared DJMaesen 1K PBR leather-gloved & woven-sleeve first-person arm rig
 * (`fp_arms_{rifle,pistol,heavy}.glb` scaled 0.50 into real meters) by aligning its authored
 * `RightGripFrame` and `LeftGripFrame` socket nodes directly onto `rig.gripRight.pos` and
 * `rig.gripLeft.pos`. Falls back to procedural capsule gloves only in headless tests.
 */
function attachGlovedHands(rig: WeaponModelRig): THREE.Group {
  const armGltf = ASSETS.arms[rig.armPose];
  if (armGltf) {
    const ARM_SCALE = 0.5;
    const armClone = armGltf.scene.clone(true);
    const rSrc = armClone.getObjectByName('RightArm');
    const lSrc = armClone.getObjectByName('LeftArm');
    const rFrame = armClone.getObjectByName('RightGripFrame');
    const lFrame = armClone.getObjectByName('LeftGripFrame');

    if (rSrc && lSrc && rFrame && lFrame) {
      const rightPivot = new THREE.Group();
      rightPivot.name = 'FP_RightArmPivot';
      rSrc.scale.setScalar(ARM_SCALE);
      rSrc.position.set(
        rig.gripRight.pos.x - rFrame.position.x * ARM_SCALE,
        rig.gripRight.pos.y - rFrame.position.y * ARM_SCALE,
        rig.gripRight.pos.z - rFrame.position.z * ARM_SCALE,
      );
      rightPivot.add(rSrc);
      rig.root.add(rightPivot);

      const leftPivot = new THREE.Group();
      leftPivot.name = 'FP_LeftArmPivot';
      lSrc.scale.setScalar(ARM_SCALE);
      if (rig.gripLeft.kind === 'offhand_guard') {
        // Melee CQB: tuck left gloved support arm into a low tactical guard below the blade
        lSrc.position.set(-0.09, -0.14, 0.04);
        lSrc.rotation.set(0.18, 0.22, -0.12);
      } else {
        lSrc.position.set(
          rig.gripLeft.pos.x - lFrame.position.x * ARM_SCALE,
          rig.gripLeft.pos.y - lFrame.position.y * ARM_SCALE,
          rig.gripLeft.pos.z - lFrame.position.z * ARM_SCALE,
        );
      }
      leftPivot.add(lSrc);
      rig.root.add(leftPivot);
      return leftPivot;
    }
  }

  const hw = rig.gripRight.width * 0.5;
  const hd = rig.gripRight.depth * 0.5;

  // ---- RIGHT FIRING HAND ----
  const right = new THREE.Group();
  right.position.copy(rig.gripRight.pos);
  right.rotation.x = rig.gripRight.tiltX;

  // Right palm resting flush along the right exterior grip panel
  right.add(capsuleSeg(hw + 0.007, -0.026, 0.004, hw + 0.007, 0.024, 0.004, 0.014, MAT_GLOVE));
  right.add(roundedBox(0.004, 0.044, 0.028, MAT_GLOVE_PAD, hw + 0.018, 0.002, 0.005));

  // 4 smooth capsule fingers wrapping across the front exterior strap of the grip
  for (let i = 0; i < 4; i++) {
    const fy = 0.021 - i * 0.0155;
    if (i === 0 && rig.weaponId !== 'knife') {
      // Index finger reaches smoothly onto the trigger face
      right.add(capsuleSeg(hw + 0.005, 0.028, -0.002, 0.002, 0.035, -(hd + 0.024), 0.0058, MAT_GLOVE));
    } else {
      right.add(capsuleSeg(hw + 0.005, fy, -(hd + 0.0055), -(hw + 0.004), fy, -(hd + 0.0055), 0.0062, MAT_GLOVE));
      right.add(capsuleSeg(-(hw + 0.005), fy, -(hd + 0.005), -(hw + 0.005), fy, -hd + 0.010, 0.0055, MAT_GLOVE));
    }
  }

  // Right thumb wrapping behind the backstrap and pressing flush onto the upper grip panel
  right.add(capsuleSeg(hw + 0.005, 0.026, hd + 0.006, -hw * 0.5, 0.028, hd + 0.005, 0.0065, MAT_GLOVE));
  right.add(capsuleSeg(-hw * 0.5, 0.028, hd + 0.005, -(hw + 0.0055), 0.025, -0.006, 0.0058, MAT_GLOVE));

  // Right wrist cuff & tactical sleeve back to right shoulder
  const rWristLocal = new THREE.Vector3(0.010, -0.020, hd + 0.024);
  const rElbowLocal = new THREE.Vector3(0.145, -0.125, 0.35);
  right.add(limbSegment(new THREE.Vector3(0.008, -0.010, hd + 0.006), rWristLocal, 0.024, 0.027, MAT_CUFF));
  right.add(limbSegment(rWristLocal, rElbowLocal, 0.030, 0.044, MAT_SLEEVE));
  rig.root.add(right);

  // ---- LEFT SUPPORT HAND ----
  const left = new THREE.Group();
  const gl = rig.gripLeft;

  if (gl.kind === 'forend') {
    left.position.copy(gl.pos); // (0, forendBottomY, forendZ)
    const fw = gl.width * 0.5;
    // Left palm cradles directly underneath the handguard bottom
    left.add(capsuleSeg(-0.002, -0.008, -0.022, -0.002, -0.008, 0.022, 0.014, MAT_GLOVE));
    // 4 smooth left fingers curl up the RIGHT exterior side of the handguard
    for (let i = 0; i < 4; i++) {
      const fz = -0.022 + i * 0.0145;
      left.add(capsuleSeg(fw + 0.0058, -0.002, fz, fw + 0.0058, 0.023, fz, 0.0058, MAT_GLOVE));
    }
    // Left thumb rests forward-upward FLUSH along the LEFT exterior side of the handguard
    left.add(capsuleSeg(-(fw + 0.0062), 0.002, 0.020, -(fw + 0.0065), 0.022, -0.020, 0.0062, MAT_GLOVE));

    const lWrist = new THREE.Vector3(-0.020, -0.022, 0.036);
    const lElbow = new THREE.Vector3(-0.21, -0.20, 0.36);
    left.add(limbSegment(new THREE.Vector3(-0.010, -0.010, 0.016), lWrist, 0.025, 0.028, MAT_CUFF));
    left.add(limbSegment(lWrist, lElbow, 0.031, 0.045, MAT_SLEEVE));
  } else if (gl.kind === 'pistol_cup') {
    // Two-handed tactical thumbs-forward pistol support grip
    left.position.copy(rig.gripRight.pos);
    left.rotation.x = rig.gripRight.tiltX;
    // Left palm presses flush against the left exterior panel of the pistol grip
    left.add(capsuleSeg(-(hw + 0.008), -0.024, 0.004, -(hw + 0.008), 0.020, 0.004, 0.0135, MAT_GLOVE));
    // 4 smooth left fingers wrap cleanly over the front of the right fingers
    for (let i = 0; i < 4; i++) {
      const fy = 0.013 - i * 0.0145;
      left.add(capsuleSeg(-(hw + 0.007), fy, -(hd + 0.014), hw + 0.003, fy, -(hd + 0.014), 0.0058, MAT_GLOVE));
    }
    // Left thumb indexes forward flush against the lower-left pistol frame (strictly below the slide!)
    const lThumb = capsuleSeg(-(hw + 0.007), 0.024, 0.002, -(hw + 0.007), 0.038, -0.038, 0.006, MAT_GLOVE);
    left.add(lThumb);

    const lWrist = new THREE.Vector3(-0.024, -0.024, hd + 0.028);
    const lElbow = new THREE.Vector3(-0.22, -0.16, 0.35);
    left.add(limbSegment(new THREE.Vector3(-0.014, -0.012, hd + 0.008), lWrist, 0.024, 0.027, MAT_CUFF));
    left.add(limbSegment(lWrist, lElbow, 0.030, 0.044, MAT_SLEEVE));
  } else {
    // Melee CQB: offhand tucked low-left out of center HUD
    left.position.set(-0.20, -0.15, -0.03);
    left.add(capsuleSeg(-0.01, 0, -0.015, 0.01, 0, 0.015, 0.019, MAT_GLOVE));
    const lWrist = new THREE.Vector3(-0.015, -0.015, 0.035);
    const lElbow = new THREE.Vector3(-0.12, -0.13, 0.32);
    left.add(limbSegment(new THREE.Vector3(0, -0.004, 0.018), lWrist, 0.024, 0.027, MAT_CUFF));
    left.add(limbSegment(lWrist, lElbow, 0.030, 0.044, MAT_SLEEVE));
  }

  rig.root.add(left);
  return left;
}

function buildMuzzleFlash(): THREE.Group {
  const g = new THREE.Group();
  const planeGeo = new THREE.PlaneGeometry(0.16, 0.16);
  const p1 = new THREE.Mesh(planeGeo, MAT_FLASH);
  const p2 = new THREE.Mesh(planeGeo, MAT_FLASH);
  p2.rotation.y = Math.PI * 0.5;
  const cone = new THREE.Mesh(new THREE.ConeGeometry(0.042, 0.17, 8), MAT_FLASH);
  cone.rotation.x = -Math.PI * 0.5;
  cone.position.z = -0.075;
  p1.rotation.x = Math.PI * 0.5;
  p1.position.z = -0.06;
  g.add(p1, p2, cone);
  return g;
}
