import * as THREE from 'three';
import { MATERIALS, MaterialId, type MapData } from '@fragside/shared';
import { ASSETS, type PropKind, type SurfaceTexId } from './AssetRegistry';

interface MaterialVisualSpec {
  texId?: SurfaceTexId;
  uvScale: number;
  tint: number;
  roughness: number;
  metalness: number;
  normalScale: number;
}

const MAT_SPECS: Record<MaterialId, MaterialVisualSpec> = {
  [MaterialId.Ground]: {
    texId: 'concrete_floor_worn_001',
    uvScale: 0.34,
    tint: 0xd4cfc6,
    roughness: 0.88,
    metalness: 0.04,
    normalScale: 0.75,
  },
  [MaterialId.Concrete]: {
    texId: 'clay_plaster',
    uvScale: 0.36,
    tint: 0xc8cdd4,
    roughness: 0.85,
    metalness: 0.04,
    normalScale: 0.55,
  },
  [MaterialId.Brick]: {
    texId: 'concrete_block_wall_02',
    uvScale: 0.52,
    tint: 0xb96a52,
    roughness: 0.82,
    metalness: 0.05,
    normalScale: 0.9,
  },
  [MaterialId.Wood]: {
    texId: 'brown_planks_03',
    uvScale: 0.55,
    tint: 0xc9a074,
    roughness: 0.76,
    metalness: 0.04,
    normalScale: 0.85,
  },
  [MaterialId.Drywall]: {
    texId: 'clay_plaster',
    uvScale: 0.45,
    tint: 0xdfd8cc,
    roughness: 0.84,
    metalness: 0.02,
    normalScale: 0.65,
  },
  [MaterialId.SheetMetal]: {
    texId: 'rusty_corrugated_iron',
    uvScale: 0.48,
    tint: 0x9aa6b2,
    roughness: 0.46,
    metalness: 0.64,
    normalScale: 0.95,
  },
  [MaterialId.Steel]: {
    texId: 'rusty_metal_04',
    uvScale: 0.5,
    tint: 0x626b75,
    roughness: 0.38,
    metalness: 0.78,
    normalScale: 0.85,
  },
  [MaterialId.Glass]: {
    uvScale: 1.0,
    tint: 0x9fd4ea,
    roughness: 0.06,
    metalness: 0.25,
    normalScale: 0,
  },
};

/**
 * Builds the 3D arena geometry directly from shared `MapData` using Poly Haven CC0 1K WebP
 * PBR Albedo + Normal maps (so every collider and penetration wall matches 1-to-1), plus
 * surrounding industrial depot rooflines, steel pilasters, and elevated Poly Haven military props.
 */
export function buildMapMeshes(map: MapData): THREE.Group {
  const group = new THREE.Group();
  group.name = `map:${map.id}`;
  const byMat = new Map<MaterialId, number[]>();
  const triCount = map.materials.length;
  for (let t = 0; t < triCount; t++) {
    const m = map.materials[t] as MaterialId;
    let arr = byMat.get(m);
    if (!arr) byMat.set(m, (arr = []));
    for (let k = 0; k < 9; k++) arr.push(map.positions[t * 9 + k]);
  }

  const fallbackGrid = gridTexture();
  for (const [matId, pos] of byMat) {
    const spec = MAT_SPECS[matId];
    const geo = new THREE.BufferGeometry();
    const positions = new Float32Array(pos);
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.computeVertexNormals();
    const normals = geo.getAttribute('normal').array as Float32Array;
    geo.setAttribute('uv', new THREE.BufferAttribute(boxUVs(positions, normals, spec.uvScale), 2));

    const def = MATERIALS[matId];
    const glass = matId === MaterialId.Glass;
    const pbr = spec.texId ? ASSETS.textures[spec.texId] : undefined;

    const mat = new THREE.MeshStandardMaterial({
      color: pbr || glass ? spec.tint : def.grayboxColor,
      map: glass ? null : pbr ? pbr.diff : fallbackGrid,
      normalMap: !glass && pbr ? pbr.nor : null,
      normalScale: new THREE.Vector2(spec.normalScale, spec.normalScale),
      roughness: spec.roughness,
      metalness: spec.metalness,
      transparent: glass,
      opacity: glass ? 0.34 : 1,
      depthWrite: !glass,
    });

    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = def.key;
    mesh.castShadow = !glass;
    mesh.receiveShadow = true;
    mesh.renderOrder = glass ? 1 : 0;
    group.add(mesh);
  }

  group.add(buildCourtyardArchitecture());
  return group;
}

