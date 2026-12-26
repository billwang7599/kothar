// How a plan's steps are drawn: on its card, in its popup and in Choose steps. A step is Markdown, so its code reads as
// code and its second line starts under its first word, not under its number.
import type { ExtensionView } from '@kothar/extension-api'

type Step = { text: string; note?: string }

// What's kept as written (code, web addresses), or one character Markdown would read as formatting.
const KEPT_OR_MARK = /(?<!`)(`+)(?!`)(?:.*?[^`])\1(?!`)|https?:\/\/\S+|[\\*_[\]<>~$&`]/g

/**
 * A step's words as Markdown that draws only its `code`: everything else shows as the agent wrote it. Read as Markdown,
 * "src/*.ts and test/*.ts" lost its stars and turned half the step italic, in the text the user approves.
 */
export const stepMarkdown = (text: string) =>
  text.replace(KEPT_OR_MARK, (found) => (found.length > 1 ? found : `\\${found}`)).replace(/^[#+-]/, '\\$&')

/** A title without its code marks, for where only plain words can be drawn: a heading, a row. */
export const withoutCodeMarks = (text: string) => text.replace(/(?<!`)(`+)(?!`)(.*?[^`])\1(?!`)/g, '$2')

// A list of one, numbered as the step is. Its note is a second line of the same item, in italics, so it starts under the
// step and has the row's width, however narrow the card.
const item = ({ text, note }: Step, i: number) =>
  `${i + 1}. ${stepMarkdown(text)}${note?.trim() ? `\\\n   *${stepMarkdown(note.trim().replace(/\s*\n\s*/g, ' '))}*` : ''}`

/** The steps as one numbered list, while there's nothing to say about each. */
export const stepList = (steps: Step[]): ExtensionView => ({ type: 'markdown', text: steps.map(item).join('\n') })

/** The steps one to a row, each with something at the row's end: its status, or its switch in Choose steps. */
export const stepRows = (steps: Step[], end: (i: number) => ExtensionView[]): ExtensionView => ({
  type: 'stack',
  children: steps.map((step, i) => ({ type: 'row', justify: 'between', children: [{ type: 'markdown', text: item(step, i) }, ...end(i)] })),
})
