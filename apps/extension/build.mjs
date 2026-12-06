// Builds the extension into dist/: popup + background (ES modules), content and inpage scripts (IIFE).
import { cpSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { build } from 'vite'

const dir = dirname(fileURLToPath(import.meta.url))
const out = resolve(dir, 'dist')
const core = resolve(dir, '../../packages/core/src')
const alias = [
  { find: /^@qwallet\/core$/, replacement: resolve(core, 'index.ts') },
  { find: /^@qwallet\/core\/(.*)$/, replacement: core + '/$1' }
]
rmSync(out, { recursive: true, force: true })

await build({
  root: dir,
  configFile: false,
  logLevel: 'warn',
  plugins: [react()],
  resolve: { alias },
  build: {
    outDir: out,
    emptyOutDir: false,
    target: 'chrome116',
    modulePreload: false,
    rollupOptions: {
      input: { popup: resolve(dir, 'popup.html'), panel: resolve(dir, 'panel.html'), background: resolve(dir, 'src/background.ts') },
      output: { entryFileNames: '[name].js', chunkFileNames: 'chunks/[name]-[hash].js', assetFileNames: 'assets/[name]-[hash][extname]' }
    }
  }
})
for (const name of ['content', 'inpage']) {
  await build({
    root: dir,
    configFile: false,
    logLevel: 'warn',
    publicDir: false,
    resolve: { alias },
    build: { outDir: out, emptyOutDir: false, target: 'chrome116', lib: { entry: resolve(dir, `src/${name}.ts`), formats: ['iife'], name: `qwallet_${name}`, fileName: () => `${name}.js` } }
  })
}
console.log('built', out)
