// What Kothar's window and the page kit (kit.ts) agree on for a themed page's tokens: the key of the message that
// carries them, the id of the style element that holds them, and how long they can be.
export const STYLE_KEY = 'kotharStyle'
export const TOKENS_ID = 'kothar-tokens'
// Far more than any theme's tokens; a longer message isn't one of Kothar's.
export const STYLE_CHARS = 8000

/** The tokens the window sent, as the text of the tokens style, or undefined if the message isn't one. */
export function tokensOf(data: unknown): string | undefined {
  const text = (data as Record<string, unknown> | null)?.[STYLE_KEY]
  return typeof text === 'string' && text.length <= STYLE_CHARS && !text.includes('<') ? text : undefined
}
