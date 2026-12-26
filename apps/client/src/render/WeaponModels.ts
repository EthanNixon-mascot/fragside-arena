import * as THREE from 'three';
import type { WeaponId } from '@fragside/shared';

export interface WeaponModelRig {
  weaponId: WeaponId;
  root: THREE.Group;
  muzzleLocal: THREE.Vector3;
  ejectLocal: THREE.Vector3;
  magNode: THREE.Object3D | null;
  slideNode: THREE.Object3D | null;
  slideRestZ: number;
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

// Shared PBR materials so weapon meshes batch cleanly and read like military hardware
const MAT_GUNMETAL = new THREE.MeshStandardMaterial({ color: 0x2a2f36, metalness: 0.78, roughness: 0.34 });
const MAT_DARK_STEEL = new THREE.MeshStandardMaterial({ color: 0x1a1d22, metalness: 0.85, roughness: 0.28 });
const MAT_BRUSHED_STEEL = new THREE.MeshStandardMaterial({ color: 0x8f98a3, metalness: 0.9, roughness: 0.24 });
const MAT_POLYMER = new THREE.MeshStandardMaterial({ color: 0x202328, metalness: 0.12, roughness: 0.74 });
const MAT_OLIVE = new THREE.MeshStandardMaterial({ color: 0x46513c, metalness: 0.15, roughness: 0.68 });
const MAT_TAN = new THREE.MeshStandardMaterial({ color: 0x7c6b52, metalness: 0.12, roughness: 0.72 });
const MAT_WALNUT = new THREE.MeshStandardMaterial({ color: 0x6f3e20, metalness: 0.08, roughness: 0.62 });
const MAT_BAKELITE = new THREE.MeshStandardMaterial({ color: 0x883c1c, metalness: 0.15, roughness: 0.52 });
const MAT_LENS = new THREE.MeshStandardMaterial({ color: 0x18384a, metalness: 0.95, roughness: 0.08, emissive: 0x071a26 });
const MAT_TRITIUM = new THREE.MeshBasicMaterial({ color: 0x6dff8e });

function box(w: number, h: number, d: number, mat: THREE.Material, x: number, y: number, z: number, rx = 0): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  if (rx) m.rotation.x = rx;
  m.castShadow = true;
  return m;
}

function cyl(rt: number, rb: number, len: number, mat: THREE.Material, x: number, y: number, z: number, axis: 'z' | 'y' = 'z', seg = 14): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, len, seg), mat);
  if (axis === 'z') m.rotation.x = Math.PI / 2;
  m.position.set(x, y, z);
  m.castShadow = true;
  return m;
}

function addPicatinnyRail(parent: THREE.Object3D, y: number, zStart: number, zEnd: number, width = 0.021): void {
  const len = Math.abs(zEnd - zStart);
  const zMid = (zStart + zEnd) * 0.5;
  parent.add(box(width, 0.005, len, MAT_DARK_STEEL, 0, y, zMid));
  const teeth = Math.max(3, Math.floor(len / 0.014));
  for (let i = 0; i < teeth; i++) {
    const tz = zStart + ((i + 0.5) / teeth) * (zEnd - zStart);
    parent.add(box(width + 0.002, 0.004, 0.006, MAT_GUNMETAL, 0, y + 0.004, tz));
  }
}

/**
 * Builds a metric, military-proportioned 3D firearm or combat knife in canonical weapon space:
 * - Origin (0,0,0) = top of pistol grip web
 * - Forward = -Z, Up = +Y, Right = +X
 * Every weapon shares this exact coordinate convention so first-person hands and third-person
 * operator grips align cleanly across the entire roster.
 */
export function buildWeaponModel(weaponId: WeaponId): WeaponModelRig {
  const root = new THREE.Group();
  root.name = `weapon:${weaponId}`;

  switch (weaponId) {
    case 'm4a1':
      return buildM4A1(root);
    case 'ak47':
      return buildAK47(root);
    case 'awm':
      return buildAWM(root);
    case 'mp5sd':
      return buildMP5SD(root);
    case 'deagle':
      return buildDeagle(root);
    case 'usp':
      return buildUSP(root);
    case 'glock':
      return buildGlock(root);
    case 'knife':
      return buildKnife(root);
  }
}

