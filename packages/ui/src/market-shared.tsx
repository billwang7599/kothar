// What the rest of the window needs from the Marketplace without its code: the turn-on and uninstall confirms, an
// extension's status line and tags, and opening the Marketplace on one entry. marketplace.tsx itself loads late
// (marketplace-dialog.tsx); everything here is small and drawn at launch (Home's suggested extensions, a transcript's
// links) or by Settings.
import type { ExtensionUse } from '@kothar/extension-api'
import { type Asks, asksBeyond, asksOf } from '@kothar/core/extension-asks'
import { FROZE_KOTHAR, type CatalogKind, type ClientMessage, type ExtensionInfo } from '@kothar/core/shared'
import { confirm, Tags, type ConfirmRequest } from './controls.tsx'
import { asksFor, BACKGROUND_TAG, extensionTags, useTag } from './market-tags.ts'
import { runShortcut } from './shortcuts.ts'

/** Where an offered extension comes from, and that it runs code: the first line of its install question. */
export const fromRepo = (repo: string) =>
  `From github.com/${repo}. Like every community extension, it runs code on your computer with your permissions.`

/** The tags of an install question: what's asked for, under label for a screen reader. */
export function asksPart(label: string, asks: Asks): Pick<ConfirmRequest, 'tags'> {
  const items = extensionTags(asks)
  return items.length ? { tags: { label, items } } : {}
}

// The Marketplace has no All: it's split by category, and a search looks through every one of them.
export type MarketKindFilter = CatalogKind

/**
 * A Marketplace failure (the list, an install or an update) in plain words, never an exception (DESIGN.md → Never an
 * exception message). The core's network failures read "Couldn't reach <what>: <reason>" (market-source.ts), the reason
 * being Node's own words: those say what to do, from whether the computer says it's online. Any other reason (GitHub's
 * hourly limit, say) is already a sentence and stays. Only the list shows the raw reason, under Details
 * (CatalogFailed). Kept small: it's in launch code, through the moved-out notice and Home's suggestions.
 */
export function marketFailure(error: string, online: boolean) {
  return !error.startsWith("Couldn't reach ")
    ? error
    : !online
      ? "You're offline. Try again once you're back online."
      : error.endsWith(': it took too long')
        ? 'The Marketplace took too long. Try again.'
        : "Couldn't reach the Marketplace. Check your connection and try again."
}

/**
 * What Uninstall asks: what goes and what stays. Nothing installed can be put back without installing it again. An
 * extension's own data stays, all of it: its settings, its folder (host.storage), its files in each space
 * (host.chatStorage) and its chats. Only community/<id>, the code, is deleted.
 */
export function uninstallQuestion({ kind, name, local, inUse }: { kind: CatalogKind; name: string; local?: boolean; inUse?: boolean }) {
  const body =
    kind === 'extension'
      ? `Everything you made with it stays, and so do its settings. Only the extension goes, with its panels, tools and commands. Install it ${local ? 'from its folder ' : ''}again to get them back.`
      : kind === 'tool'
        ? 'Chats stop getting its tools from their next message. Its settings and saved keys are deleted.'
        : kind === 'skill'
          ? 'Agents stop seeing it. Its folder and everything in it are deleted.'
          : `${inUse ? 'It’s the theme in use, so the window goes back to Default. ' : ''}Only Kothar's copy of it is deleted. ${local ? 'You can install it from its folder again.' : 'You can install it again.'}`
  return { text: `Uninstall ${name}?`, body, ok: 'Uninstall', danger: true }
}

// What a community extension says it uses through the extension API, as tags; the ones reaching past Kothar in amber.
// background: it keeps running while it's on, its tag after the uses.
export function UsesList({ name, uses, background }: { name: string; uses: readonly ExtensionUse[]; background?: boolean }) {
  if (!uses.length && !background) return <span className="text-sm text-muted">Asks for nothing through the extension API</span>
  return <Tags label={asksFor(name)} tags={extensionTags({ uses: [...uses], ...(background && { background: true }) })} />
}

/** What a status says of one that's on and only a restart can start. */
export const STARTS_LATER = 'Starts when Kothar restarts.'

/** The same in a confirm that turns one on: only one with chats of its own waits, as those open with Kothar. */
export const startsLater = (uses: readonly ExtensionUse[] | undefined) => (uses?.includes('chats') ? STARTS_LATER : undefined)

// communityExtensions: the master switch; an extension runs only while it and the extension's own switch are on.
export function extensionStatus(info: ExtensionInfo | undefined, communityExtensions: boolean) {
  if (!info?.community) return undefined
  const { version, running, held, froze, switching } = info.community
  const why = [froze && FROZE_KOTHAR, held].filter(Boolean).join(', and ')
  if (!info.enabled && why) return `Off: ${why}. Turn it on again to run ${version}.`
  if (!info.enabled) return 'Off.'
  if (!communityExtensions) return 'Off while community extensions are off.'
  if (switching?.waitsFor) return `Running ${running}. Updates to ${version} when ${switching.waitsFor}.`
  if (switching) return running && running !== version ? 'Updating…' : 'Starting…'
  if (info.loadError) return undefined
  if (!running) return STARTS_LATER
  if (running !== version) return `Running ${running}. Restart Kothar to run ${version}.`
  return undefined
}

