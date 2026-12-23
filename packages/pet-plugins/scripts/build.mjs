import { build } from 'esbuild';

await build({
  entryPoints: ['src/index.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  outfile: 'dist/pet-plugins.cjs',
});
console.log('[plugins] built dist/pet-plugins.cjs');
