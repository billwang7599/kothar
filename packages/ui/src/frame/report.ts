/** The key a frame's error message carries to Kothar's window (frameErrorOf reads it). */
export const FRAME_ERROR_KEY = 'kotharFrameError'

/**
 * Sends an error straight to Kothar's window. Kothar's frame scripts come from another origin than the page, so an
 * error thrown out of them reaches the page's reporter only as "Script error."; they catch it and post it here instead.
 */
export function postFrameError(error: unknown) {
  const text = error instanceof Error ? error.stack || `${error.name}: ${error.message}` : String(error)
  try {
    parent.postMessage({ [FRAME_ERROR_KEY]: text }, '*')
  } catch {
    // A window that's gone has no one to tell.
  }
}
