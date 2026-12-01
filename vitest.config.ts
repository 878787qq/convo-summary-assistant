import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@convo/shared': path.resolve(root, 'packages/shared/src/index.ts'),
      '@convo/sync': path.resolve(root, 'packages/sync/src/index.ts'),
      '@convo/agents': path.resolve(root, 'packages/agents/src/index.ts'),
      '@convo/rag': path.resolve(root, 'packages/rag/src/index.ts'),
      '@convo/ui': path.resolve(root, 'packages/ui/src/index.ts')
    }
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.{test,spec}.ts'],
    globals: true
  }
});