/**
 * Industrial depot skyline & elevated Poly Haven CC0 set-dressing mounted strictly outside or
 * above walkable combat lanes so server `CollisionWorld` and client visuals never diverge.
 */
function buildCourtyardArchitecture(): THREE.Group {
  const arch = new THREE.Group();
  arch.name = 'courtyard_architecture';

  const steelSet = ASSETS.textures.rusty_metal_04;
  const corrSet = ASSETS.textures.rusty_corrugated_iron;
  const blockSet = ASSETS.textures.concrete_block_wall_02;

  const girderMat = new THREE.MeshStandardMaterial({
    color: 0x2c323a,
    map: steelSet?.diff ?? null,
    normalMap: steelSet?.nor ?? null,
    metalness: 0.78,
    roughness: 0.42,
  });
  const warehouseWallMat = new THREE.MeshStandardMaterial({
    color: 0x7c858f,
    map: corrSet?.diff ?? null,
    normalMap: corrSet?.nor ?? null,
    metalness: 0.52,
    roughness: 0.54,
  });
  const warehouseBaseMat = new THREE.MeshStandardMaterial({
    color: 0x8e939a,
    map: blockSet?.diff ?? null,
    normalMap: blockSet?.nor ?? null,
    roughness: 0.86,
  });
  const windowGlowMat = new THREE.MeshStandardMaterial({
    color: 0x223344,
    emissive: 0x5c7d99,
    emissiveIntensity: 0.38,
    metalness: 0.85,
    roughness: 0.16,
  });

  // 1. Steel parapet coping beams atop the 6 m courtyard perimeter walls
  const addBeam = (w: number, h: number, d: number, x: number, y: number, z: number) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), girderMat);
    m.position.set(x, y, z);
    m.castShadow = true;
    m.receiveShadow = true;
    arch.add(m);
  };
  addBeam(28.2, 0.24, 1.16, 0, 6.12, 22.5);
  addBeam(28.2, 0.24, 1.16, 0, 6.12, -22.5);
  addBeam(1.16, 0.24, 44.2, 13.5, 6.12, 0);
  addBeam(1.16, 0.24, 44.2, -13.5, 6.12, 0);

  // Upper perimeter structural pilasters (mounted high y = 3.1..6.1 m so lower wall collision stays flush)
  for (const z of [-18, -12, -6, 0, 6, 12, 18]) {
    addBeam(0.18, 3.0, 0.34, 12.96, 4.6, z);
    addBeam(0.18, 3.0, 0.34, -12.96, 4.6, z);
  }

  // 2. Surrounding industrial depot buildings beyond the 6 m perimeter walls (skyline framing)
  const addBackdropHall = (x: number, z: number, w: number, h: number, d: number) => {
    const hall = new THREE.Group();
    hall.position.set(x, 0, z);
    const lower = new THREE.Mesh(new THREE.BoxGeometry(w, h * 0.55, d), warehouseBaseMat);
    lower.position.y = h * 0.275;
    const upper = new THREE.Mesh(new THREE.BoxGeometry(w * 0.98, h * 0.45, d * 0.98), warehouseWallMat);
    upper.position.y = h * 0.775;
    const roof = new THREE.Mesh(new THREE.BoxGeometry(w + 0.6, 0.32, d + 0.6), girderMat);
    roof.position.y = h + 0.16;
    // Clerestory window band
    const win = new THREE.Mesh(new THREE.BoxGeometry(w + 0.06, 0.95, d + 0.06), windowGlowMat);
    win.position.y = h * 0.74;
    hall.add(lower, upper, roof, win);
    arch.add(hall);
  };
  addBackdropHall(-20.5, -10, 11, 11.5, 18);
  addBackdropHall(-20.5, 11, 11, 10.2, 16);
  addBackdropHall(20.5, -11, 11, 10.8, 17);
  addBackdropHall(20.5, 10, 11, 12.0, 18);
  addBackdropHall(0, -29.5, 26, 11.0, 10);
  addBackdropHall(0, 29.5, 26, 11.0, 10);

  // 3. Elevated Poly Haven CC0 3D military & industrial props
  const placeProp = (kind: PropKind, x: number, y: number, z: number, yaw = 0, scale = 1) => {
    const g = ASSETS.props[kind];
    if (!g) return;
    const inst = g.scene.clone(true);
    inst.position.set(x, y, z);
    inst.rotation.y = yaw;
    if (scale !== 1) inst.scale.setScalar(scale);
    arch.add(inst);
  };

  // Wall-mounted AC units & utility breaker boxes along high perimeter walls (y >= 3.2 m)
  for (const side of [-1, 1]) {
    const wx = side * 12.82;
    const yaw = side > 0 ? -Math.PI * 0.5 : Math.PI * 0.5;
    placeProp('aircon', wx, 3.6, -14.5, yaw);
    placeProp('aircon', wx, 3.6, 8.5, yaw);
    placeProp('utility_box', side * 12.90, 3.3, -3.0, yaw);
    placeProp('utility_box', side * 12.90, 3.3, 16.5, yaw);
  }

  // Rooftop military supply staging atop the 2.6 m central shipping container & 6 m perimeter parapet
  placeProp('military_crate', -0.25, 2.60, -0.85, 0.28, 0.85);
  placeProp('ammo_box', 0.35, 2.60, 0.65, -0.45, 1.0);
  placeProp('jerrycan', -0.55, 2.60, 0.95, 0.7, 1.0);
  placeProp('barrel', -13.4, 6.24, -8.5, 0.2, 1.0);
  placeProp('barrel', 13.4, 6.24, 9.0, 1.1, 1.0);
  placeProp('wooden_crate', 13.4, 6.24, -10.2, 0.35, 0.95);
  placeProp('barrier', 0, 6.24, -22.5, 0, 1.0);
  placeProp('barrier', 0, 6.24, 22.5, Math.PI, 1.0);

  return arch;
}

