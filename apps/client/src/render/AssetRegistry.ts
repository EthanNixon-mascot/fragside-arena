import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import type { WeaponId } from '@fragside/shared';

export type ArmPoseKind = 'rifle' | 'pistol' | 'heavy';
export type PropKind =
  | 'barrier'
  | 'military_crate'
  | 'wooden_crate'
  | 'ammo_box'
  | 'barrel'
  | 'jerrycan'
  | 'aircon'
  | 'utility_box';

export type SurfaceTexId =
  | 'concrete_floor_worn_001'
  | 'concrete_block_wall_02'
  | 'clay_plaster'
  | 'brown_planks_03'
  | 'rusty_corrugated_iron'
  | 'rusty_metal_04'
  | 'asphalt_02';

export type SampleShotKind = 'ak47' | 'm4a1' | 'sniper' | 'pistol';

export interface SurfacePbrSet {
  diff: THREE.Texture;
  nor: THREE.Texture;
}

class ArenaAssetStore {
  readonly weapons: Partial<Record<WeaponId, GLTF>> = {};
  readonly arms: Partial<Record<ArmPoseKind, GLTF>> = {};
  operator: GLTF | null = null;
  readonly props: Partial<Record<PropKind, GLTF>> = {};
  readonly textures: Partial<Record<SurfaceTexId, SurfacePbrSet>> = {};
  readonly audioRaw: Partial<Record<SampleShotKind, ArrayBuffer>> = {};
  loaded = false;
}

export const ASSETS = new ArenaAssetStore();

/**
 * Preloads all Phase 2 optimized Meshopt glTF models, Poly Haven 1K WebP PBR textures, and
 * CC0 live-recorded firearm WAV buffers before `App` constructs the 3D scene and viewmodels.
 */
export async function preloadArenaAssets(
  onProgress?: (fraction: number, label: string) => void,
): Promise<void> {
  if (ASSETS.loaded) return;

  const gltfLoader = new GLTFLoader();
  gltfLoader.setMeshoptDecoder(MeshoptDecoder);
  const texLoader = new THREE.TextureLoader();

  const tasks: { label: string; run: () => Promise<void> }[] = [];

  const weaponIds: WeaponId[] = ['ak47', 'm4a1', 'awm', 'mp5sd', 'deagle', 'usp', 'glock', 'knife'];
  for (const id of weaponIds) {
    tasks.push({
      label: `Loading weapon (${id.toUpperCase()})…`,
      run: async () => {
        const g = await gltfLoader.loadAsync(`/assets/weapons/${id}.glb`);
        prepGltfShadows(g.scene);
        ASSETS.weapons[id] = g;
      },
    });
  }

  const armEntries: [ArmPoseKind, string][] = [
    ['rifle', '/assets/arms/fp_arms_rifle.glb'],
    ['pistol', '/assets/arms/fp_arms_pistol.glb'],
    ['heavy', '/assets/arms/fp_arms_heavy.glb'],
  ];
  for (const [kind, url] of armEntries) {
    tasks.push({
      label: `Loading first-person rig (${kind})…`,
      run: async () => {
        const g = await gltfLoader.loadAsync(url);
        prepGltfShadows(g.scene);
        ASSETS.arms[kind] = g;
      },
    });
  }

  tasks.push({
    label: 'Loading tactical operators…',
    run: async () => {
      const g = await gltfLoader.loadAsync('/assets/operators/soldier_tac.glb');
      prepGltfShadows(g.scene);
      ASSETS.operator = g;
    },
  });

  const propIds: PropKind[] = [
    'barrier',
    'military_crate',
    'wooden_crate',
    'ammo_box',
    'barrel',
    'jerrycan',
    'aircon',
    'utility_box',
  ];
  for (const pid of propIds) {
    tasks.push({
      label: `Loading arena cover (${pid.replace('_', ' ')})…`,
      run: async () => {
        const g = await gltfLoader.loadAsync(`/assets/props/${pid}.glb`);
        prepGltfShadows(g.scene);
        ASSETS.props[pid] = g;
      },
    });
  }

  const texIds: SurfaceTexId[] = [
    'concrete_floor_worn_001',
    'concrete_block_wall_02',
    'clay_plaster',
    'brown_planks_03',
    'rusty_corrugated_iron',
    'rusty_metal_04',
    'asphalt_02',
  ];
  for (const tid of texIds) {
    tasks.push({
      label: `Loading PBR surface (${tid.split('_')[0]})…`,
      run: async () => {
        const [diff, nor] = await Promise.all([
          texLoader.loadAsync(`/assets/textures/${tid}/diff.webp`),
          texLoader.loadAsync(`/assets/textures/${tid}/nor.webp`),
        ]);
        diff.colorSpace = THREE.SRGBColorSpace;
        diff.wrapS = diff.wrapT = THREE.RepeatWrapping;
        diff.anisotropy = 8;
        nor.wrapS = nor.wrapT = THREE.RepeatWrapping;
        nor.anisotropy = 8;
        ASSETS.textures[tid] = { diff, nor };
      },
    });
  }

  const audioEntries: [SampleShotKind, string][] = [
    ['ak47', '/assets/audio/ak47_shot.wav'],
    ['m4a1', '/assets/audio/m4a1_shot.wav'],
    ['sniper', '/assets/audio/sniper_shot.wav'],
    ['pistol', '/assets/audio/pistol_shot.wav'],
  ];
  for (const [kind, url] of audioEntries) {
    tasks.push({
      label: `Loading acoustic sample (${kind})…`,
      run: async () => {
        const res = await fetch(url);
        if (res.ok) ASSETS.audioRaw[kind] = await res.arrayBuffer();
      },
    });
  }

  let done = 0;
  const total = tasks.length;
  // Load in parallel with per-asset graceful resilience so a slow/missing file never bricks boot
  await Promise.all(
    tasks.map(async (t) => {
      try {
        await t.run();
      } catch (err) {
        console.warn(`[AssetRegistry] failed task "${t.label}":`, err);
      } finally {
        done++;
        onProgress?.(done / total, t.label);
      }
    }),
  );

  ASSETS.loaded = true;
}

function prepGltfShadows(root: THREE.Object3D): void {
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) {
      o.castShadow = false;
      o.receiveShadow = false;
      o.frustumCulled = false;
    }
  });
}
