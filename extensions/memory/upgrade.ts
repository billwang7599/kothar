// Memory's one-off upgrades (Extension.upgrades), offered in its tab and on its Settings page and run when the user
// clicks Update.
//
// 1: Learned lists from before topics existed get Tidy once, with no preview to keep: rules with no topic are sorted into
// topics, repeats merged, and rules the user's own instructions already say are taken out. The list as it was goes to
// UPGRADE_BACKUP_FILE first, and Undo puts it back. It runs on the summaries model, as Tidy does.
import type { CompletionRequest, ExtensionContext, ExtensionStorage, ExtensionUpgrade } from '@kothar/extension-api'
import { agentLines, changeState, LEARNED_FILE, linesText, ownChars, readLines, saidIn } from './learned.ts'
import { keepTidy, runTidy, writeTidy } from './learned-tidy.ts'

export const UPGRADE_BACKUP_FILE = 'learned-items.before-update.md'

export type LearnedUpgradeDeps = {
  /** The space's Learned files, moved in from older layouts first. */
  storage(context: ExtensionContext, spaceId: string): ExtensionStorage
  complete(context: ExtensionContext, request: CompletionRequest): Promise<string>
  /** The user's own instructions (globalText), '' for none. */
  global(context: ExtensionContext): string
  /** The space's Learned changed: its tab draws again. */
  changed(context: ExtensionContext, spaceId: string): void
}

/** Whether the list has rules from before topics, or rules the user's instructions already say. */
export function learnedNeedsTidy(storage: ExtensionStorage, global: string): boolean {
  const own = agentLines(readLines(storage))
  return own.some((line) => !line.topic) || (!!global && own.some((line) => saidIn(global, line.text)))
}

export function learnedUpgrade(deps: LearnedUpgradeDeps): ExtensionUpgrade {
  return {
    version: 1,
    title: 'Sort Learned rules into topics',
    done: 'Learned rules sorted into topics',
    per: 'space',
    pending({ spaceId }, context) {
      if (spaceId === undefined) return false
      try {
        return learnedNeedsTidy(deps.storage(context, spaceId), deps.global(context))
      } catch {
        // A space whose files can't be read has nothing to sort.
        return false
      }
    },
    // Kothar says which space it's on; a topic count per space would jump about.
    async run({ spaceId }, context) {
      if (spaceId === undefined) return { changed: false }
      const storage = deps.storage(context, spaceId)
      const global = deps.global(context)
      if (!learnedNeedsTidy(storage, global)) return { changed: false }
      const before = agentLines(readLines(storage))
      const result = await runTidy(before, {
        complete: (request) => deps.complete(context, request),
        chatId: spaceId,
        global,
      })
      // A call that failed would leave its rules unsorted: nothing is written, and the update is tried again.
      if (result.failed) throw new Error(result.failed === 1 ? 'A model call failed' : `${result.failed} model calls failed`)
      if (linesText(result.lines) === linesText(before) && !result.removed.length) return { changed: false }
      // The list as it is after the calls: a rule removed meanwhile, say with its message, isn't kept for Undo.
      const text = storage.read(LEARNED_FILE)
      if (text !== undefined) storage.write(UPGRADE_BACKUP_FILE, text)
      writeTidy(storage, before, result.lines, 0, context.host.now().toISOString(), result.removed)
      keepTidy(storage)
      deps.changed(context, spaceId)
      return { changed: true }
    },
    undo({ spaceId }, context) {
      if (spaceId === undefined) return
      const storage = deps.storage(context, spaceId)
      const text = storage.read(UPGRADE_BACKUP_FILE)
      if (text === undefined) throw new Error('The list from before the update is gone, so it can’t be put back')
      storage.write(LEARNED_FILE, text)
      // Tidy isn't offered again for the list it just put back.
      const tidied = ownChars(agentLines(readLines(storage)))
      changeState(storage, (state) => ({ ...state, tidied }))
      deps.changed(context, spaceId)
    },
  }
}
