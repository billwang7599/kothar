// Updating what's installed, the same way from the Marketplace's window, Settings and an extension's tab: the one question
// asked first (for one item or many), what's sent once it's answered, and which updates are still under way.
import { asksBeyond } from '@kothar/core/extension-asks'
import type { ClientMessage, ConfirmedUpdate, ExtensionInfo, InstalledItem, MarketKind } from '@kothar/core/shared'
import { confirm, Hint, Tags, type ConfirmRequest, type Tag } from './controls.tsx'
import type { MarketItem } from './market-item.tsx'
import type { Market } from './market-rows.ts'
import { addSent, type Sent, useSent } from './market-sent.ts'
import { listWords, startsLater } from './market-shared.tsx'
import { asksFor, BACKGROUND_TAG, useTag } from './market-tags.ts'
import { savedStore } from './saved-store.ts'
import { marketKey } from './state.ts'

/** Beside Update: GitHub's view of what changed since the installed release, or the release's own page when there's nothing to compare. */
export function SeeChanges({ row }: { row: MarketItem }) {
  const hint = row.notes
    ? `${row.latest}: ${row.notes}`
    : `${row.changes ? `What changed from ${row.installed!.tag} to ${row.latestTag}` : `Release ${row.latestTag}`}, on GitHub. Updates are never reviewed by Kothar.`
  return (
    <Hint text={hint} align="end">
      <ChangesLink row={row} className="px-6 text-sm" />
    </Hint>
  )
}

function ChangesLink({ row, className = '', ...rest }: { row: MarketItem; className?: string }) {
  const href = row.changes ?? `https://github.com/${row.repo}/releases/tag/${encodeURIComponent(row.latestTag ?? '')}`
  return (
    <a {...rest} className={`${className} touch-hit text-accent underline-offset-2 hover:underline`} href={href} target="_blank" rel="noreferrer">
      See changes
    </a>
  )
}

/** "1.0.3 → 1.1.0", kept on one line. */
export const Versions = ({ row }: { row: MarketItem }) => (
  <span className="whitespace-nowrap tabular-nums">
    {row.installed!.version} → {row.latest}
  </span>
)

const infoOf = (row: MarketItem, market: Market): ExtensionInfo | undefined =>
  row.type === 'extension' ? market.extensions?.find((info) => info.id === row.id && info.community) : undefined

// What the new version asks for that the user hasn't said yes to: everything, for one they never turned on.
const newAsks = (row: MarketItem, info: ExtensionInfo | undefined) =>
  asksBeyond({ uses: row.uses ?? [], background: row.background }, info?.community?.approved)

/**
 * Whether the extension is on and can stay on through this update. The core decides for real, from what arrives
 * (coversUpdate in approvals.ts); this is the same rule on what's listed, so the question says what will happen.
 */
const staysOn = (row: MarketItem, info: ExtensionInfo | undefined) =>
  !!info?.enabled && !!info.community?.approved && !!row.main && row.repo === row.installed?.repo

/** What goes with market.install for an update: what the user was shown, for the core to hold it to. */
export function confirmedUpdate(row: MarketItem, market: Market): { confirmed?: ConfirmedUpdate } {
  const info = infoOf(row, market)
  if (!staysOn(row, info)) return {}
  return { confirmed: { tag: row.latestTag!, version: row.latest!, main: row.main, ...newAsks(row, info) } }
}

/**
 * The one confirmation before an update, or Update all: each item with its versions, its changes and what it newly asks
 * for (as tags), then in plain words what stays on and what doesn't.
 */
