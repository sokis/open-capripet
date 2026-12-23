import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const here = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@xpet/contracts': resolve(here, 'packages/contracts/src/index.ts'),
      '@xpet/pet-spec': resolve(here, 'packages/pet-spec/src/index.ts'),
      '@xpet/pet-core': resolve(here, 'packages/pet-core/src/index.ts'),
      '@xpet/pet-plugin-sdk': resolve(here, 'packages/pet-plugin-sdk/src/index.ts'),
      '@xpet/pet-plugins': resolve(here, 'packages/pet-plugins/src/index.ts'),
    },
  },
  test: {
    include: ['packages/**/src/**/*.test.ts'],
    environment: 'node',
  },
});