// What changed since the version the user last turned on, for the popup that turns it on again: a few words, and the
// uses it adds (its tags get a dot). Undefined when nothing it says changed (the same version, asking for the same) or it
// was never on.
export function changesSinceApproved(info: ExtensionInfo): { text: string; added: ExtensionUse[]; backgroundAdded?: true } | undefined {
  const { version, uses, approved, repo, tag, held, background } = info.community ?? {}
  if (!approved || !version || !uses) return undefined
  // Runs in background counts as an ask here: the version turned on didn't say so, this one does.
  const { added, background: backgroundAdded } = asksBeyond({ uses, background }, approved)
  const { added: dropped, background: backgroundDropped } = asksBeyond(approved, { uses, background })
  const asksTheSame = !added.length && !backgroundAdded && !dropped.length && !backgroundDropped
  // A folder installed again, or a release replaced, can ask for more under the version number it had.
  if (approved.version === version && !held && asksTheSame) return undefined
  const lines = [
    approved.version === version
      ? `Its files changed since you turned on ${version}.`
      : `Changed since you turned it on: ${approved.version} → ${version}.`,
  ]
  const addedWords = [...added.map((use) => useTag(use).label), ...(backgroundAdded ? [BACKGROUND_TAG.label] : [])]
  const droppedWords = [...dropped.map((use) => useTag(use).label), ...(backgroundDropped ? [BACKGROUND_TAG.label] : [])]
  if (addedWords.length) lines.push(`It now also asks for ${listWords(addedWords)} (marked with a dot).`)
  if (droppedWords.length) lines.push(`It no longer asks for ${listWords(droppedWords)}.`)
  if (asksTheSame) lines.push('It asks for the same as before.')
  if (repo && approved.tag && tag && approved.tag !== tag) {
    const compare = `${encodeURIComponent(approved.tag)}...${encodeURIComponent(tag)}`
    lines.push(`Read the changes:\nhttps://github.com/${repo}/compare/${compare}`)
  }
  return { text: lines.join('\n\n'), added, ...(backgroundAdded && { backgroundAdded: true as const }) }
}

// "Network", "Network and Panels", "Network, Panels and Commands", by their tags' words.
export const listWords = (words: readonly string[]) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`)

export const EXTENSION_WARNING =
  'A community extension runs code on your computer with your permissions. Kothar holds it to what it lists, but it could ' +
  'still read your files or reach the network on its own. Turn on only extensions you trust.'

/**
 * The one confirm that turns a community extension on, from the Marketplace or its switch in Settings: where it's from,
 * what it says it uses (as tags), whether it froze Kothar and what changed, and, while community extensions are off, that it turns them on too.
 */
export function turnOnQuestion(info: ExtensionInfo, communityExtensions: boolean): ConfirmRequest {
  const { version, uses, repo, path, background } = info.community!
  const changes = changesSinceApproved(info)
  const body = [
    `From ${repo ? `github.com/${repo}` : (path ?? 'a folder on this computer')}. It runs code on your computer with your permissions.`,
    info.community!.froze && 'It froze Kothar last time it started, and may again.',
    changes?.text,
  ]
  const after = [
    uses.length ? undefined : 'It asks for nothing through the extension API.',
    'Kothar runs exactly these files. An update runs only once you confirm it.',
    communityExtensions
      ? undefined
      : "Community extensions are off, so this turns them on too. Kothar doesn't review community extensions, and " +
        'each one still stays off until you turn it on.',
    // One turned off and on again in the same run is still loaded, so it starts at once.
    info.community!.running === version ? undefined : startsLater(uses),
  ]
  const tags = [
    ...uses.map((use) => ({ ...useTag(use), ...(changes?.added.includes(use) && { added: true }) })),
    // Last, as it isn't an ask of the extension API; a dot when the version turned on before didn't say so.
    ...(background ? [{ ...BACKGROUND_TAG, ...(changes?.backgroundAdded && { added: true }) }] : []),
  ]
  return {
    text: `Turn on ${info.name} ${version}?`,
    body: body.filter(Boolean).join('\n\n'),
    ...(tags.length > 0 && { tags: { label: asksFor(info.name), items: tags } }),
    after: after.filter(Boolean).join('\n\n'),
    ok: 'Turn on',
  }
}

/** Asks with turnOnQuestion, then turns on what's off: community extensions, and the extension itself. */
export async function turnOnExtension(info: ExtensionInfo, communityExtensions: boolean, send: (m: ClientMessage) => void) {
  if (!(await confirm(turnOnQuestion(info, communityExtensions)))) return false
  if (!communityExtensions) send({ type: 'communityExtensions.setEnabled', enabled: true })
  if (!info.enabled) send({ type: 'extension.setEnabled', extensionId: info.id, enabled: true, asks: asksOf(info.community!) })
  return true
}

// An entry the Marketplace opens on, set by showInMarketplace and read as it opens; dropped once it closes.
let nextPick: { kind: MarketKindFilter; id: string } | undefined

/** The entry showInMarketplace asked for, read as the Marketplace opens. */
export const askedPick = () => nextPick

/** Forgets it once the Marketplace closes. */
export function clearAskedPick() {
  nextPick = undefined
}

/** Opens the Marketplace on one entry (Home's suggested extensions), picked in its category, as ⌘⇧X opens it. */
export function showInMarketplace(kind: MarketKindFilter, id: string) {
  nextPick = { kind, id }
  runShortcut('marketplace')
}