function boxUVs(pos: Float32Array, nrm: Float32Array, scale: number): Float32Array {
  const uv = new Float32Array((pos.length / 3) * 2);
  for (let v = 0; v < pos.length / 3; v++) {
    const x = pos[v * 3];
    const y = pos[v * 3 + 1];
    const z = pos[v * 3 + 2];
    const ax = Math.abs(nrm[v * 3]);
    const ay = Math.abs(nrm[v * 3 + 1]);
    const az = Math.abs(nrm[v * 3 + 2]);
    let u: number;
    let w: number;
    if (ay >= ax && ay >= az) {
      u = x;
      w = z;
    } else if (ax >= az) {
      u = z;
      w = y;
    } else {
      u = x;
      w = y;
    }
    uv[v * 2] = u * scale;
    uv[v * 2 + 1] = w * scale;
  }
  return uv;
}

function gridTexture(): THREE.Texture {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, size, size);
  const img = g.getImageData(0, 0, size, size);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = 236 + Math.floor(Math.random() * 20);
    img.data[i] = img.data[i + 1] = img.data[i + 2] = n;
  }
  g.putImageData(img, 0, 0);
  g.strokeStyle = 'rgba(0,0,0,0.22)';
  g.lineWidth = 3;
  g.strokeRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** Crisp daylight tactical sky and shadowed sun + cool counter-fill for the arena courtyard. */
export function buildEnvironment(scene: THREE.Scene, map: MapData): THREE.DirectionalLight {
  const top = new THREE.Color(0x466d98);
  const horizon = new THREE.Color(0xd6dee6);
  const ground = new THREE.Color(0x524c42);
  const skyTex = equirectSkyTexture(top, horizon, ground);
  scene.background = skyTex;
  scene.fog = new THREE.Fog(horizon, 62, 195);

  scene.add(new THREE.HemisphereLight(0xdce9ff, 0x615748, 1.35));
  const sun = new THREE.DirectionalLight(0xfff0d8, 2.75);
  sun.position.set(15, 27, 10);
  const [minX, , minZ] = map.bounds.min;
  const [maxX, , maxZ] = map.bounds.max;
  const half = Math.max(maxX - minX, maxZ - minZ) / 2 + 4;
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, { left: -half, right: half, top: half, bottom: -half, near: 1, far: 85 });
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 0.02;
  sun.target.position.set((minX + maxX) / 2, 0, (minZ + maxZ) / 2);
  scene.add(sun, sun.target);

  // Subtle cool counter-fill so dark gunmetal & shadowed operators retain readable silhouette contrast
  const fill = new THREE.DirectionalLight(0x9ec0eb, 0.72);
  fill.position.set(-14, 12, -11);
  scene.add(fill);

  return sun;
}

function equirectSkyTexture(top: THREE.Color, horizon: THREE.Color, ground: THREE.Color): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = 32;
  c.height = 256;
  const g = c.getContext('2d')!;
  const grad = g.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0.0, `#${top.getHexString()}`);
  grad.addColorStop(0.45, `#${horizon.getHexString()}`);
  grad.addColorStop(0.50, `#${horizon.getHexString()}`);
  grad.addColorStop(0.62, `#${ground.getHexString()}`);
  grad.addColorStop(1.0, `#${ground.getHexString()}`);
  g.fillStyle = grad;
  g.fillRect(0, 0, c.width, c.height);
  const tex = new THREE.CanvasTexture(c);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
