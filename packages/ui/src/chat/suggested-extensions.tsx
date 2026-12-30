// A few community extensions to start with (SUGGESTED_EXTENSIONS, shipped with Kothar), so a new user learns that the
// Marketplace exists and what lives there. Showing them reads nothing from the network.
// Setup's Pick your AI shows them as a group (SuggestedExtensions, `folded`): the master switch for community
// extensions, then, once it's on, each suggestion with its own switch, which asks once and then installs it from the
// Marketplace and turns it on (the core's market.installSuggested), or turns it off. What the user did there is
// remembered (setup-parts.tsx), so Home doesn't ask again.
// Home's first welcome shows them as one quiet line (SuggestedLine): each name opens the Marketplace on its entry, where
// Install asks once and turns it on. A panel of switches made the first screen louder than the message box.
import { useState } from 'react'
import { AnimatePresence, m } from 'motion/react'
import type { Asks } from '@kothar/core/extension-asks'
import { SUGGESTED_EXTENSIONS, type ClientMessage, type ExtensionInfo } from '@kothar/core/shared'
import { confirm, ErrorText, GROUP, Hint, MOTION, SPRING, Switch, type ConfirmRequest } from '../controls.tsx'
import { lookUpOffers } from '../market-lookup.ts'
import { asksFor } from '../market-tags.ts'
import { asksPart, extensionStatus, fromRepo, marketFailure, showInMarketplace, turnOnExtension } from '../market-shared.tsx'
import { setCommunityExtensions } from '../settings/community.tsx'
import { WithMore } from '../settings/rows.tsx'
import { formatBinding, useBindings } from '../shortcuts.ts'
import { marketKey } from '../state.ts'
import { STACK_FILL } from '../shared-classes.ts'
import { Text } from '../text-row.tsx'

type Suggested = (typeof SUGGESTED_EXTENSIONS)[number]

export type SuggestedExtensionsProps = {
  extensions: readonly ExtensionInfo[]
  /** The master switch: a community extension runs only while it and its own switch are on. */
  communityExtensions: boolean
  marketFailures: Record<string, { error: string; count: number }>
  offline: boolean
  connected: boolean
  send: (m: ClientMessage) => void
  /** Setup: the suggestions stay folded away under the master switch until it's on. */
  folded?: boolean
  /** Setup: the master switch was turned on or off, or an install was sent, from here. */
  handled?: (what: 'on' | 'off' | 'installed') => void
}

const SUGGESTED_TEXT = {
  heading: 'Community extensions',
  more: 'Made by other people. Each runs with your permissions.',
  offline: 'You’re offline. Turn these on once you’re back.',
}

/** Asked once before a suggestion installs: where it's from, that it runs code, and what else turns on. */
function installOnQuestion(name: string, { repo, asks }: { repo: string; asks: Asks }, communityExtensions: boolean): ConfirmRequest {
  const after = [
    communityExtensions ? undefined : 'Community extensions are off, so this turns them on too.',
    'Kothar installs it from the Marketplace now. It starts when Kothar restarts.',
  ]
  return { text: `Turn on ${name}?`, body: fromRepo(repo), ...asksPart(asksFor(name), asks), after: after.filter(Boolean).join('\n\n'), ok: 'Install and turn on' }
}

export const SUGGESTED_LINE = 'Community extensions to try:'

/**
 * Home's first welcome: the suggestions not installed yet, as names in one quiet line, each opening the Marketplace on
 * its entry (its one-line description in a tooltip). Nothing once they're all installed.
 */
export function SuggestedLine({ extensions }: { extensions: readonly ExtensionInfo[] }) {
  const left = SUGGESTED_EXTENSIONS.filter((s) => !extensions.some((e) => e.id === s.id && e.community))
  if (!left.length) return null
  return (
    <p className="mt-24 text-sm text-pretty text-faint" data-suggested-extensions>
      {SUGGESTED_LINE}{' '}
      {left.flatMap((s, i) => [
        i > 0 && ' ',
        // Its dot stays with it, so a line that wraps never starts with one.
        <Text kind="value" key={s.id}>
          <Hint text={s.line}>
            <button
              type="button"
              className="rounded-sm text-muted transition-colors duration-(--fast) ease-(--ease) hover:text-text focus-visible:text-text"
              data-suggested={s.id}
              onClick={() => showInMarketplace('extension', s.id)}
            >
              {s.name}
            </button>
          </Hint>
          {i < left.length - 1 && <span aria-hidden="true"> ·</span>}
        </Text>,
      ])}
    </p>
  )
}