function buildPistolGrip(root: THREE.Group, mat: THREE.Material, width = 0.030, depth = 0.044, height = 0.102, tilt = -0.26) {
  const g = box(width, height, depth, mat, 0, -height * 0.48, 0.014, tilt);
  root.add(g);
  // Trigger guard & trigger
  root.add(box(0.014, 0.004, 0.044, MAT_DARK_STEEL, 0, -0.022, -0.026));
  root.add(box(0.014, 0.024, 0.004, MAT_DARK_STEEL, 0, -0.010, -0.046));
  root.add(box(0.006, 0.018, 0.006, MAT_DARK_STEEL, 0, -0.008, -0.024, 0.3));
  return {
    pos: new THREE.Vector3(0, -0.046, 0.015),
    width,
    depth,
    tiltX: tilt,
  };
}

function buildM4A1(root: THREE.Group): WeaponModelRig {
  const gripRight = buildPistolGrip(root, MAT_POLYMER, 0.030, 0.044, 0.102, -0.27);
  // Lower & upper receiver
  root.add(box(0.038, 0.042, 0.19, MAT_GUNMETAL, 0, 0.022, -0.055));
  root.add(box(0.036, 0.034, 0.20, MAT_DARK_STEEL, 0, 0.056, -0.055));
  addPicatinnyRail(root, 0.075, 0.03, -0.37);

  // Buffer tube + SOPMOD crane stock
  root.add(cyl(0.015, 0.015, 0.18, MAT_DARK_STEEL, 0, 0.045, 0.13));
  root.add(box(0.040, 0.055, 0.15, MAT_POLYMER, 0, 0.040, 0.175));
  root.add(box(0.034, 0.112, 0.024, MAT_POLYMER, 0, 0.016, 0.245));

  // M-LOK quad handguard + barrel + birdcage flash hider
  root.add(box(0.044, 0.048, 0.23, MAT_GUNMETAL, 0, 0.050, -0.265));
  addPicatinnyRail(root, 0.024, -0.17, -0.36, 0.018);
  root.add(cyl(0.009, 0.010, 0.22, MAT_DARK_STEEL, 0, 0.052, -0.46));
  root.add(cyl(0.012, 0.012, 0.045, MAT_GUNMETAL, 0, 0.052, -0.575));
  // Flip-up iron sights / compact holographic housing
  root.add(box(0.034, 0.030, 0.062, MAT_DARK_STEEL, 0, 0.092, -0.06));
  root.add(box(0.024, 0.018, 0.004, MAT_LENS, 0, 0.094, -0.06));
  root.add(box(0.004, 0.022, 0.012, MAT_DARK_STEEL, 0, 0.088, -0.365));
  root.add(box(0.003, 0.003, 0.003, MAT_TRITIUM, 0, 0.099, -0.365));

  // Reciprocating bolt carrier visible in ejection port
  const slideNode = box(0.008, 0.014, 0.062, MAT_BRUSHED_STEEL, 0.017, 0.056, -0.065);
  root.add(slideNode);

  // Detachable STANAG magazine
  const magNode = new THREE.Group();
  magNode.position.set(0, -0.01, -0.115);
  magNode.add(box(0.025, 0.135, 0.060, MAT_GUNMETAL, 0, -0.055, 0, 0.14));
  root.add(magNode);

  return {
    weaponId: 'm4a1',
    root,
    muzzleLocal: new THREE.Vector3(0, 0.052, -0.60),
    ejectLocal: new THREE.Vector3(0.024, 0.056, -0.065),
    magNode,
    slideNode,
    slideRestZ: slideNode.position.z,
    gripRight,
    gripLeft: { kind: 'forend', pos: new THREE.Vector3(0, 0.026, -0.255), width: 0.044, height: 0.048 },
  };
}

