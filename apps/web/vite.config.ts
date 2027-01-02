import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'prompt',
      workbox: { globPatterns: ['**/*.{js,css,html,svg,png,woff2}'], navigateFallbackDenylist: [/^\/api\//, /^\/mcp$/] },
      manifest: {
        name: 'Seedmancer',
        short_name: 'Seedmancer',
        description: 'Notes et idées, chez vous.',
        lang: 'fr',
        display: 'standalone',
        theme_color: '#0e3b32',
        background_color: '#0e3b32',
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
        ],
      },
    }),
  ],
  // Aucune ressource en data: : la politique de sécurité du serveur les refuse.
  build: { assetsInlineLimit: 0 },
  server: { proxy: { '/api': 'http://127.0.0.1:8787' } },
})
