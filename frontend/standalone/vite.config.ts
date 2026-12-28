// Builds the whole app into one HTML file that runs from disk (file://) and
// prints over WebUSB: `npm run build:standalone` builds one page per kind of
// printer (STIKKA_PRINTER=zpl or ql).

import { defineConfig, type Plugin } from 'vite'
import { fileURLToPath } from 'node:url'

const here = (p: string): string => fileURLToPath(new URL(p, import.meta.url))

// Server modules of src/ and what takes their place.
const PRINTER = process.env.STIKKA_PRINTER ?? 'zpl'

const SWAP: Record<string, string> = {
  './api': 'api.ts',
  './server-client': 'server-client.ts',
  './about-tab': 'about-tab.ts',
  './fonts-tab': 'fonts-tab.ts',
  './citizen-tab': 'stubs.ts',
  './map-tab': 'stubs.ts',
  './settings-tab': 'stubs.ts',
  './esp32-flasher-tab': 'stubs.ts',
}

function adapt(): Plugin {
  // Replaces `from` in one file of src/, failing the build if it is gone.
  const patch = (code: string, from: string, to: string): string => {
    if (!code.includes(from)) throw new Error(`standalone build: "${from}" not found`)
    return code.replace(from, to)
  }
  return {
    name: 'stikka-standalone',
    enforce: 'pre',
    resolveId(source, importer) {
      if (importer?.includes('/frontend/src/') && SWAP[source]) return here(SWAP[source])
    },
    transform(code, id) {
      // The camera works from disk too.
      if (id.endsWith('/src/webcam-dialog.ts')) {
        return patch(code, "location.protocol !== 'https:'", "location.protocol !== 'https:' && location.protocol !== 'file:'")
      }
      // Installed fonts load with local(), not from a URL.
      if (id.endsWith('/src/editor.ts')) {
        return patch(code, '`url(${encodeURI(info.path)})`',
          "info.path.startsWith('local:') ? `local(\"${info.path.slice(6)}\")` : `url(${encodeURI(info.path)})`")
      }
    },
  }
}

// Puts the script and the styles into the HTML itself.
function singleFile(): Plugin {
  return {
    name: 'stikka-single-file',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const html = bundle['index.html']
      if (!html || html.type !== 'asset') throw new Error('index.html missing from the bundle')
      let page = String(html.source)
      for (const [name, out] of Object.entries(bundle)) {
        if (name === 'index.html') continue
        if (out.type === 'chunk') {
          const code = out.code.replace(/<\/script/gi, '<\\/script')
          page = page.replace(/<script type="module" crossorigin src="[^"]*"><\/script>/, '')
          page = page.replace('</body>', () => `<script type="module">${code}</script>\n</body>`)
        } else if (name.endsWith('.css')) {
          page = page.replace(/<link rel="stylesheet" crossorigin href="[^"]*">/, () => `<style>${out.source}</style>`)
        } else {
          throw new Error(`not inlined: ${name}`)
        }
        delete bundle[name]
      }
      delete bundle['index.html']
      this.emitFile({ type: 'asset', fileName: `${PRINTER}.html`, source: page })
    },
  }
}

export default defineConfig({
  root: here('.'),
  base: './',
  publicDir: false,
  resolve: { alias: { '#driver': here(`printers/${PRINTER}.ts`) } },
  plugins: [adapt(), singleFile()],
  build: {
    outDir: here('../../../stikka-lokaal'),
    emptyOutDir: false,
    assetsInlineLimit: () => true,
    cssCodeSplit: false,
    modulePreload: false,
    chunkSizeWarningLimit: 8000,
    rollupOptions: { input: here('index.html'), output: { inlineDynamicImports: true } },
  },
})
