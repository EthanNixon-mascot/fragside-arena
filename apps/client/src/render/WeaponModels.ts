import * as THREE from 'three';
import type { WeaponId } from '@fragside/shared';
import { ASSETS, type ArmPoseKind } from './AssetRegistry';

export interface WeaponModelRig {
  weaponId: WeaponId;
  root: THREE.Group;
  muzzleLocal: THREE.Vector3;
  ejectLocal: THREE.Vector3;
  magNode: THREE.Object3D | null;
  slideNode: THREE.Object3D | null;
  slideRestZ: number;
  armPose: ArmPoseKind;
  gripRight: {
    pos: THREE.Vector3;
    width: number;
    depth: number;
    tiltX: number;
  };
  gripLeft: {
    kind: 'forend' | 'pistol_cup' | 'offhand_guard';
    pos: THREE.Vector3;
    width: number;
    height: number;
  };
}

// Shared PBR materials for suppressors & headless procedural fallbacks
const MAT_GUNMETAL = new THREE.MeshStandardMaterial({ color: 0x2a2f36, metalness: 0.78, roughness: 0.34 });
const MAT_DARK_STEEL = new THREE.MeshStandardMaterial({ color: 0x1a1d22, metalness: 0.85, roughness: 0.28 });
const MAT_SUPPRESSOR = new THREE.MeshStandardMaterial({ color: 0x1f2329, metalness: 0.72, roughness: 0.42 });
const MAT_POLYMER = new THREE.MeshStandardMaterial({ color: 0x202328, metalness: 0.12, roughness: 0.74 });
const MAT_OPTIC_LENS = new THREE.MeshStandardMaterial({
  color: 0x08131c,
  emissive: 0x081f30,
  emissiveIntensity: 0.45,
  metalness: 0.92,
  roughness: 0.1,
});

interface GltfWeaponSpec {
  scale: number;
  rotY?: number;
  rotZ?: number;
  rotX?: number;
  /** Raw model-space coordinate of the right pistol-grip web (becomes canonical (0,0,0)). */
  gripRRaw: [number, number, number];
  /** Canonical meter-space target for the left support hand (`LeftGripFrame`). */
  gripLMeters: [number, number, number];
  gripLKind: 'forend' | 'pistol_cup' | 'offhand_guard';
  armPose: ArmPoseKind;
  muzzleMeters: [number, number, number];
  ejectMeters: [number, number, number];
  magNames: string[];
  slideNames: string[];
  /** Optional fine offset (meters) applied to `gripRight.pos` for exact DJMaesen trigger-finger seating. */
  gripROffset?: [number, number, number];
  addSuppressor?: { radius: number; length: number; posMeters: [number, number, number] };
}

