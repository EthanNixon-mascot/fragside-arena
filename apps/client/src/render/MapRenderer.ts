import * as THREE from 'three';
import { MATERIALS, MaterialId, type MapData } from '@fragside/shared';

/**
 * Builds render meshes straight from the shared MapData so what you see is exactly what collides.
 * Graybox look until the Phase 2 art pass: per-material albedo with a 1 m world-space grid
 * (box-projected UVs) so distances and heights are readable.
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

  const grid = gridTexture();
  for (const [matId, pos] of byMat) {
    const geo = new THREE.BufferGeometry();
    const positions = new Float32Array(pos);
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.computeVertexNormals(); // non-indexed → flat face normals
    geo.setAttribute('uv', new THREE.BufferAttribute(boxUVs(positions, geo.getAttribute('normal').array as Float32Array), 2));
    const def = MATERIALS[matId];
    const glass = matId === MaterialId.Glass;
    const mat = new THREE.MeshStandardMaterial({
      color: def.grayboxColor,
      map: glass ? null : grid,
      roughness: matId === MaterialId.SheetMetal || matId === MaterialId.Steel ? 0.45 : glass ? 0.05 : 0.9,
      metalness: matId === MaterialId.SheetMetal || matId === MaterialId.Steel ? 0.55 : 0,
      transparent: glass,
      opacity: glass ? 0.32 : 1,
      depthWrite: !glass,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = def.key;
    mesh.castShadow = !glass;
    mesh.receiveShadow = true;
    mesh.renderOrder = glass ? 1 : 0;
    group.add(mesh);
  }
  return group;
}

function boxUVs(pos: Float32Array, nrm: Float32Array): Float32Array {
  const uv = new Float32Array((pos.length / 3) * 2);
  for (let v = 0; v < pos.length / 3; v++) {
    const x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
    const ax = Math.abs(nrm[v * 3]), ay = Math.abs(nrm[v * 3 + 1]), az = Math.abs(nrm[v * 3 + 2]);
    let u: number, w: number;
    if (ay >= ax && ay >= az) { u = x; w = z; }
    else if (ax >= az) { u = z; w = y; }
    else { u = x; w = y; }
    uv[v * 2] = u;
    uv[v * 2 + 1] = w;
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
  // subtle noise so large surfaces don't look flat
  const img = g.getImageData(0, 0, size, size);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = 236 + Math.floor(Math.random() * 20);
    img.data[i] = img.data[i + 1] = img.data[i + 2] = n;
  }
  g.putImageData(img, 0, 0);
  g.strokeStyle = 'rgba(0,0,0,0.10)';
  g.lineWidth = 2;
  g.beginPath();
  g.moveTo(size / 2, 0); g.lineTo(size / 2, size);
  g.moveTo(0, size / 2); g.lineTo(size, size / 2);
  g.stroke();
  g.strokeStyle = 'rgba(0,0,0,0.28)';
  g.lineWidth = 4;
  g.strokeRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** Sky, fog and lights for the graybox. */
export function buildEnvironment(scene: THREE.Scene, map: MapData): THREE.DirectionalLight {
  const top = new THREE.Color(0x5b7fa6);
  const horizon = new THREE.Color(0xc9d3dc);
  const ground = new THREE.Color(0x5d5a50);
  scene.background = equirectSkyTexture(top, horizon, ground);
  scene.fog = new THREE.Fog(horizon, 55, 175);

  scene.add(new THREE.HemisphereLight(0xdbe8ff, 0x5a5346, 1.15));
  const sun = new THREE.DirectionalLight(0xfff1dc, 2.6);
  sun.position.set(14, 26, 9);
  const [minX, , minZ] = map.bounds.min;
  const [maxX, , maxZ] = map.bounds.max;
  const half = Math.max(maxX - minX, maxZ - minZ) / 2 + 4;
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -half, right: half, top: half, bottom: -half, near: 1, far: 80 });
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.02;
  sun.target.position.set((minX + maxX) / 2, 0, (minZ + maxZ) / 2);
  scene.add(sun, sun.target);
  return sun;
}

function equirectSkyTexture(top: THREE.Color, horizon: THREE.Color, ground: THREE.Color): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = 16;
  c.height = 256;
  const g = c.getContext('2d')!;
  const grad = g.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0.0, `#${top.getHexString()}`);
  grad.addColorStop(0.46, `#${horizon.getHexString()}`);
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
