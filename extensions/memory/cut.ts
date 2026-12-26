// Where Memory cuts text: always here, so no cut leaves half a character. An emoji is two units in a string, and half of
// one is broken text by the time an engine reads it.

/** The nearest place to cut text at or before `at` that doesn't split a character. */
export const cutAt = (text: string, at: number) =>
  /[\uDC00-\uDFFF]/.test(text.charAt(at)) && /[\uD800-\uDBFF]/.test(text.charAt(at - 1)) ? at - 1 : at

/** The start of text: at most maxChars. */
export const headOf = (text: string, maxChars: number) => text.slice(0, cutAt(text, maxChars))

/** The end of text: about maxChars (one more, rather than half a character). */
export const endOf = (text: string, maxChars: number) => text.slice(cutAt(text, Math.max(0, text.length - maxChars)))
