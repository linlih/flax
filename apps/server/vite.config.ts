import { builtinModules } from 'node:module'
import { resolve } from 'node:path'
import { defineConfig } from 'vite'

const builtins = new Set([...builtinModules, ...builtinModules.map((m) => `node:${m}`)])

export default defineConfig({
  ssr: {
    noExternal: ['@flax/core']
  },
  build: {
    target: 'node22',
    outDir: 'dist',
    emptyOutDir: true,
    ssr: resolve(import.meta.dirname, 'src/index.ts'),
    rollupOptions: {
      external: (id) => builtins.has(id) || id === '@anthropic-ai/sdk' || id.startsWith('pdfjs-dist'),
      output: {
        entryFileNames: 'index.js'
      }
    }
  }
})