function buildAK47(root: THREE.Group): WeaponModelRig {
  const gripRight = buildPistolGrip(root, MAT_BAKELITE, 0.029, 0.042, 0.102, -0.28);
  // Stamped steel receiver + ribbed dust cover
  root.add(box(0.038, 0.044, 0.23, MAT_DARK_STEEL, 0, 0.026, -0.07));
  root.add(box(0.035, 0.024, 0.21, MAT_GUNMETAL, 0, 0.056, -0.065));
  // Wooden fixed stock
  root.add(box(0.036, 0.052, 0.13, MAT_WALNUT, 0, 0.024, 0.105, -0.10));
  root.add(box(0.036, 0.088, 0.11, MAT_WALNUT, 0, 0.008, 0.21));
  root.add(box(0.037, 0.090, 0.010, MAT_DARK_STEEL, 0, 0.008, 0.268));

  // Wooden lower + upper handguard
  root.add(box(0.044, 0.034, 0.175, MAT_WALNUT, 0, 0.036, -0.27));
  root.add(box(0.036, 0.022, 0.145, MAT_WALNUT, 0, 0.064, -0.26));

  // Barrel + angled gas tube + iconic AK triangle front sight post + slant brake
  root.add(cyl(0.0085, 0.0095, 0.27, MAT_DARK_STEEL, 0, 0.042, -0.48));
  root.add(cyl(0.0075, 0.0075, 0.14, MAT_GUNMETAL, 0, 0.066, -0.39));
  root.add(box(0.012, 0.030, 0.028, MAT_DARK_STEEL, 0, 0.054, -0.455, 0.38));
  // Front sight hood
  root.add(box(0.008, 0.038, 0.022, MAT_DARK_STEEL, 0, 0.066, -0.585));
  root.add(box(0.003, 0.004, 0.003, MAT_TRITIUM, 0, 0.083, -0.585));
  // Rear tangent leaf sight
  root.add(box(0.022, 0.012, 0.055, MAT_GUNMETAL, 0, 0.072, -0.175));

  // Bolt carrier + charging handle
  const slideNode = new THREE.Group();
  slideNode.position.set(0, 0.052, -0.09);
  slideNode.add(box(0.009, 0.015, 0.075, MAT_BRUSHED_STEEL, 0.016, 0, 0));
  slideNode.add(cyl(0.004, 0.004, 0.024, MAT_DARK_STEEL, 0.028, 0.002, -0.02, 'y'));
  root.add(slideNode);

  // Curved 7.62×39 banana magazine
  const magNode = new THREE.Group();
  magNode.position.set(0, -0.005, -0.135);
  magNode.add(box(0.026, 0.085, 0.062, MAT_BAKELITE, 0, -0.042, -0.005, 0.18));
  magNode.add(box(0.026, 0.085, 0.060, MAT_BAKELITE, 0, -0.112, -0.028, 0.38));
  root.add(magNode);

  return {
    weaponId: 'ak47',
    root,
    muzzleLocal: new THREE.Vector3(0, 0.042, -0.62),
    ejectLocal: new THREE.Vector3(0.024, 0.054, -0.09),
    magNode,
    slideNode,
    slideRestZ: slideNode.position.z,
    gripRight,
    gripLeft: { kind: 'forend', pos: new THREE.Vector3(0, 0.019, -0.265), width: 0.044, height: 0.046 },
  };
}

