import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'
import { viteArtwork } from './viteArtwork.ts'
import { addonOrigins } from './src/core/stremio/defaultAddons.ts'

export default defineConfig({
  plugins: [react(), viteArtwork()],
  server: {
    host: '127.0.0.1',
    port: 1420,
    strictPort: true,
    watch: { ignored: ['**/captures/**', '**/test-results/**', '**/playwright-report/**', '**/.tool-cache/**'] },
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
})
