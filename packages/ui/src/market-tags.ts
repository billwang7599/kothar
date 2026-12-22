// An extension's uses as tags (its words, and its sentence as the tooltip), shared by the Marketplace's cards and the
// confirms that turn an extension on from anywhere. Kept apart from market-item.tsx so those confirms don't load the cards.
import type { ExtensionUse } from '@kothar/extension-api'
import { EXTENSION_USE_TAGS, EXTENSION_USES } from '@kothar/core/shared'
import type { Tag } from './controls.tsx'

// The riskiest uses, which act as the user: their tags are amber. The rest (running programs, the network, files) every
// community extension could do anyway, which the trust line says once, so they stay muted.
export const REACHING: readonly string[] = ['permissions', 'sendMessages', 'reviewSubagents', 'accounts', 'browser']

/**
 * A use as its tag: its short words and, as the tooltip, its sentence. A use this Kothar doesn't know yet (a newer
 * extension's) still reads as words ("someNewThing" → "Some new thing"), never as its id.
 */
export function useTag(use: string): Tag {
  if (Object.hasOwn(EXTENSION_USE_TAGS, use)) {
    const known = use as ExtensionUse
    return { label: EXTENSION_USE_TAGS[known], hint: EXTENSION_USES[known], ...(REACHING.includes(use) && { warning: true }) }
  }
  const words = use.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[\s_.:/-]+/g, ' ').trim().toLowerCase()
  return { label: words ? words[0]!.toUpperCase() + words.slice(1) : 'Something new', hint: 'A use this version of Kothar doesn’t know yet' }
}

export const usesTags = (uses: readonly string[]) => uses.map(useTag)

/**
 * The tag an extension that keeps running while it's on gets after its uses (ExtensionManifest.background). Every other
 * extension stops a minute after its last use and starts again when needed, so this is the one that costs something
 * with nothing on screen. Muted like most uses: running isn't acting as the user.
 */
export const BACKGROUND_TAG: Tag = { label: 'Runs in background', hint: 'Kothar keeps it going while it’s on, even with nothing open' }

/** An extension's tags: its uses, then Runs in background when it does. */
export const extensionTags = (item: { uses?: readonly string[]; background?: boolean }) => [...usesTags(item.uses ?? []), ...(item.background ? [BACKGROUND_TAG] : [])]

/** What a confirm's or a page's tags are named, for a screen reader: "What Git asks for". */
export const asksFor = (name: string) => `What ${name} asks for`
