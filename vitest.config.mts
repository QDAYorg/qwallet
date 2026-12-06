import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const root = dirname(fileURLToPath(import.meta.url))
export default defineConfig({
  resolve: {
    alias: [
      { find: /^@qwallet\/core$/, replacement: resolve(root, 'packages/core/src/index.ts') },
      { find: /^@qwallet\/core\/(.*)$/, replacement: resolve(root, 'packages/core/src') + '/$1' }
    ]
  },
  test: { include: ['packages/*/tests/**/*.test.ts', 'apps/*/tests/**/*.test.ts'], testTimeout: 120_000, hookTimeout: 120_000, fileParallelism: false }
})
