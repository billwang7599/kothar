// The window's token for the core, handed to its page on request (preload.cjs) instead of riding the page's URL into
// sessionStorage: Chromium writes session storage to disk (<userData>/Session Storage), where any program the user
// runs, a sandboxed agent included, could read it and drive the core with a forged Origin. Only the window's own page,
// at the core's own origin, gets it; a frame inside the page or any other page gets nothing.

type Frame = { url: string; parent: unknown } | null | undefined

export function tokenForRequest(
  request: { sender: { id: number }; senderFrame: Frame },
  own: { window: { id: number }; uiUrl: string; token: string },
): string {
  const frame = request.senderFrame
  if (request.sender.id !== own.window.id || !frame || frame.parent) return ''
  let origin: string
  try {
    origin = new URL(frame.url).origin
  } catch {
    return ''
  }
  return origin === new URL(own.uiUrl).origin ? own.token : ''
}