function buildAWM(root: THREE.Group): WeaponModelRig {
  const gripRight = buildPistolGrip(root, MAT_OLIVE, 0.032, 0.046, 0.100, -0.22);
  // Accuracy International olive chassis + thumbhole rear stock
  root.add(box(0.044, 0.048, 0.50, MAT_OLIVE, 0, 0.022, -0.16));
  root.add(box(0.040, 0.060, 0.22, MAT_OLIVE, 0, 0.020, 0.17));
  root.add(box(0.040, 0.108, 0.055, MAT_POLYMER, 0, 0.012, 0.285));
  root.add(box(0.034, 0.024, 0.11, MAT_POLYMER, 0, 0.058, 0.17)); // cheek riser

  // Heavy steel action + picatinny scope rail
  root.add(box(0.038, 0.036, 0.23, MAT_DARK_STEEL, 0, 0.058, -0.07));
  addPicatinnyRail(root, 0.078, 0.02, -0.18);

  // Dual-ring sniper optic (50mm objective)
  const scope = new THREE.Group();
  scope.add(box(0.028, 0.024, 0.022, MAT_DARK_STEEL, 0, 0.090, -0.02));
  scope.add(box(0.028, 0.024, 0.022, MAT_DARK_STEEL, 0, 0.090, -0.13));
  scope.add(cyl(0.016, 0.016, 0.24, MAT_DARK_STEEL, 0, 0.106, -0.075));
  scope.add(cyl(0.026, 0.018, 0.075, MAT_DARK_STEEL, 0, 0.106, -0.215));
  scope.add(cyl(0.022, 0.022, 0.055, MAT_DARK_STEEL, 0, 0.106, 0.055));
  scope.add(cyl(0.023, 0.023, 0.004, MAT_LENS, 0, 0.106, -0.253));
  scope.add(cyl(0.019, 0.019, 0.004, MAT_LENS, 0, 0.106, 0.083));
  // Elevation & windage turrets
  scope.add(cyl(0.010, 0.010, 0.018, MAT_GUNMETAL, 0, 0.128, -0.075, 'y'));
  root.add(scope);

  // Free-floated fluted barrel + twin-chamber muzzle brake + folded bipod
  root.add(cyl(0.011, 0.013, 0.44, MAT_DARK_STEEL, 0, 0.056, -0.56));
  root.add(box(0.028, 0.024, 0.062, MAT_GUNMETAL, 0, 0.056, -0.795));
  // Folded bipod legs under forend
  root.add(cyl(0.006, 0.006, 0.17, MAT_DARK_STEEL, -0.024, 0.004, -0.34));
  root.add(cyl(0.006, 0.006, 0.17, MAT_DARK_STEEL, 0.024, 0.004, -0.34));

  // Bolt handle
  const slideNode = new THREE.Group();
  slideNode.position.set(0, 0.058, -0.03);
  slideNode.add(box(0.010, 0.014, 0.09, MAT_BRUSHED_STEEL, 0.015, 0, -0.02));
  slideNode.add(cyl(0.005, 0.005, 0.036, MAT_DARK_STEEL, 0.030, -0.006, 0.02, 'y'));
  root.add(slideNode);

  // .338 Lapua box magazine
  const magNode = new THREE.Group();
  magNode.position.set(0, -0.008, -0.105);
  magNode.add(box(0.028, 0.082, 0.086, MAT_DARK_STEEL, 0, -0.035, 0));
  root.add(magNode);

  return {
    weaponId: 'awm',
    root,
    muzzleLocal: new THREE.Vector3(0, 0.056, -0.83),
    ejectLocal: new THREE.Vector3(0.024, 0.058, -0.06),
    magNode,
    slideNode,
    slideRestZ: slideNode.position.z,
    gripRight,
    gripLeft: { kind: 'forend', pos: new THREE.Vector3(0, -0.002, -0.28), width: 0.044, height: 0.048 },
  };
}

function buildMP5SD(root: THREE.Group): WeaponModelRig {
  const gripRight = buildPistolGrip(root, MAT_POLYMER, 0.029, 0.042, 0.098, -0.24);
  // Compact HK receiver + top rail + drum diopter rear sight
  root.add(box(0.036, 0.046, 0.19, MAT_GUNMETAL, 0, 0.028, -0.055));
  root.add(cyl(0.013, 0.013, 0.22, MAT_DARK_STEEL, 0, 0.060, -0.07));
  root.add(cyl(0.011, 0.011, 0.020, MAT_DARK_STEEL, 0, 0.076, 0.015, 'y'));
  // Retractable dual-rail wire stock
  root.add(box(0.005, 0.008, 0.17, MAT_DARK_STEEL, -0.020, 0.040, 0.11));
  root.add(box(0.005, 0.008, 0.17, MAT_DARK_STEEL, 0.020, 0.040, 0.11));
  root.add(box(0.036, 0.088, 0.022, MAT_POLYMER, 0, 0.026, 0.195));

  // Ribbed rubberized integral suppressor handguard + protruding SD suppressor can
  root.add(cyl(0.024, 0.024, 0.175, MAT_POLYMER, 0, 0.042, -0.235, 'z', 18));
  root.add(cyl(0.019, 0.019, 0.155, MAT_DARK_STEEL, 0, 0.042, -0.395, 'z', 18));
  // Front ring hood sight
  root.add(box(0.010, 0.028, 0.016, MAT_DARK_STEEL, 0, 0.072, -0.305));
  root.add(box(0.003, 0.003, 0.003, MAT_TRITIUM, 0, 0.084, -0.305));

  const slideNode = box(0.008, 0.012, 0.050, MAT_BRUSHED_STEEL, 0.016, 0.042, -0.065);
  root.add(slideNode);

  // Curved 9×19mm steel magazine
  const magNode = new THREE.Group();
  magNode.position.set(0, -0.004, -0.115);
  magNode.add(box(0.020, 0.135, 0.036, MAT_DARK_STEEL, 0, -0.062, -0.012, 0.22));
  root.add(magNode);

  return {
    weaponId: 'mp5sd',
    root,
    muzzleLocal: new THREE.Vector3(0, 0.042, -0.475),
    ejectLocal: new THREE.Vector3(0.022, 0.042, -0.065),
    magNode,
    slideNode,
    slideRestZ: slideNode.position.z,
    gripRight,
    gripLeft: { kind: 'forend', pos: new THREE.Vector3(0, 0.018, -0.235), width: 0.048, height: 0.048 },
  };
}

