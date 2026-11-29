import { execSync } from 'node:child_process'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

// The prerendered pages in public/ (terms, privacy, blog...) are copied as they
// are, so point them at this build's bundle or they load files that are gone.
function syncStaticPages(): Plugin {
  return {
    name: 'sync-static-pages',
    apply: 'build',
    closeBundle() {
      const entry = readFileSync('dist/index.html', 'utf8')
      const js = entry.match(/src="(\/assets\/[^"]+\.js)"/)?.[1]
      const css = entry.match(/href="(\/assets\/[^"]+\.css)"/)?.[1]
      if (!js || !css) throw new Error("Couldn't find the bundle in dist/index.html.")

      const pages = readdirSync('dist', { recursive: true, encoding: 'utf8' })
        .filter((file) => file.endsWith('index.html') && file !== 'index.html')
      for (const page of pages) {
        const path = join('dist', page)
        const html = readFileSync(path, 'utf8')
          .replace(/\/assets\/index[.-][\w-]+\.js/g, js)
          .replace(/\/assets\/index[.-][\w-]+\.css/g, css)
        writeFileSync(path, html)
      }
    },
  }
}

// When the code being built was committed (falls back to now without git).
// The iPhone app only takes a live update whose code is newer than its own
// (src/lib/appUpdates.ts; scripts/build-app-update.mjs reads it the same way).
function codeTime() {
  try {
    return execSync('git log -1 --format=%cI', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()
  } catch {
    return ''
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), syncStaticPages()],
  define: { __APP_CODE_TIME__: JSON.stringify(codeTime() || new Date().toISOString()) },
  build: {
    // The entry bundle is about 517 kB (149 kB gzipped); pages are already lazy.
    chunkSizeWarningLimit: 600,
    // "name.hash" rather than Vite's "name-hash": changed in Nov 2026 so every
    // file got a new address once. Some browsers had saved the website's page
    // under a code file's address for a year (vercel.json used to send the page
    // for missing files, marked "immutable"), and a new address is the only
    // thing that gets them past it. Keep it unless that happens again.
    rollupOptions: {
      output: {
        entryFileNames: 'assets/[name].[hash].js',
        chunkFileNames: 'assets/[name].[hash].js',
        assetFileNames: 'assets/[name].[hash][extname]',
      },
    },
  },
})
