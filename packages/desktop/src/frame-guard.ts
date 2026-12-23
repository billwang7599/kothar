// Sandboxed pages (an artifact, an extension's HTML) are drawn from srcdoc, so their frame's URL is about:srcdoc.

/** True when a frame now showing a srcdoc page would navigate to anything but that page again (a reload, a #fragment). */
export function leavesSrcdoc(from: string | undefined, to: string) {
  return from?.startsWith('about:srcdoc') === true && !to.startsWith('about:srcdoc')
}

type IpcSender = { sender: unknown; senderFrame: { url: string; parent: unknown } | null }

/**
 * True when an IPC call comes from the app's own window, its main frame, on the window's own origin: not a sandboxed
 * extension page or artifact in a frame, and not a page the window was somehow navigated to.
 */
export function fromAppWindow(event: IpcSender, contents: unknown, origin: string) {
  const frame = event.senderFrame
  if (event.sender !== contents || !frame || frame.parent !== null) return false
  try {
    return new URL(frame.url).origin === origin
  } catch {
    return false
  }
}
