import { build } from 'esbuild';

await build({
  entryPoints: ['src/node.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  outfile: 'dist/pet-kernel.cjs',
});
await build({
  entryPoints: ['src/index.ts'],
  bundle: true,
  platform: 'browser',
  format: 'iife',
  globalName: 'PetKernel',
  target: 'es2020',
  outfile: 'dist/pet-kernel.renderer.js',
});
console.log('[kernel] built cjs + renderer iife');
