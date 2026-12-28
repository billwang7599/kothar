/** The key a frame's error message carries to Kothar's window (frameErrorOf reads it). */
export const FRAME_ERROR_KEY = 'kotharFrameError'

/**
 * What was thrown, as text a person can read. Anything can be thrown: Mermaid throws plain objects with a message, and
 * String() makes "[object Object]" of those.
 */
function errorText(error: unknown): string {
  if (typeof error !== 'object' || error === null) return error === undefined || error === null || error === '' ? UNSAID : String(error)
  const { stack, message } = error as { stack?: unknown; message?: unknown }
  if (error instanceof Error) return error.stack || `${error.name}: ${error.message}`
  for (const said of [stack, message]) if (typeof said === 'string' && said.trim()) return said
  try {
    const json = JSON.stringify(error)
    return json && json !== '{}' ? json : UNSAID
  } catch {
    // It holds itself, or can't be read.
    return UNSAID
  }
}
const UNSAID = 'something failed without saying what'

/**
 * Sends an error straight to Kothar's window. Kothar's frame scripts come from another origin than the page, so an
 * error thrown out of them reaches the page's reporter only as "Script error."; they catch it and post it here instead.
 */
export function postFrameError(error: unknown) {
  try {
    parent.postMessage({ [FRAME_ERROR_KEY]: errorText(error) }, '*')
  } catch {
    // A window that's gone has no one to tell.
  }
}
