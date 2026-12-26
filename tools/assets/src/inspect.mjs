#!/usr/bin/env node
// Usage: npm run assets:inspect -- <file.glb> [--json]
// Prints what matters before an asset is approved: real-world size (meters), triangle count,
// materials/textures, skeleton + bone names, grip sockets, and map collision/material tags.
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { getBounds } from '@gltf-transform/functions';
import { MeshoptDecoder } from 'meshoptimizer';

const file = process.argv[2];
if (!file) {
  console.error('usage: inspect <file.glb|gltf> [--json]');
  process.exit(2);
}
await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
const doc = await io.read(file);
const root = doc.getRoot();

const MATERIAL_KEYS = ['concrete', 'brick', 'wood', 'sheet_metal', 'drywall', 'glass', 'steel', 'ground'];
const report = { file, scenes: [], meshes: 0, triangles: 0, materials: [], textures: [], skins: [], sockets: [], collision: [], warnings: [] };

for (const scene of root.listScenes()) {
  const b = getBounds(scene);
  const size = b.max.map((v, i) => +(v - b.min[i]).toFixed(3));
  report.scenes.push({ name: scene.getName(), min: b.min.map((v) => +v.toFixed(3)), max: b.max.map((v) => +v.toFixed(3)), sizeMeters: size });
  if (Math.max(...size) > 200) report.warnings.push(`scene "${scene.getName()}" is ${Math.max(...size)} m — probably authored in cm (scale 0.01)`);
  if (Math.max(...size) < 0.02) report.warnings.push(`scene "${scene.getName()}" is tiny (${Math.max(...size)} m) — check units`);
}

for (const mesh of root.listMeshes()) {
  report.meshes++;
  for (const prim of mesh.listPrimitives()) {
    const idx = prim.getIndices();
    const pos = prim.getAttribute('POSITION');
    report.triangles += Math.floor((idx ? idx.getCount() : pos?.getCount() ?? 0) / 3);
  }
}
report.materials = root.listMaterials().map((m) => ({ name: m.getName(), alpha: m.getAlphaMode(), doubleSided: m.getDoubleSided(), baseColorTexture: !!m.getBaseColorTexture(), normalTexture: !!m.getNormalTexture() }));
report.textures = root.listTextures().map((t) => ({ name: t.getName() || t.getURI(), mime: t.getMimeType(), size: t.getSize(), kb: +((t.getImage()?.byteLength ?? 0) / 1024).toFixed(1) }));
report.skins = root.listSkins().map((s) => ({ name: s.getName(), bones: s.listJoints().length, joints: s.listJoints().map((j) => j.getName()) }));

for (const node of root.listNodes()) {
  const name = node.getName() || '';
  const extras = node.getExtras() ?? {};
  // Sockets: empties named SOCKET_<name> (e.g. SOCKET_grip_r, SOCKET_muzzle, SOCKET_mag).
  if (/^SOCKET_/i.test(name)) report.sockets.push({ name, translation: node.getTranslation().map((v) => +v.toFixed(4)) });
  // Collision: COL_<material>_* nodes or extras.fs_material on any mesh node.
  const m = /^COL_([a-z_]+?)(?:_|$)/i.exec(name);
  const tag = (m?.[1] ?? extras.fs_material ?? '').toString().toLowerCase();
  if (tag) {
    const known = MATERIAL_KEYS.includes(tag);
    report.collision.push({ node: name, material: tag, known });
    if (!known) report.warnings.push(`collision node "${name}" has unknown material "${tag}" (expected one of ${MATERIAL_KEYS.join(', ')})`);
  }
}
for (const t of report.textures) if (t.size && Math.max(...t.size) > 2048) report.warnings.push(`texture "${t.name}" is ${t.size.join('×')} — cap at 2048`);

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`\n${file}`);
  for (const s of report.scenes) console.log(`  scene ${s.name || '(unnamed)'}: ${s.sizeMeters.join(' × ')} m`);
  console.log(`  meshes ${report.meshes}, triangles ${report.triangles.toLocaleString()}`);
  console.log(`  materials (${report.materials.length}): ${report.materials.map((m) => m.name).join(', ')}`);
  console.log(`  textures (${report.textures.length}): ${report.textures.map((t) => `${t.name} ${t.size?.join('×') ?? '?'} ${t.kb}KB`).join(', ')}`);
  for (const s of report.skins) console.log(`  skin ${s.name}: ${s.bones} bones — ${s.joints.slice(0, 12).join(', ')}${s.bones > 12 ? ', …' : ''}`);
  if (report.sockets.length) console.log(`  sockets: ${report.sockets.map((s) => s.name).join(', ')}`);
  if (report.collision.length) console.log(`  collision: ${report.collision.map((c) => `${c.node}→${c.material}`).join(', ')}`);
  for (const w of report.warnings) console.log(`  ⚠ ${w}`);
}
