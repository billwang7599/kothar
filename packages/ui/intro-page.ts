/**
 * The startup ring in index.html itself (src/intro-ring.ts), so it turns while the app's code is still on its way: between
 * the desktop's start page and the intro, the window would otherwise be blank. Written in as the page is served or built,
 * from the same function the intro draws it with. React's first draw into #root takes its canvas away, and the intro's
 * own is there with the same dots in the same frame.
 *
 * Not on https: a phone may have to pair first, and has its own quiet line (index.html, #boot). Not once this window has
 * played the intro either: a reload goes straight to the app.
 */
import { minify } from 'terser'
import type { Plugin } from 'vite'
import { drawRing, RING } from './src/intro-ring.ts'

// Its colours: the window's and the theme's accent (themes.tsx saves both, light and dark), or Default's on a first launch,
// as the desktop's start page has them (packages/desktop/src/appearance.ts). With no colour of its own the page would
// flash the browser's grey behind the ring until the theme is in, which then takes over from here.
export const introScript = () => `if (location.protocol !== 'https:') try {
  if (sessionStorage.getItem('kothar.intro.played') !== 'true') {
    const pick = localStorage.getItem('kothar.scheme')
    const dark = pick === 'dark' || (pick !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches)
    const colours = (localStorage.getItem('kothar.ring') || '#f4f3ee #0e1016 #2563d9 #8a9dc4').split(' ')
    document.documentElement.style.background = colours[+dark]
    const start = (window.kotharRing = window.kothar?.ringStart?.() ?? performance.timeOrigin + performance.now())
    const canvas = document.createElement('canvas')
    canvas.style = 'position:absolute;inset:0;width:100%;height:100%'
    document.getElementById('root').append(canvas)
    ;(${drawRing})(canvas, ${JSON.stringify(RING)}, {
      start,
      colour: colours[2 + dark],
      still: matchMedia('(prefers-reduced-motion: reduce)').matches,
    })
  }
} catch {}`

export function introPage(): Plugin {
  return {
    name: 'kothar-intro-page',
    async transformIndexHtml() {
      const { code } = await minify(introScript())
      return [
        // The page isn't shown before its ring is there: the last page's stays on screen till then, with no blank between.
        { tag: 'link', attrs: { rel: 'expect', href: '#ring', blocking: 'render' }, injectTo: 'head-prepend' },
        { tag: 'script', children: code!, injectTo: 'body' },
        { tag: 'i', attrs: { id: 'ring', hidden: true }, injectTo: 'body' },
      ]
    },
  }
}