export function updateQuestion(rows: readonly MarketItem[], market: Market): ConfirmRequest {
  const one = rows.length === 1 ? rows[0]! : undefined
  const extensions = rows.filter((row) => row.type === 'extension')
  const on = extensions.filter((row) => infoOf(row, market)?.enabled)
  const stay = on.filter((row) => staysOn(row, infoOf(row, market)))
  const stop = on.filter((row) => !stay.includes(row)).map((row) => row.name)
  // The core decides for real (canUpdate in extension-swap.ts), from the version that runs and the one that arrives.
  const live = stay.filter((row) => infoOf(row, market)!.community!.updatesLive && !startsLater(row.uses))
  const later = stay.filter((row) => !live.includes(row)).map((row) => row.name)
  const paused = on.length > 0 && !market.communityExtensions
  const after = [
    stay.length > 0 &&
      (one
        ? `${one.name} stays on with ${one.latest}. If any other version arrives, or it asks for more than you see here, it turns off until you turn it on again.`
        : 'Extensions that are on stay on with their new version. If any other version arrives, or one asks for more than you see here, that one turns off until you turn it on again.'),
    !paused && live.length > 0 && (one ? `${one.latest} starts without a restart, once ${one.name} isn’t busy.` : 'New versions start without a restart, once the extension isn’t busy.'),
    !paused && later.length > 0 && (one || !live.length ? `${one ? one.latest : 'Each new version'} starts when Kothar restarts.` : `The new ${later.length === 1 ? 'version' : 'versions'} of ${listWords(later)} ${later.length === 1 ? 'starts' : 'start'} when Kothar restarts.`),
    stop.length > 0 && `${listWords(stop)} ${stop.length === 1 ? 'turns off until you turn it' : 'turn off until you turn them'} on again.`,
    on.length < extensions.length && (one ? `${one.name} stays off.` : 'Extensions that are off stay off.'),
    paused && 'Community extensions are off, so none of them runs until you turn those on.',
    extensions.length > 0 && 'Kothar doesn’t review updates.',
  ]
  return {
    text: one ? `Update ${one.name} to ${one.latest}?` : `Update ${rows.length} items?`,
    body: (
      <ul className="flex flex-col gap-12">
        {rows.map((row) => {
          const info = infoOf(row, market)
          const { added, background } = newAsks(row, info)
          // New since the version turned on; with none to compare with, they're simply what it asks for.
          const isNew = !!info?.community?.approved
          const tags: Tag[] = [...added.map(useTag), ...(background ? [BACKGROUND_TAG] : [])].map((tag) => (isNew ? { ...tag, added: true } : tag))
          return (
            <li key={marketKey(row.type, row.id)} className="flex flex-col gap-4" data-update-item={row.id}>
              <span className="flex flex-wrap items-baseline gap-x-8">
                {!one && <span className="text-text">{row.name}</span>}
                <Versions row={row} />
                <ChangesLink row={row} />
              </span>
              {tags.length > 0 && (
                <>
                  <span>{isNew ? 'Now also asks for' : 'Asks for'}</span>
                  <Tags label={asksFor(row.name)} tags={tags} />
                </>
              )}
            </li>
          )
        })}
      </ul>
    ),
    after: after.filter(Boolean).join('\n\n') || undefined,
    ok: one ? 'Update' : 'Update all',
  }
}

const stampOf = (installed: readonly InstalledItem[] | undefined, key: string) => {
  const item = installed?.find(({ kind, id }) => marketKey(kind, id) === key)
  return item && `${item.version} ${item.updatedAt}`
}

/** One sent now, with this installed: done once its installed files changed. */
function sentNow(key: string, installed: readonly InstalledItem[] | undefined): Sent {
  const was = stampOf(installed, key)
  return {
    wentBy: (answer) => {
      if (answer.type === 'market.installed') return stampOf(answer.items, key) !== was ? 'done' : undefined
      return marketKey(answer.kind, answer.id) === key ? 'failed' : undefined
    },
  }
}

/**
 * Installs and updates sent and not yet answered (market-sent.ts), by marketKey. outcome: how the last one sent from this
 * window went, until the next is sent; losing Kothar forgets them all, as no answer will come.
 */
export function usePending({ installed }: Pick<Market, 'installed'> = {}) {
  const sent = useSent()
  const outcome = (key: string) => sent[key] && (sent[key].went ?? ('pending' as const))
  return {
    pending: Object.fromEntries(Object.keys(sent).filter((key) => outcome(key) === 'pending').map((key) => [key, true])) as Record<string, true>,
    outcome,
    start: (rows: readonly Pick<MarketItem, 'type' | 'id'>[]) =>
      addSent(Object.fromEntries(rows.map((row) => marketKey(row.type, row.id)).map((key) => [key, sentNow(key, installed)]))),
  }
}
export type Pending = ReturnType<typeof usePending>

/** Asks once for these updates, then sends them; whether it went ahead. */
export async function askAndUpdate(rows: readonly MarketItem[], market: Market, updating: Pending, send: (m: ClientMessage) => void) {
  if (!(await confirm(updateQuestion(rows, market)))) return false
  updating.start(rows)
  for (const row of rows) send({ type: 'market.install', kind: row.type as MarketKind, id: row.id, ...confirmedUpdate(row, market) })
  return true
}

/** Not now, by item: the version it was said to, so the next one is offered again. */
export const mutedUpdates = savedStore('kothar.mutedUpdates', (saved) => (saved && typeof saved === 'object' ? (saved as Record<string, string>) : {}))

export function useMutedUpdates() {
  const muted = mutedUpdates.useValue()
  return {
    has: (row: MarketItem) => muted[marketKey(row.type, row.id)] === row.latest,
    add: (row: MarketItem) => mutedUpdates.write({ ...mutedUpdates.get(), [marketKey(row.type, row.id)]: row.latest! }),
  }
}
export type MutedUpdates = ReturnType<typeof useMutedUpdates>
