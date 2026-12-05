// 网页版：界面复用桌面（apps/desktop/src/renderer），数据全部走 @flax/server 提供的 HTTP API。
// 开发时 /api、/files、/healthz 由 Vite 代理到 @flax/server（默认 http://127.0.0.1:3210）。
import { cpSync, createReadStream, existsSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, normalize, resolve, sep } from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

const require = createRequire(import.meta.url)
const pdfjsRoot = dirname(require.resolve('pdfjs-dist/package.json'))
const PDFJS_DIRS = ['cmaps', 'standard_fonts', 'wasm', 'iccs']
const version = (JSON.parse(readFileSync(resolve(import.meta.dirname, '../desktop/package.json'), 'utf8')) as { version: string }).version
const serverTarget = process.env['FLAX_SERVER_URL'] || 'http://127.0.0.1:3210'

function pdfjsAssets(): Plugin {
  let outDir = ''
  return {
    name: 'flax-pdfjs-assets',
    configResolved(c) {
      outDir = resolve(c.root, c.build.outDir)
    },
    configureServer(server) {
      server.middlewares.use('/pdfjs', (req, res, next) => {
        const [dir, name] = (req.url ?? '').split('?')[0]!.split('/').filter(Boolean)
        if (!dir || !name || !PDFJS_DIRS.includes(dir)) return next()
        const path = normalize(join(pdfjsRoot, dir, decodeURIComponent(name)))
        if (!path.startsWith(join(pdfjsRoot, dir) + sep) || !existsSync(path)) return next()
        res.setHeader('Content-Length', statSync(path).size)
        createReadStream(path).pipe(res)
      })
    },
    closeBundle() {
      for (const d of PDFJS_DIRS) if (existsSync(join(pdfjsRoot, d))) cpSync(join(pdfjsRoot, d), join(outDir, 'pdfjs', d), { recursive: true })
    }
  }
}

export default defineConfig({
  plugins: [react(), pdfjsAssets()],
  define: { __APP_VERSION__: JSON.stringify(version) },
  server: {
    port: 5180,
    strictPort: true,
    fs: { allow: [resolve(import.meta.dirname, '../..')] },
    proxy: {
      '/api': { target: serverTarget, changeOrigin: true },
      '/files': { target: serverTarget, changeOrigin: true },
      '/healthz': { target: serverTarget, changeOrigin: true }
    }
  },
  build: { target: 'es2022', chunkSizeWarningLimit: 4000 }
})
