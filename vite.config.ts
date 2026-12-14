import path from 'node:path'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'
import { defineConfig } from 'vitest/config'
import { viteArtwork } from './viteArtwork.ts'
import { viteWebPwa } from './viteWebPwa.ts'
import { addonOrigins } from './src/core/stremio/defaultAddons.ts'

const root = import.meta.dirname
const nativeIndex = path.resolve(root, 'src/native/index.ts')
const nativeWeb = path.resolve(root, 'src/native/web.ts')
const nativeTiming = path.resolve(root, 'src/native/timing.ts')
const nativeTimingNoop = path.resolve(root, 'src/native/timingNoop.ts')

function normalizePath(id: string): string {
  return path.resolve(id.split('?')[0])
}

/** Redirects Tauri-capable entry modules to pure-browser modules in `--mode web`. */
function tandemWebAlias(): Plugin {
  return {
    name: 'tandem-web-alias',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (!importer) return null
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true })
      if (!resolved) return null
      const normalized = normalizePath(resolved.id)
      if (normalized === nativeIndex) return nativeWeb
      if (normalized === nativeTiming) return nativeTimingNoop
      return null
    },
  }
}

export default defineConfig(({ mode }) => {
  const isWeb = mode === 'web'
  const webBase = process.env.TANDEM_WEB_BASE ?? '/web/'

  return {
    base: isWeb ? webBase : '/',
    plugins: [
      ...(isWeb ? [tandemWebAlias(), viteWebPwa(webBase)] : []),
      react(),
      viteArtwork(),
    ],
    build: isWeb ? { outDir: 'dist-web', emptyOutDir: true } : undefined,
    server: {
      host: '127.0.0.1',
      port: 1420,
      strictPort: true,
      watch: { ignored: ['**/captures/**', '**/test-results/**', '**/playwright-report/**', '**/.tool-cache/**', '**/dist-web/**'] },
      proxy: Object.fromEntries(Object.entries(addonOrigins).map(([name, origin]) => {
        const prefix = `/_addons/${name}`
        return [`^${prefix}/`, {
          target: origin,
          changeOrigin: true,
          followRedirects: true,
          rewrite: (path: string) => path.slice(prefix.length),
        }]
      })),
    },
    preview: { host: '127.0.0.1', port: 4173, strictPort: true },
    test: { include: ['src/**/*.test.ts', 'src/**/*.test.tsx'] },
  }
})
