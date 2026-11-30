// Sandboxed pages (an artifact, an extension's HTML) are drawn from srcdoc, so their frame's URL is about:srcdoc.

/** True when a frame now showing a srcdoc page would navigate to anything but that page again (a reload, a #fragment). */
export function leavesSrcdoc(from: string | undefined, to: string) {
  return from?.startsWith('about:srcdoc') === true && !to.startsWith('about:srcdoc')
}
