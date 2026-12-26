// Bundles the server (and the shared TS sim it imports) into dist/. Runtime npm deps stay external.
import { build } from 'esbuild';

const common = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: true,
  external: ['ws', 'three', 'three-mesh-bvh', 'bufferutil', 'utf-8-validate'],
  logLevel: 'info',
};

await build({ ...common, entryPoints: { index: 'src/index.ts', roomWorker: 'src/rooms/roomWorker.ts' }, outdir: 'dist' });