const GLTF_SPECS: Record<WeaponId, GltfWeaponSpec> = {
  ak47: {
    scale: 0.5,
    gripRRaw: [-0.001, -0.095, -0.172],
    gripLMeters: [0.0, 0.036, -0.295],
    gripLKind: 'forend',
    armPose: 'rifle',
    muzzleMeters: [0, 0.051, -0.628],
    ejectMeters: [0.024, 0.068, -0.195],
    magNames: ['Magazine', 'MagazineGeometry'],
    slideNames: ['ChargingHandle', 'BoltHardwareGeometry'],
  },
  m4a1: {
    scale: 0.5,
    gripRRaw: [0, 0.012, 0.295],
    gripLMeters: [0, 0.018, -0.268],
    gripLKind: 'forend',
    armPose: 'rifle',
    muzzleMeters: [0, 0.049, -0.568],
    ejectMeters: [0.022, 0.052, -0.135],
    magNames: ['Magazine', 'MagazineGeometry'],
    slideNames: ['ChargingHandle', 'ChargingHandleGeometry'],
  },
  awm: {
    scale: 0.5,
    gripRRaw: [0, -0.05, 0.575],
    gripLMeters: [0, -0.004, -0.335],
    gripLKind: 'forend',
    armPose: 'rifle',
    muzzleMeters: [0, 0.049, -0.888],
    ejectMeters: [0.026, 0.038, -0.145],
    magNames: ['Magazine', 'MagazineGeometry'],
    slideNames: ['ChargingHandle', 'ChargingHandleGeometry'],
  },
  mp5sd: {
    scale: 0.5,
    gripRRaw: [0, 0.02, 0.11],
    gripLMeters: [-0.006, 0.022, -0.245],
    gripLKind: 'forend',
    armPose: 'rifle',
    muzzleMeters: [0, 0.039, -0.495],
    ejectMeters: [0.022, 0.048, -0.145],
    magNames: ['Magazine', 'MagazineGeometry'],
    slideNames: ['ChargingHandle', 'ChargingHandleGeometry'],
    addSuppressor: { radius: 0.020, length: 0.19, posMeters: [0, 0.039, -0.40] },
  },
  deagle: {
    scale: 0.01,
    rotY: Math.PI,
    gripRRaw: [0, 17.8, -9.8],
    gripLMeters: [0.02, -0.030, -0.113],
    gripLKind: 'pistol_cup',
    armPose: 'heavy',
    muzzleMeters: [0, 0.056, -0.205],
    ejectMeters: [0.018, 0.064, -0.075],
    magNames: ['Magazine_low', 'MagazineBase_low'],
    slideNames: ['Group001', 'Slide_low', 'Barrel_low'],
  },
  usp: {
    scale: 0.5,
    gripRRaw: [0, 0.032, 0.155],
    gripROffset: [0, -0.012, 0.008],
    gripLMeters: [-0.055, -0.011, 0.007],
    gripLKind: 'pistol_cup',
    armPose: 'pistol',
    muzzleMeters: [0, 0.033, -0.312],
    ejectMeters: [0.016, 0.042, -0.065],
    magNames: ['Magazine', 'MagazineGeometry'],
    slideNames: ['ChargingHandle', 'ChargingHandleGeometry'],
    addSuppressor: { radius: 0.0155, length: 0.142, posMeters: [0, 0.033, -0.242] },
  },
  glock: {
    scale: 0.5,
    gripRRaw: [0, 0.005, 0.218],
    gripROffset: [0, -0.012, 0.008],
    gripLMeters: [-0.055, -0.011, 0.007],
    gripLKind: 'pistol_cup',
    armPose: 'pistol',
    muzzleMeters: [0.002, 0.051, -0.164],
    ejectMeters: [0.016, 0.056, -0.055],
    magNames: ['Magazine', 'MagazineGeometry'],
    slideNames: ['ChargingHandle', 'SlideTopGeometry'],
  },
  knife: {
    scale: 0.56,
    rotZ: Math.PI * 0.5,
    rotX: 0.36,
    gripRRaw: [0, 0, 0.045],
    gripLMeters: [-0.145, -0.095, -0.055],
    gripLKind: 'offhand_guard',
    armPose: 'pistol',
    muzzleMeters: [0, 0.075, -0.18],
    ejectMeters: [0, 0, 0],
    magNames: [],
    slideNames: [],
  },
};

/**
 * Builds a metric, military-proportioned 3D firearm or combat knife in canonical weapon space:
 * - Origin (0,0,0) = top of pistol grip web (`SOCKET_grip_r`)
 * - Forward = -Z, Up = +Y, Right = +X
 * Uses the Phase 2 Meshopt PBR glTF models from `ASSETS.weapons`, falling back gracefully to a
 * lightweight procedural proxy only when running headless without preloaded glTFs.
 */
export function buildWeaponModel(weaponId: WeaponId): WeaponModelRig {
  const gltf = ASSETS.weapons[weaponId];
  if (gltf) {
    return buildGltfWeapon(weaponId, gltf.scene);
  }
  return buildFallbackProxy(weaponId);
}