function buildDeagle(root: THREE.Group): WeaponModelRig {
  const gripRight = buildPistolGrip(root, MAT_POLYMER, 0.032, 0.048, 0.104, -0.24);
  // Heavy steel lower frame + fixed triangular barrel assembly
  root.add(box(0.032, 0.020, 0.21, MAT_GUNMETAL, 0, 0.014, -0.075));
  root.add(box(0.034, 0.034, 0.145, MAT_BRUSHED_STEEL, 0, 0.040, -0.115));
  root.add(cyl(0.008, 0.008, 0.01, MAT_DARK_STEEL, 0, 0.040, -0.186)); // bore mouth

  // Reciprocating rear slide breech
  const slideNode = new THREE.Group();
  slideNode.position.set(0, 0.040, -0.005);
  slideNode.add(box(0.035, 0.033, 0.095, MAT_BRUSHED_STEEL, 0, 0, 0));
  slideNode.add(box(0.016, 0.008, 0.014, MAT_DARK_STEEL, 0, 0.020, 0.034)); // rear sight
  root.add(slideNode);
  root.add(box(0.005, 0.008, 0.014, MAT_DARK_STEEL, 0, 0.060, -0.175)); // front sight
  root.add(box(0.003, 0.003, 0.003, MAT_TRITIUM, 0, 0.064, -0.175));

  const magNode = new THREE.Group();
  magNode.position.set(0, -0.052, 0.016);
  magNode.add(box(0.024, 0.096, 0.040, MAT_DARK_STEEL, 0, 0, 0, -0.24));
  root.add(magNode);

  return {
    weaponId: 'deagle',
    root,
    muzzleLocal: new THREE.Vector3(0, 0.040, -0.192),
    ejectLocal: new THREE.Vector3(0.020, 0.048, -0.045),
    magNode,
    slideNode,
    slideRestZ: slideNode.position.z,
    gripRight,
    gripLeft: { kind: 'pistol_cup', pos: new THREE.Vector3(-0.018, -0.044, 0.004), width: 0.036, height: 0.075 },
  };
}

function buildUSP(root: THREE.Group): WeaponModelRig {
  const gripRight = buildPistolGrip(root, MAT_POLYMER, 0.028, 0.042, 0.096, -0.23);
  // Polymer frame + underbarrel rail
  root.add(box(0.028, 0.018, 0.165, MAT_POLYMER, 0, 0.012, -0.055));
  // Threaded barrel + cylindrical suppressor
  root.add(cyl(0.016, 0.016, 0.165, MAT_DARK_STEEL, 0, 0.035, -0.225, 'z', 16));

  const slideNode = new THREE.Group();
  slideNode.position.set(0, 0.035, -0.055);
  slideNode.add(box(0.029, 0.028, 0.172, MAT_GUNMETAL, 0, 0, 0));
  slideNode.add(box(0.014, 0.008, 0.010, MAT_DARK_STEEL, 0, 0.017, 0.072));
  slideNode.add(box(0.004, 0.008, 0.010, MAT_DARK_STEEL, 0, 0.017, -0.076));
  slideNode.add(box(0.003, 0.003, 0.003, MAT_TRITIUM, 0, 0.020, -0.076));
  root.add(slideNode);

  const magNode = new THREE.Group();
  magNode.position.set(0, -0.048, 0.015);
  magNode.add(box(0.021, 0.092, 0.034, MAT_DARK_STEEL, 0, 0, 0, -0.23));
  root.add(magNode);

  return {
    weaponId: 'usp',
    root,
    muzzleLocal: new THREE.Vector3(0, 0.035, -0.31),
    ejectLocal: new THREE.Vector3(0.018, 0.042, -0.04),
    magNode,
    slideNode,
    slideRestZ: slideNode.position.z,
    gripRight,
    gripLeft: { kind: 'pistol_cup', pos: new THREE.Vector3(-0.016, -0.042, 0.004), width: 0.032, height: 0.072 },
  };
}

