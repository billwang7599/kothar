/**
 * Kothar's look, handed to themed custom pages (html views with theme): the theme's tokens as --k-* custom properties,
 * read from the app's own root, so a page's colours, fonts, sizes, radii, shadows and motion are always the app's.
 *
 * Each frame gets them twice: written into its page when the page is made (sandboxedDocument), so it's right from its
 * first paint, and posted to it whenever the root's style changes (theme, scheme, font or size in Appearance), which
 * the page kit (frame/kit.ts) swaps in without reloading. The frame is sandboxed, so it can't read the app: it only
 * ever gets this text.
 */
import { THEME_TOKENS } from '@kothar/core/shared'
import { ELEVATION, THEMES } from './themes.tsx'
import { STYLE_KEY, TOKENS_ID } from './frame/kit-tokens.ts'

// The app's tokens a page gets, beyond the palette, each with its value in styles.css's :root, used where the browser
// can't say (tests). --k-font is the app's --sans.
export const PAGE_DEFAULTS: Record<string, string> = {
  sans: "'Archivo Variable', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
  mono: "'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
  'text-xs': '11px',
  'text-sm': '12px',
  'text-ui': '13px',
  'text-body': '13px',
  'radius-sm': '2px',
  radius: '3px',
  'radius-lg': '4px',
  'radius-xl': '6px',
  control: '28px',
  ease: 'cubic-bezier(0.16, 1, 0.3, 1)',
  fast: '150ms',
  base: '220ms',
}

// Set on the root only when the user picks them (Appearance), so styles.css has no value for them: --weight, the body
// text's weight, which the kit's heavier weights keep their distance from.
const OPTIONAL: Record<string, string> = { weight: '400' }

const SHADOWS = Object.keys(ELEVATION.dark).map((level) => `shadow-${level}`)
const FALLBACK: Record<string, string> = {
  ...THEMES.default.dark,
  ...Object.fromEntries(Object.entries(ELEVATION.dark).map(([level, shadow]) => [`shadow-${level}`, shadow])),
  ...PAGE_DEFAULTS,
  ...OPTIONAL,
}
const NAMES = [...THEME_TOKENS, ...SHADOWS, ...Object.keys(PAGE_DEFAULTS), ...Object.keys(OPTIONAL)]
// What the page calls it: the app's --sans is the page's --k-font.
const pageName = (name: string) => `--k-${name === 'sans' ? 'font' : name}`
// A value that could end the style element or the rule isn't one of Kothar's.
const SAFE = /^[^<>{};]+$/

/** The page's tokens, as one :root rule: the app's current values, read from its root element. */
export function pageTokens(root: HTMLElement = document.documentElement) {
  const computed = getComputedStyle(root)
  const values = NAMES.map((name) => {
    const value = (root.style.getPropertyValue(`--${name}`) || computed.getPropertyValue(`--${name}`) || FALLBACK[name] || '').trim()
    return SAFE.test(value) ? `${pageName(name)}: ${value};` : ''
  })
  // The scheme Kothar shows (themes.tsx), as the page's own: Chromium matches a frame's prefers-color-scheme to the
  // computer, not to the frame element, so without this light-dark() in the page (the kit's --k-elevated) followed the
  // computer in a browser tab (DESIGN.md → Light and dark).
  const scheme = root.getAttribute('data-scheme')
  if (scheme === 'light' || scheme === 'dark') values.push(`color-scheme: ${scheme};`)
  return `:root { ${values.filter(Boolean).join(' ')} }`
}

/** The tokens' style element, for the head of a page as it's made; the kit replaces its text as they change. */
export const tokensStyle = (css: string) => `<style id="${TOKENS_ID}">${css.replace(/</g, '')}</style>`

/** Sends a frame's page the current tokens. */
export function postTokens(frame: HTMLIFrameElement, css = pageTokens()) {
  try {
    frame.contentWindow?.postMessage({ [STYLE_KEY]: css }, '*')
  } catch {
    // A frame that's gone has no page to tell.
  }
}

// The themed frames on screen, and one watch on the root's style while there are any.
const frames = new Set<HTMLIFrameElement>()
let watch: MutationObserver | undefined
let sent = ''

function changed() {
  const css = pageTokens()
  if (css === sent) return
  sent = css
  for (const frame of frames) postTokens(frame, css)
}

/**
 * Keeps a themed frame's page in step with the app's look: whenever the root's style changes, its page gets the new
 * tokens. Returns the cleanup, for a ref callback.
 */
export function followLook(frame: HTMLIFrameElement) {
  frames.add(frame)
  if (!watch) {
    sent = pageTokens()
    watch = new MutationObserver(changed)
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class', 'data-glass', 'data-scheme'] })
  }
  return () => {
    frames.delete(frame)
    if (frames.size || !watch) return
    watch.disconnect()
    watch = undefined
  }
}
