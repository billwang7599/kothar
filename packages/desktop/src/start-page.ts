// What the window holds while the core starts: the intro's dots, gathering into a ring that turns until the app is ready,
// on the colour and in the accent the window had last. The page is given up for the UI's own, which draws the same ring
// from the same clock and carries on (packages/ui/src/intro-ring.ts), so waiting and the intro are one animation. Drawn
// by the page itself, as opening the chats can hold this process.
import type { IpcMain, IpcMainEvent } from 'electron'
import { drawRing, RING } from '../../ui/src/intro-ring.ts'
import type { Accents, Appearance } from './appearance.ts'

export function startPageUrl({ vibrancy, background, accents }: Pick<Appearance, 'vibrancy' | 'background'> & { accents: Accents }, dark: boolean) {
  const page = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>Kothar</title>
<style>
  html { height: 100%; background: ${vibrancy ? 'transparent' : background}; cursor: default; user-select: none }
  body { margin: 0; overflow: hidden }
  canvas { position: fixed; inset: 0; width: 100%; height: 100% }
  p { position: absolute; width: 1px; height: 1px; margin: 0; overflow: hidden; clip-path: inset(50%) }
</style>
<canvas aria-hidden="true"></canvas>
<p role="status">Opening Kothar…</p>
<script>
  // From its first frame: a window not on screen yet has none, and the dots would set off unseen.
  requestAnimationFrame(() => {
    const start = performance.timeOrigin + performance.now()
    window.kothar?.ringStarted(start)
    ;(${drawRing})(document.querySelector('canvas'), ${JSON.stringify(RING)}, { start, colour: '${accents[dark ? 'dark' : 'light']}', still: matchMedia('(prefers-reduced-motion: reduce)').matches })
  })
</script>`
  return `data:text/html;charset=utf-8,${encodeURIComponent(page)}`
}

/** Tells the UI's page when the start page's ring began. Once: a page the window opens later starts a ring of its own. */
export function passOnRing(ipc: Pick<IpcMain, 'on'>) {
  let start: number | undefined
  ipc.on('ring-started', (_event: IpcMainEvent, at: unknown) => {
    if (typeof at === 'number' && Number.isFinite(at)) start = at
  })
  ipc.on('ring-start', (event: IpcMainEvent) => {
    event.returnValue = start
    start = undefined
  })
}