function buildGlock(root: THREE.Group): WeaponModelRig {
  const gripRight = buildPistolGrip(root, MAT_TAN, 0.028, 0.041, 0.094, -0.26);
  // Two-tone coyote polymer frame + matte-black squared Glock slide
  root.add(box(0.028, 0.017, 0.16, MAT_TAN, 0, 0.011, -0.052));
  root.add(cyl(0.006, 0.006, 0.012, MAT_DARK_STEEL, 0, 0.032, -0.136));

  const slideNode = new THREE.Group();
  slideNode.position.set(0, 0.032, -0.052);
  slideNode.add(box(0.028, 0.026, 0.166, MAT_DARK_STEEL, 0, 0, 0));
  slideNode.add(box(0.013, 0.006, 0.009, MAT_GUNMETAL, 0, 0.016, 0.072));
  slideNode.add(box(0.004, 0.006, 0.009, MAT_GUNMETAL, 0, 0.016, -0.074));
  slideNode.add(box(0.003, 0.003, 0.003, MAT_TRITIUM, 0, 0.019, -0.074));
  root.add(slideNode);

  const magNode = new THREE.Group();
  magNode.position.set(0, -0.048, 0.016);
  magNode.add(box(0.021, 0.096, 0.033, MAT_POLYMER, 0, 0, 0, -0.26));
  root.add(magNode);

  return {
    weaponId: 'glock',
    root,
    muzzleLocal: new THREE.Vector3(0, 0.032, -0.142),
    ejectLocal: new THREE.Vector3(0.017, 0.038, -0.04),
    magNode,
    slideNode,
    slideRestZ: slideNode.position.z,
    gripRight,
    gripLeft: { kind: 'pistol_cup', pos: new THREE.Vector3(-0.016, -0.042, 0.005), width: 0.032, height: 0.072 },
  };
}

function buildKnife(root: THREE.Group): WeaponModelRig {
  // Held upright/forward at slight forward cant: handle around y = -0.045..+0.055, blade above/forward
  const handle = new THREE.Group();
  handle.rotation.x = -0.68; // cant blade forward at 40°
  handle.add(box(0.024, 0.115, 0.032, MAT_OLIVE, 0, -0.038, 0.008)); // wrapped handle
  handle.add(box(0.030, 0.014, 0.058, MAT_DARK_STEEL, 0, 0.022, 0.008)); // crossguard
  handle.add(box(0.022, 0.016, 0.030, MAT_DARK_STEEL, 0, -0.100, 0.008)); // pommel
  // Tanto steel blade + bright bevel edge
  handle.add(box(0.005, 0.175, 0.032, MAT_GUNMETAL, 0, 0.115, 0.008));
  handle.add(box(0.003, 0.172, 0.010, MAT_BRUSHED_STEEL, 0, 0.116, -0.008));
  // Angled tanto tip
  handle.add(box(0.004, 0.034, 0.022, MAT_BRUSHED_STEEL, 0, 0.205, 0.003, 0.45));
  root.add(handle);

  return {
    weaponId: 'knife',
    root,
    muzzleLocal: new THREE.Vector3(0, 0.16, -0.15),
    ejectLocal: new THREE.Vector3(0, 0, 0),
    magNode: null,
    slideNode: null,
    slideRestZ: 0,
    gripRight: {
      pos: new THREE.Vector3(0, -0.036, 0.018),
      width: 0.024,
      depth: 0.032,
      tiltX: -0.68,
    },
    gripLeft: { kind: 'offhand_guard', pos: new THREE.Vector3(-0.14, -0.09, -0.06), width: 0.04, height: 0.04 },
  };
}
