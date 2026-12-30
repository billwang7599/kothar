import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { attributeNames } from './attribute-names.ts'
import { frameLibraries } from './frame-libraries.ts'
import { introPage } from './intro-page.ts'
import { katexMetrics } from './katex-metrics.ts'
import { reactExports } from './react-exports.ts'
import { tighterCode } from './tighter-code.ts'

// The app's version, for the issue forms the Help menu opens (report-issue.ts).
const { version } = JSON.parse(readFileSync(new URL('../desktop/package.json', import.meta.url), 'utf8')) as { version: string }

export default defineConfig({
  define: { __KOTHAR_VERSION__: JSON.stringify(version) },
  plugins: [reactExports(), attributeNames(), katexMetrics(), react(), tailwindcss(), frameLibraries(), introPage(), tighterCode()],
  // One of markdown's libraries that Kothar's window needs next to nothing of: a small copy stands in (see the file).
  resolve: {
    alias: [
      { find: /^@ungap\/structured-clone$/, replacement: fileURLToPath(new URL('./src/structured-clone.ts', import.meta.url)) },
    ],
  },
  server: { port: Number(process.env.KOTHAR_UI_PORT ?? 4318), strictPort: true },
  build: {
    // Electron's Chromium, and every browser the app opens in, preloads modules itself: Vite's stand-in is dead code.
    modulePreload: { polyfill: false },
    // Kothar's window is Electron 45 (Chromium 142); browsers from late 2023 on read masks and the rest unprefixed. Without
    // this the stylesheet carried a -webkit- copy of every mask, ~0.8 KB of what the window reads at launch.
    cssTarget: ['chrome120', 'safari17', 'firefox121'],
    rolldownOptions: {
      // There's no `process` in the window, so what libraries do only when there is one (Lezer logs every step of a parse
      // when its environment asks) goes from the build. Vite still fills in process.env.NODE_ENV first.
      transform: { define: { process: 'undefined' } },
      // Radix labels each of its functions with __name(fn, 'Name'), for stack traces only. Counted as a side effect, those
      // calls kept code nothing uses (a whole second collection library), ~12 KB of what the window reads at launch.
      treeshake: { manualPureFunctions: ['__name'] },
      // By default a constant is copied into every place that reads it: a sentence or a row of class names used twice was
      // in the files twice. One copy each is ~3 KB less JavaScript, and the size limits count every byte.
      optimization: { inlineConst: false },
      output: {
        // Big libraries in files of their own. KaTeX and CodeMirror load only when math or a note first needs them
        // (src/late.ts), so they stay out of what the window reads at launch; React is named so it's one stable file.
        codeSplitting: {
          groups: [
            { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]|^\0react-exports:/, priority: 1 },
            { name: 'katex', test: /node_modules[\\/]katex[\\/]/, priority: 1 },
            // Everything the window reads at launch stays one file. Without this, code shared by launch and a late view
            // (the Marketplace, setup…) went into seven small files of its own, each loaded at launch, ~5 KB more in all.
            { name: 'app', tags: ['$initial'] },
          ],
        },
      },
    },
  },
})
