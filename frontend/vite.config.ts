import { defineConfig } from 'vite'

export default defineConfig({
  // Must end with a slash. import.meta.env.BASE_URL is inlined verbatim as
  // this string at build time and is not given a trailing slash for you.
  // stikka-server serves the app at the site root (its Dockerfile sets
  // BASE_PATH=/ too); set BASE_PATH to host it under a sub-path.
  base: process.env.BASE_PATH ?? '/',
  server: {
    // `npm run dev` runs against a local stikka-server (STIKKA_SERVER to
    // change): forward its API calls, the live WebSocket, config.json and
    // uploaded fonts.
    proxy: {
      '/api': { target: process.env.STIKKA_SERVER ?? 'http://localhost:3000', ws: true },
      '/config.json': process.env.STIKKA_SERVER ?? 'http://localhost:3000',
      '/uploads': process.env.STIKKA_SERVER ?? 'http://localhost:3000',
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
})
