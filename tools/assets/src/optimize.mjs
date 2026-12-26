#!/usr/bin/env node
// Usage: npm run assets:optimize -- <in.glb> <out.glb> [--simplify 0.5] [--no-meshopt]
// Cleans and compresses a glTF for the web: dedup, prune, weld, (optional simplify), reorder +
// EXT_meshopt_compression. The client loads it with three's MeshoptDecoder.
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression } from '@gltf-transform/extensions';
import { dedup, prune, weld, simplify, reorder, quantize, resample, textureCompress } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import { statSync } from 'node:fs';

const args = process.argv.slice(2);
const [input, output] = args.filter((a, i) => !a.startsWith('--') && !(args[i - 1] ?? '').startsWith('--simplify'));
if (!input || !output) {
  console.error('usage: optimize <in.glb|gltf> <out.glb> [--simplify <ratio 0..1>] [--no-meshopt] [--webp]');
  process.exit(2);
}
const simplifyIdx = args.indexOf('--simplify');
const ratio = simplifyIdx >= 0 ? Number(args[simplifyIdx + 1]) : null;
const useMeshopt = !args.includes('--no-meshopt');
const webp = args.includes('--webp');

await MeshoptDecoder.ready;
await MeshoptEncoder.ready;
const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });

const doc = await io.read(input);
const steps = [dedup(), prune(), weld(), resample()];
if (ratio !== null && ratio > 0 && ratio < 1) steps.push(simplify({ simplifier: MeshoptSimplifier, ratio, error: 0.001 }));
if (webp) steps.push(textureCompress({ targetFormat: 'webp', resize: [2048, 2048] }));
if (useMeshopt) {
  steps.push(reorder({ encoder: MeshoptEncoder }), quantize());
  doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.FILTER });
}
await doc.transform(...steps);
await io.write(output, doc);

const kb = (f) => (statSync(f).size / 1024).toFixed(1);
console.log(`${input} (${kb(input)} KB) → ${output} (${kb(output)} KB)`);
