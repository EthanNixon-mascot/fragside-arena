# Fragside Arena — Third-Party Asset Credits & Licenses

All third-party 3D models, PBR surface textures, and audio recordings shipped in `apps/client/public/assets/` are open-licensed under **CC0 1.0 Universal**, **CC BY 4.0**, or **MIT**.

---

## 1. First-Person Gloved Arms (`apps/client/public/assets/arms/`)
- **"fps animated smg" / "Fps arms"** by **DJMaesen (`bumstrum`)** — **CC BY 4.0**
  - Source: https://sketchfab.com/3d-models/fps-animated-smg-ea3dad7478624495a5a46f40127b0579
  - License: https://creativecommons.org/licenses/by/4.0/
  - Modifications: Single shared first-person tactical glove & woven-sleeve rig exported into static socket-aligned `fp_arms_rifle.glb`, `fp_arms_pistol.glb`, and `fp_arms_heavy.glb` poses with `RightGripFrame` / `LeftGripFrame` markers, WebP 1024×1024 texture compression, and `EXT_meshopt_compression`.

## 2. Firearms & Melee Weapons (`apps/client/public/assets/weapons/`)
- **AK-47 (`ak47.glb`)**: **"AK-47"** by **taradavies** — **CC0 1.0 Universal** (OpenGameArt)
  - Modifications: Separated bolt/charging handle and detachable Bakelite magazine nodes, simplified to ~15.5k tris, compressed PBR maps to 1K WebP + `EXT_meshopt_compression`.
- **M4A1 Carbine (`m4a1.glb`)**: **"M4A1"** by **Firewarden** (**CC BY 4.0**, https://sketchfab.com/3d-models/m4a1-40d8ef818c7549a896371cbb1f64fec6) & **Nisu / Quaternius Ultimate Guns Pack** (**CC0 1.0**)
  - Modifications: Extracted standalone firearm mesh with articulated `ChargingHandle` & `Magazine` nodes, WebP 1K PBR + `EXT_meshopt_compression`.
- **AWM .338 (`awm.glb`)**: **"AWM"** by **erhanmatur** — **CC BY 4.0**
  - Source: https://sketchfab.com/3d-models/awm-bacc05ad5c074c9daa3aa7ca02766a6c
  - Modifications: Standalone chassis, scope lens glass, reciprocating bolt handle, and detachable magazine compressed with WebP + `EXT_meshopt_compression`.
- **MP5-SD (`mp5sd.glb`)**: Adapted from **Quaternius Ultimate Guns Pack** (**CC0 1.0**) & `MoLing14725/Magdump` (**MIT / CC BY 4.0**)
  - Modifications: Standalone receiver, charging handle, curved magazine, and integral SD suppressor shroud compressed with WebP + `EXT_meshopt_compression`.
- **Desert Eagle (`deagle.glb`)**: **"Desert Eagle"** by **ELIZION** — **CC BY 4.0**
  - Source: https://sketchfab.com/3d-models/desert-eagle-cabde59f5cf24effaf80536e35d04e95
  - Modifications: Removed showcase floating cartridge, preserved reciprocating `Slide_low` and `Magazine_low` sub-assemblies, compressed 1K PBR textures to WebP + `EXT_meshopt_compression`.
- **USP-S / Tactical Service Pistol (`usp.glb`)**: **"Sig Sauer P226"** by **Alexcanot** — **CC BY 4.0**
  - Source: https://sketchfab.com/3d-models/sig-sauer-p226-e3d4f1ab22f342f4a0891743353c114c
  - Modifications: Standalone pistol frame, reciprocating slide, detachable magazine, and threaded tactical suppressor attachment compressed with WebP + `EXT_meshopt_compression`.
- **Glock-18 / Polymer Striker Pistol (`glock.glb`)**: **"Low-Poly GSh-18"** by **TastyTony** — **CC BY 4.0**
  - Source: https://sketchfab.com/3d-models/low-poly-gsh-18-7ce65f794f0e42f98f61a96026e4d75e
  - Modifications: Static-baked meter-space runtime adaptation with separate `ChargingHandle` slide and `Magazine` nodes, blued-steel/polymer PBR factors + `EXT_meshopt_compression`.
- **Combat Knife (`knife.glb`)**: **"Tactical Knife"** from `AetherRadar/operation-steel-tide` — **MIT License**
  - Modifications: Simplified to ~6.4k tris with gunmetal blade, polished edge bevel, and olive-drab paracord grip PBR factors + `EXT_meshopt_compression`.

## 3. Tactical Humanoid Operators (`apps/client/public/assets/operators/`)
- **Task Force & OPFOR Operators (`soldier_tac.glb`)**: **"Military tactical suit (LowPolyGameReady)"** by **DanlyVostok (`1799danly`)** — **CC BY 4.0**
  - Source: https://sketchfab.com/3d-models/military-tactical-suit-lowpolygameready-ef698ce36b1545a78ce592dd3db4c7ed
  - Modifications: Removed detached `HeadphonesT` sub-mesh, preserved 88-bone humanoid skeleton normalized to 1.83 m competitive hitbox height with Task Force (Urban Slate-Navy / Coyote) and OPFOR (Woodland Olive / Tan) faction material variants, WebP PBR + `EXT_meshopt_compression`.

## 4. Arena Courtyard PBR Textures & Props (`apps/client/public/assets/textures/`, `props/`)
- **Poly Haven** (https://polyhaven.com) — **CC0 1.0 Universal**
  - Surface PBR Texture Sets (1K WebP Albedo + Normal): `concrete_floor_worn_001`, `concrete_block_wall_02`, `clay_plaster`, `brown_planks_03`, `rusty_corrugated_iron`, `rusty_metal_04`, `asphalt_02`.
  - 3D Cover & Detail Props (`EXT_meshopt_compression` + WebP): `concrete_road_barrier`, `old_military_crate`, `wooden_crate_02`, `ammo_box`, `Barrel_01`, `metal_jerrycan_green`, `exterior_aircon_unit`, `utility_box_01`.

## 5. Live-Recorded Firearm Audio (`apps/client/public/assets/audio/`)
- **The Free Firearms SFX Library** by **Ben Jaszczak** — **CC0 1.0 Universal** (https://github.com/buddingmonkey/FreeFirearmsSFXLibrary)
  - Trimmed 44.1 kHz live firearm recordings (`ak47_shot.wav`, `m4a1_shot.wav`, `sniper_shot.wav`, `pistol_shot.wav`) layered with Fragside Arena's procedural sub-bass, mechanical bolt reciprocation, and courtyard convolution reverb.