export function SuggestedExtensions(props: SuggestedExtensionsProps) {
  const { extensions, communityExtensions, marketFailures, offline, connected, send, folded = false, handled } = props
  // Installs sent from here, by id, with how many failures it had then: a new failure ends the wait.
  const [sent, setSent] = useState<Record<string, number>>({})
  // The one whose asks are being looked up, before its question; and why one couldn't be, by id.
  const [lookingUp, setLookingUp] = useState<string>()
  const [unread, setUnread] = useState<Record<string, string | undefined>>({})
  const marketKeys = useBindings().marketplace
  const failureOf = (id: string) => marketFailures[marketKey('extension', id)]
  const infoOf = (id: string) => extensions.find((e) => e.id === id && e.community)

  const turn = async (s: Suggested, on: boolean) => {
    const info = infoOf(s.id)
    if (!on) {
      if (info) send({ type: 'extension.setEnabled', extensionId: s.id, enabled: false })
      return
    }
    // Installed already (here or in the Marketplace): the Marketplace's own Turn on confirm.
    if (info) return void (await turnOnExtension(info, communityExtensions, send))
    if (lookingUp) return
    setLookingUp(s.id)
    const [offer] = await lookUpOffers(send, [s.id])
    setLookingUp(undefined)
    if (!offer) return
    setUnread((was) => ({ ...was, [s.id]: 'error' in offer ? offer.error : undefined }))
    if ('error' in offer || !(await confirm(installOnQuestion(s.name, offer, communityExtensions)))) return
    setSent((was) => ({ ...was, [s.id]: failureOf(s.id)?.count ?? 0 }))
    send({ type: 'market.installSuggested', id: s.id, asks: offer.asks })
    handled?.('installed')
  }
  const master = async (on: boolean) => {
    if (await setCommunityExtensions(on, send)) handled?.(on ? 'on' : 'off')
  }
  // Folded (setup), the list and the line under it come only once community extensions are on.
  const listed = !folded || communityExtensions

  return (
    <section className={`${folded ? '' : 'mt-24'} flex w-full flex-col text-left`} aria-label={SUGGESTED_TEXT.heading} data-suggested-extensions>
      <div className={GROUP}>
        <div className="flex items-center gap-12 py-10" data-suggested-master>
          <div className={STACK_FILL}>
            <span className="font-semibold text-text">
              <WithMore text={SUGGESTED_TEXT.heading} more={SUGGESTED_TEXT.more} />
            </span>
            <span className="text-sm text-muted">{communityExtensions ? 'On. Each runs while its own switch is on.' : 'Off. None of them run.'}</span>
          </div>
          <Switch
            label={SUGGESTED_TEXT.heading}
            checked={communityExtensions}
            disabled={!connected}
            onChange={(on) => void master(on)}
          />
        </div>
        <AnimatePresence initial={false}>
          {listed && (
        <m.ul className="flex flex-col" {...(folded && { ...MOTION.collapse, transition: SPRING.base })} data-suggested-list>
          {SUGGESTED_EXTENSIONS.map((s) => {
            const info = infoOf(s.id)
            const failures = failureOf(s.id)?.count ?? 0
            const installing = !info && sent[s.id] !== undefined && failures === sent[s.id]
            const failure = info ? undefined : (unread[s.id] ?? (sent[s.id] !== undefined && failures > sent[s.id]! ? failureOf(s.id)!.error : undefined))
            const on = installing || !!info?.enabled
            // Once it's on, what's left to know (such as a restart this run still needs) takes the line's place.
            const status = installing ? 'Installing…' : lookingUp === s.id ? 'Looking it up…' : info?.enabled ? extensionStatus(info, communityExtensions) : undefined
            return (
              <li key={s.id} className="flex items-center gap-12 border-t py-10" data-suggested={s.id}>
                <button
                  type="button"
                  className="flex min-w-0 flex-1 flex-col gap-2 rounded-sm text-left"
                  onClick={() => showInMarketplace('extension', s.id)}
                >
                  <span className="wrap-break-word text-text">{s.name}</span>
                  <span className="text-sm text-muted" data-suggested-line>
                    {status ?? s.line}
                  </span>
                  {failure !== undefined && lookingUp !== s.id && <ErrorText>Couldn’t install it. {marketFailure(failure, !offline)}</ErrorText>}
                </button>
                <Switch
                  label={s.name}
                  checked={on}
                  disabled={!connected || installing || (offline && !info)}
                  onChange={(next) => void turn(s, next)}
                />
              </li>
            )
          })}
        </m.ul>
          )}
        </AnimatePresence>
      </div>
      <AnimatePresence initial={false}>
        {listed && (
      <m.p className="px-2 pt-8 text-sm text-faint" {...(folded && { ...MOTION.collapse, transition: SPRING.base })} data-suggested-more>
        {offline ? (
          SUGGESTED_TEXT.offline
        ) : (
          <>
            Find more in the Marketplace, in Settings
            {marketKeys && (
              <>
                {' '}or with <kbd className="font-sans tracking-[0.06em] text-muted">{formatBinding(marketKeys)}</kbd>
              </>
            )}
            .
          </>
        )}
      </m.p>
        )}
      </AnimatePresence>
    </section>
  )
}
