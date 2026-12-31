/**
 * Kothar's page kit, served as /frame/kothar.js and loaded first in every themed custom page (an html view with theme),
 * so a plain page already looks like Kothar: its fonts (bundled as data: URLs, which the frame's policy allows, so
 * nothing loads from the network), its base styles and ready-made pieces (kit-css.ts), and its theme's tokens kept in
 * step with the app.
 *
 * The tokens are --k-* custom properties in the page's <style id="kothar-tokens">, written into the page when it's
 * made (html-frame.tsx). When the user changes theme, scheme or font, Kothar's window posts the new ones
 * ({ kotharStyle: css }) and this swaps them in, so the page never reloads. Only a message from the window that holds
 * the frame counts, and only as the text of that one style element.
 */
import { KIT_CSS } from './kit-css.ts'
import { tokensOf, TOKENS_ID } from './kit-tokens.ts'
import { showScrollbarsOnScroll } from '../scrollbars.ts'

// The fonts' @font-face rules, written in when the kit is built (frame-libraries.ts).
declare const __KOTHAR_FONTS__: string

const style = document.createElement('style')
style.id = 'kothar-kit'
style.textContent = `${typeof __KOTHAR_FONTS__ === 'string' ? __KOTHAR_FONTS__ : ''}\n${KIT_CSS}`
document.head.append(style)
showScrollbarsOnScroll()

addEventListener('message', (e) => {
  if (e.source !== parent) return
  const css = tokensOf(e.data)
  if (css === undefined) return
  let tokens = document.getElementById(TOKENS_ID)
  if (!tokens) {
    tokens = document.createElement('style')
    tokens.id = TOKENS_ID
    document.head.prepend(tokens)
  }
  if (tokens.textContent !== css) tokens.textContent = css
})
