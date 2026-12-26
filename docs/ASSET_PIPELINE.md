# Fragside Arena — Asset Pipeline

All visual assets enter the repository through `tools/assets` (`npm run assets:inspect`, `npm run assets:optimize`) and an **asset-approval gallery** before integration.

## 1. Units, Coordinate System & Budgets

- **1 unit = 1 meter** everywhere in three.js and glTF (`+Y` up, `-Z` forward).
- Source-engine gameplay constants (`39.37 units/m`) live only inside `@fragside/shared` movement/weapon math and convert to meters at the boundary.
- **Triangle & texture budgets:**
  - First-person arms + weapon: `<= 35k` tris, `<= 2048x2048` PBR textures.
  - Third-person character: `<= 18k` tris, `<= 2048x2048` textures, clear silhouette contrast at 40 m.
  - World/dropped weapon: `<= 6k` tris, `<= 1024x1024` textures.
  - Arena map: `<= 150k` visible tris, `<= 2048x2048` tiled/trimmed textures.

## 2. First-Person Rig & Weapons (Single-Rig Rule)

To guarantee hands never clip through receivers and thumbs never float:

1. **One shared first-person arm rig** at a fixed meter scale (`fp_arms.glb`), never per-weapon ad-hoc hand meshes.
2. Every weapon `.glb` is authored in meters at real-world firearm dimensions (e.g., M4A1 ~`0.84 m` long, AK-47 ~`0.88 m`, AWM ~`1.20 m`, USP-S ~`0.24 m`) with `+Y` up and muzzle pointing `-Z`.
3. Every weapon defines empty nodes (`SOCKET_*`) read by `npm run assets:inspect`:
   - `SOCKET_grip_r` — right-hand pistol-grip target (origin at web of thumb/index, `-Z` along barrel).
   - `SOCKET_grip_l` — left-hand forend/handguard IK target.
   - `SOCKET_muzzle` — muzzle flash & tracer origin.
   - `SOCKET_eject` — brass ejection port.
   - `SOCKET_mag` — detachable magazine bone/node for reload animation.
   - `SOCKET_optic` — ADS / sniper scope alignment point (AWM).
4. **Mandatory QA gate before merge:** render every weapon in 4 views (idle FP, ADS/fire recoil peak, reload mid-pose, left-side orthographic hand close-up) into an approval gallery and inspect every image visually.

## 3. Map Collision & Penetration Authoring

Bullet penetration in `@fragside/shared` pairs entry and exit ray hits along each solid to measure real wall thickness (`cost = thickness_cm * resistance / 10`).

- Tag collision meshes either by node name prefix `COL_<material>_*` (for example `COL_wood_crate_01`, `COL_concrete_mid_wall`) or by glTF custom property `extras.fs_material = "<material>"`.
- Valid material keys (must match `MATERIALS` in `packages/shared/src/materials.ts`):
  - Penetrable: `concrete`, `brick`, `wood`, `sheet_metal`, `drywall`, `glass`
  - Impenetrable: `steel`, `ground`
- **Closed-solid rule:** every penetrable collision mesh **must be a closed manifold solid** with outward-facing CCW normals (no single-sided planes), so rays entering a wall always find a matching exit face.

## 4. Commands

```bash
# Inspect bounds (in meters), triangle count, textures, skeletons, sockets, and collision tags:
npm run assets:inspect -- path/to/asset.glb
npm run assets:inspect -- path/to/asset.glb --json

# Dedup, prune, weld, quantize, and compress with EXT_meshopt_compression (+ optional WebP):
npm run assets:optimize -- raw/weapon_ak47.glb apps/client/public/assets/weapons/ak47.glb --webp
```

## 5. Licensing

Only **CC0** or **CC-BY 4.0** (or custom-authored) assets may be committed. Every third-party asset must be recorded in `CREDITS.md` with title, author, source URL, license, and modifications before its PR opens.