function buildGltfWeapon(weaponId: WeaponId, templateScene: THREE.Group): WeaponModelRig {
  const spec = GLTF_SPECS[weaponId];
  const root = new THREE.Group();
  root.name = `weapon:${weaponId}`;

  const modelClone = templateScene.clone(true);
  modelClone.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const matName = (mesh.material as THREE.Material | undefined)?.name ?? '';
    if (mesh.name.includes('Glass') || matName.includes('glass')) {
      mesh.material = MAT_OPTIC_LENS;
    }
  });
  const orient = new THREE.Group();
  orient.scale.setScalar(spec.scale);
  if (spec.rotY) orient.rotation.y = spec.rotY;
  if (spec.rotZ) orient.rotation.z = spec.rotZ;
  if (spec.rotX) orient.rotation.x = spec.rotX;

  modelClone.position.set(-spec.gripRRaw[0], -spec.gripRRaw[1], -spec.gripRRaw[2]);
  orient.add(modelClone);
  root.add(orient);

  if (spec.addSuppressor) {
    const { radius, length, posMeters } = spec.addSuppressor;
    const can = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius * 0.98, length, 18), MAT_SUPPRESSOR);
    can.rotation.x = Math.PI * 0.5;
    can.position.set(posMeters[0], posMeters[1], posMeters[2]);
    can.castShadow = true;
    // End-cap muzzle bore ring
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.42, radius * 0.42, 0.006, 12), MAT_DARK_STEEL);
    cap.rotation.x = Math.PI * 0.5;
    cap.position.set(posMeters[0], posMeters[1], posMeters[2] - length * 0.5 - 0.001);
    root.add(can, cap);
  }

  root.updateMatrixWorld(true);

  // Re-parent magazine & bolt/slide sub-assemblies onto canonical 1.0-meter pivots under `root`
  // so reload drop (-Y) and blowback kick (+Z) travel exact metric distances on every weapon.
  let magNode: THREE.Object3D | null = null;
  const foundMags = findDistinctNodes(modelClone, spec.magNames);
  if (foundMags.length > 0) {
    const magPivot = new THREE.Group();
    magPivot.name = 'SOCKET_mag';
    root.add(magPivot);
    magPivot.updateMatrixWorld(true);
    for (const m of foundMags) magPivot.attach(m);
    magNode = magPivot;
  }

  let slideNode: THREE.Object3D | null = null;
  const foundSlides = findDistinctNodes(modelClone, spec.slideNames);
  if (foundSlides.length > 0) {
    const slidePivot = new THREE.Group();
    slidePivot.name = 'SOCKET_slide';
    root.add(slidePivot);
    slidePivot.updateMatrixWorld(true);
    for (const s of foundSlides) slidePivot.attach(s);
    slideNode = slidePivot;
  }

  const ro = spec.gripROffset ?? [0, 0, 0];
  return {
    weaponId,
    root,
    muzzleLocal: new THREE.Vector3(...spec.muzzleMeters),
    ejectLocal: new THREE.Vector3(...spec.ejectMeters),
    magNode,
    slideNode,
    slideRestZ: 0,
    armPose: spec.armPose,
    gripRight: {
      pos: new THREE.Vector3(ro[0], ro[1], ro[2]),
      width: 0.030,
      depth: 0.044,
      tiltX: -0.26,
    },
    gripLeft: {
      kind: spec.gripLKind,
      pos: new THREE.Vector3(...spec.gripLMeters),
      width: 0.044,
      height: 0.052,
    },
  };
}

function findDistinctNodes(root: THREE.Object3D, names: string[]): THREE.Object3D[] {
  if (names.length === 0) return [];
  const nameSet = new Set(names);
  const candidates: THREE.Object3D[] = [];
  root.traverse((o) => {
    if (nameSet.has(o.name)) candidates.push(o);
  });
  // Keep only top-most matched ancestors so we never double-attach a child of an already-attached node
  return candidates.filter((c) => {
    let p = c.parent;
    while (p) {
      if (candidates.includes(p)) return false;
      p = p.parent;
    }
    return true;
  });
}

function buildFallbackProxy(weaponId: WeaponId): WeaponModelRig {
  const root = new THREE.Group();
  root.name = `weapon:${weaponId}`;
  const spec = GLTF_SPECS[weaponId];
  const len = Math.abs(spec.muzzleMeters[2]);
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.038, 0.065, Math.max(0.16, len)), MAT_GUNMETAL);
  body.position.set(0, 0.03, -len * 0.45);
  const grip = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.095, 0.042), MAT_POLYMER);
  grip.position.set(0, -0.045, 0.015);
  grip.rotation.x = -0.25;
  root.add(body, grip);
  return {
    weaponId,
    root,
    muzzleLocal: new THREE.Vector3(...spec.muzzleMeters),
    ejectLocal: new THREE.Vector3(...spec.ejectMeters),
    magNode: null,
    slideNode: null,
    slideRestZ: 0,
    armPose: spec.armPose,
    gripRight: { pos: new THREE.Vector3(0, 0, 0), width: 0.03, depth: 0.044, tiltX: -0.25 },
    gripLeft: { kind: spec.gripLKind, pos: new THREE.Vector3(...spec.gripLMeters), width: 0.04, height: 0.05 },
  };
}
