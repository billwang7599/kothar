/**
 * The libraries a sandboxed page may load from Kothar itself, offline (the html view's libraries): served as
 * /frame/<name>.js by the dev server and written into the build next to the app. The frame's policy allows exactly
 * these URLs and nothing else of Kothar's (html-frame.tsx).
 *
 * - react: React and ReactDOM, with Sucrase to turn a page's JSX and TypeScript into JS (src/frame/react-runtime.ts).
 * - mermaid: Mermaid, then src/frame/mermaid-runtime.ts, which draws each .mermaid element.
 * - tailwind: Tailwind's browser build, which styles the page's utility classes as they appear.
 *
 * Beside them, React's add-ons (src/frame/addons.ts): /frame/recharts.js and /frame/lucide.js, which the React runtime
 * loads only when a component imports them, sharing its React; and the page kit (src/frame/kit.ts), /frame/kothar.js,
 * which every themed page loads first: Kothar's fonts, base styles and ready-made pieces.
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { build, type Plugin as RolldownPlugin } from 'rolldown'
import type { Plugin } from 'vite'
import { FRAME_ADDONS, type FrameAddon } from './src/frame/addons.ts'

export const FRAME_LIBRARIES = ['react', 'mermaid', 'tailwind'] as const
export type FrameLibrary = (typeof FRAME_LIBRARIES)[number]
// The page kit's file name: not a library a page asks for, but loaded by every themed page.
export const FRAME_KIT = 'kothar'

const here = import.meta.dirname
const resolve = createRequire(join(here, 'package.json')).resolve

const SHARED = /^react(-dom)?(\/.*)?$/
const VIRTUAL = '\0kothar-react:'

// An add-on's imports of React resolve to the React runtime's own copy, so one React draws the page.
const sharedReact: RolldownPlugin = {
  name: 'kothar-shared-react',
  resolveId: (id) => (SHARED.test(id) ? VIRTUAL + id : null),
  load: (id) => (id.startsWith(VIRTUAL) ? `module.exports = window.__kothar.require(${JSON.stringify(id.slice(VIRTUAL.length))})` : null),
}

async function bundle(entry: string, plugins: RolldownPlugin[] = [], define: Record<string, string> = {}) {
  const { output } = await build({
    input: join(here, 'src/frame', entry),
    write: false,
    platform: 'browser',
    plugins,
    transform: { define: { 'process.env.NODE_ENV': '"production"', ...define } },
    output: { format: 'iife', minify: true },
  })
  return output[0].code
}

export async function frameLibrary(name: FrameLibrary): Promise<string> {
  switch (name) {
    case 'react':
      return bundle('react-runtime.ts')
    case 'mermaid':
      return `${readFileSync(resolve('mermaid/dist/mermaid.min.js'), 'utf8')}\n;${await bundle('mermaid-runtime.ts')}`
    case 'tailwind':
      return readFileSync(resolve('@tailwindcss/browser'), 'utf8')
  }
}

// The app's fonts (styles.css), Latin only, upright: Archivo's variable face and IBM Plex Mono 400, 500 and 600, then
// the other bundled interface fonts (Settings → Appearance → Font, fonts.ts), so a page follows the user's pick.
const FONT_FACES: { css: string; file: RegExp; optional?: boolean }[] = [
  { css: '@fontsource-variable/archivo/wdth.css', file: /latin-wdth-normal\.woff2$/ },
  ...[400, 500, 600].map((weight) => ({ css: `@fontsource/ibm-plex-mono/${weight}.css`, file: new RegExp(`-latin-${weight}-normal\\.woff2$`) })),
  { css: '@fontsource-variable/inter/wght.css', file: /-latin-wght-normal\.woff2$/, optional: true },
  { css: '@fontsource-variable/atkinson-hyperlegible-next/wght.css', file: /-latin-wght-normal\.woff2$/, optional: true },
]

// A font's stylesheet, or undefined for an optional one that isn't installed.
function fontCss(css: string, optional = false) {
  try {
    return resolve(css)
  } catch (error) {
    if (optional) return undefined
    throw error
  }
}

/**
 * The fonts' @font-face rules with each file written in as a data: URL, which the frame's policy allows (font-src
 * data:), so a page draws in Kothar's fonts with nothing loaded from anywhere.
 */
export function frameFonts() {
  return FONT_FACES.map(({ css, file, optional }) => {
    const path = fontCss(css, optional)
    if (!path) return ''
    return readFileSync(path, 'utf8')
      .split('@font-face')
      .slice(1)
      .map((block) => `@font-face${block.slice(0, block.indexOf('}') + 1)}`)
      .flatMap((face) => {
        const name = [...face.matchAll(/url\(([^)]+)\)/g)].map(([, url]) => url!.replace(/['"]/g, '')).find((url) => file.test(url))
        if (!name) return []
        const data = readFileSync(join(dirname(path), name)).toString('base64')
        return [face.replace(/src:[^;]+;/, `src: url(data:font/woff2;base64,${data}) format('woff2');`)]
      })
      .join('\n')
  }).join('\n')
}

/** The page kit's script: its styles, with the fonts written in. */
export const frameKit = () => bundle('kit.ts', [], { __KOTHAR_FONTS__: JSON.stringify(frameFonts()) })

/** An add-on's script: its library, with React taken from the runtime. */
export const frameAddon = (name: FrameAddon) => bundle(`${FRAME_ADDONS[name]}-addon.ts`, [sharedReact])

const ADDON_FILES = new Map(Object.entries(FRAME_ADDONS).map(([name, file]) => [file as string, name as FrameAddon]))

const PATH = /^\/frame\/([a-z]+)\.js$/

export function frameLibraries(): Plugin {
  // Built once per run, on first use.
  const built = new Map<string, Promise<string>>()
  // A library's or an add-on's script, by its file name.
  const get = (file: string) => {
    const addon = ADDON_FILES.get(file)
    if (!built.has(file)) built.set(file, addon ? frameAddon(addon) : file === FRAME_KIT ? frameKit() : frameLibrary(file as FrameLibrary))
    return built.get(file)!
  }
  const files = [...FRAME_LIBRARIES, ...ADDON_FILES.keys(), FRAME_KIT]
  return {
    name: 'kothar-frame-libraries',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const name = PATH.exec(new URL(request.url ?? '/', 'http://ui').pathname)?.[1]
        if (!name || !files.includes(name)) return next()
        get(name).then(
          (code) => {
            response.setHeader('Content-Type', 'text/javascript; charset=utf-8')
            response.end(code)
          },
          (error: unknown) => next(error),
        )
      })
    },
    async generateBundle() {
      for (const name of files) this.emitFile({ type: 'asset', fileName: `frame/${name}.js`, source: await get(name) })
    },
  }
}
