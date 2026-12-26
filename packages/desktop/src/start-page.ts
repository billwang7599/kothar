// What the window holds while the core starts: nothing but its colour, which the intro then draws on, so a usual start is
// one still surface. A start that takes longer (many chats, an engine slow to answer) says so after 2 s. The wait is the
// page's own (CSS), as opening the chats can hold this process.
import type { Appearance } from './appearance.ts'

const TEXT = { light: '#4a4f5c', dark: '#a9a8a2' }

export function startPageUrl({ vibrancy, background }: Pick<Appearance, 'vibrancy' | 'background'>, dark: boolean) {
  const page = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>Kothar</title>
<style>
  html { height: 100%; background: ${vibrancy ? 'transparent' : background}; cursor: default; user-select: none }
  body { margin: 0; height: 100%; display: grid; place-items: center }
  p { font: 400 15px/1.4 -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: ${TEXT[dark ? 'dark' : 'light']}; animation: in 150ms cubic-bezier(0.2, 0, 0, 1) 2s both }
  @keyframes in { from { opacity: 0 } }
</style>
<p role="status">Opening Kothar…</p>`
  return `data:text/html;charset=utf-8,${encodeURIComponent(page)}`
}
