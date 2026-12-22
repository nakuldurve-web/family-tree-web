import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * The built app (dist/) is served by the API Worker as static assets, so app and API share
 * one origin. In development the Vite server proxies every server path to `wrangler dev`
 * (port 8787), which keeps local development same-origin as well (cookie auth, CSRF Origin).
 */
const API = process.env.FT_API ?? 'http://localhost:8787';
const proxied = ['/auth', '/me', '/trees', '/invites', '/invite', '/media', '/public', '/health'];

/**
 * Preloads the Latin Baloo 2 file (every screen shows Latin text first). The Devanagari file
 * is left to unicode-range, so screens without Devanagari never download it.
 */
function preloadFonts(): Plugin {
  return {
    name: 'ft-preload-fonts',
    apply: 'build',
    transformIndexHtml(_html, ctx) {
      const files = Object.keys(ctx.bundle ?? {}).filter((f) => /(?:baloo-2-latin-wght|patrick-hand-latin-400)-normal-[\w-]+\.woff2$/.test(f));
      return files.map((f) => ({ tag: 'link', attrs: { rel: 'preload', href: `/${f}`, as: 'font', type: 'font/woff2', crossorigin: '' }, injectTo: 'head' as const }));
    },
  };
}

export default defineConfig({
  plugins: [react(), preloadFonts()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: Object.fromEntries(proxied.map((p) => [p, { target: API, ws: p === '/trees', changeOrigin: false }])),
  },
  preview: { port: 4173 },
  build: {
    outDir: 'dist',
    sourcemap: false,
    target: 'es2022',
    // Workers Static Assets serves dist/ as is; keep hashed files under /assets for long caching.
    assetsDir: 'assets',
    chunkSizeWarningLimit: 1500,
  },
});
