// Memory's prompts, as Settings lists them and the user edits them. The ids are saved with the user's edits: never change
// one.
import type { Extension } from '@kothar/extension-api'
import { COMPACTOR_INSTRUCTIONS } from './compactor.ts'
import { LEARN_INSTRUCTIONS, LEARNED_RULE } from './learned-prompts.ts'
import { FOLD_INSTRUCTIONS, ROLLING_INSTRUCTIONS, ROLLING_ZOOM_INSTRUCTIONS } from './rolling.ts'
import { SEARCH_INSTRUCTIONS } from './search.ts'
import { MEMORY_INSTRUCTIONS, ZOOM_INSTRUCTIONS } from './tree.ts'

export const PARENT_ZOOM_INSTRUCTIONS = "zoom and date read your parent chat's memory, as it was when it started you, with parent: true."

// Its prompts (Settings → Memory → Prompts).
export const PROMPTS = [
  { id: 'rolling', label: 'How to read the memory (Rolling summary)', text: ROLLING_INSTRUCTIONS, where: 'instructions' },
  { id: 'rolling-zoom', label: 'How to zoom (Rolling summary)', text: ROLLING_ZOOM_INSTRUCTIONS, where: 'instructions' },
  { id: 'tree', label: 'How to read the memory (Summary tree)', text: MEMORY_INSTRUCTIONS, where: 'instructions' },
  { id: 'tree-zoom', label: 'How to zoom (Summary tree)', text: ZOOM_INSTRUCTIONS, where: 'instructions' },
  { id: 'search', label: 'How to search', text: SEARCH_INSTRUCTIONS, where: 'instructions' },
  { id: 'parent-zoom', label: 'Reading the memory of the chat that started it (subagents)', text: PARENT_ZOOM_INSTRUCTIONS, where: 'instructions' },
  { id: 'learned-pin', label: 'When to note (Learned)', text: LEARN_INSTRUCTIONS, where: 'instructions' },
  {
    id: 'learned-notice',
    label: 'What counts as a rule',
    text: LEARNED_RULE,
    where: 'background',
    setting: 'learnedNotice',
    description:
      'Sent after each turn, with the kinds ticked above, to the model that writes memory summaries (a small one, such ' +
      'as Claude Haiku). Your edit is used from the next turn.',
  },
  {
    id: 'summarizer-rolling',
    label: 'The summarizer’s instructions (Rolling summary)',
    text: FOLD_INSTRUCTIONS,
    where: 'background',
    description: 'Sent to the model that folds new messages into the summary, outside the chat’s turn.',
  },
  {
    id: 'summarizer-tree',
    label: 'The summarizer’s instructions (Summary tree)',
    text: COMPACTOR_INSTRUCTIONS,
    where: 'background',
    description: 'Sent to the model that writes the summary lines, outside the chat’s turn.',
  },
] as const satisfies Extension['prompts']
export type PromptId = (typeof PROMPTS)[number]['id']

/** One of Memory's prompts as the user left it in Settings (host.prompt), else its default, as with a test's host. */
export const promptOf = (host: { prompt?: (id: string) => string }, id: PromptId): string =>
  typeof host.prompt === 'function' ? host.prompt(id) : PROMPTS.find((prompt) => prompt.id === id)!.text
