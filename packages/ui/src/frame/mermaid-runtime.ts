/**
 * Runs after Mermaid in /frame/mermaid.js (the html view's libraries: ['mermaid']): draws every .mermaid element as a
 * diagram, in the light or dark scheme the frame is in, with Mermaid's strict security (no HTML in labels, no clicks
 * that run scripts). A diagram that doesn't parse shows Mermaid's error and is reported as the page's error.
 */
import { postFrameError } from './report.ts'

type Mermaid = {
  initialize(config: Record<string, unknown>): void
  run(options: { querySelector: string }): Promise<void>
}

const mermaid = (globalThis as unknown as { mermaid: Mermaid }).mermaid
// The scheme Kothar's tokens give the page's root (page-style.ts); prefers-color-scheme in a frame is the computer's.
const set = getComputedStyle(document.documentElement).colorScheme
const dark = set === 'dark' || (set !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches)
mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: dark ? 'dark' : 'default', fontFamily: 'system-ui, sans-serif' })
const draw = () => mermaid.run({ querySelector: '.mermaid' }).catch((error: unknown) => postFrameError(error))
if (document.readyState === 'loading') addEventListener('DOMContentLoaded', draw)
else void draw()
