// The notice that extensions which used to come with Kothar (Git, Notes, Home and others) are now in the Marketplace
// (moved-out.ts in the core). An older install that had them on sees it, at the top of the chat pane and in Settings → Marketplace, until it
// installs them or says Not now. Kothar never installs them on its own: Install asks once, then the core installs and
// turns it on, to run from the next start with everything it had. One notice that steps through its states (DESIGN.md,
// "Waiting on something outside Kothar"): offered, installing, couldn't install, installed and waiting for a restart.
import { useState, type ReactNode } from 'react'
import type { Asks } from '@kothar/core/extension-asks'
import { sortUses, type ClientMessage, type ExtensionInfo, type RestartState, type WorkFolder } from '@kothar/core/shared'
import { Button, confirm, type ConfirmRequest } from './controls.tsx'
import { Banner, Callout, type NoticeTone } from './banners.tsx'
import { Dots } from './chat/parts.tsx'
import { RestartButton } from './restart.tsx'
import { marketKey } from './state.ts'
import { lookUpOffers } from './market-lookup.ts'
import { asksPart, fromRepo, marketFailure } from './market-shared.tsx'
import { asksFor } from './market-tags.ts'
import { useOnline } from './online.ts'

type Moved = NonNullable<WorkFolder['movedOut']>[number]
// One as the Marketplace offers it now, with what it asks for.
type Found = Moved & { asks: Asks }

type Props = {
  workFolder: Pick<WorkFolder, 'movedOut'>
  extensions: readonly ExtensionInfo[]
  marketFailures: Record<string, { error: string; count: number }>
  communityExtensions: boolean
  restart: RestartState
  running: number
  connected: boolean
  send: (m: ClientMessage) => void
  /** banner: across the top of the chat pane, where the restart banner takes over once it's installed. callout: boxed
   * in, in Settings → Marketplace, through to Restart. */
  shape: 'banner' | 'callout'
  /** Settings is open over the chat pane: the banner steps aside for Settings' own callout, so it's said once. It stays
   * mounted, so an install it sent is still followed when Settings closes. */
  covered?: boolean
}

// "Git", "Git and Notes", "Git, Notes and Home".
const names = (moved: readonly Pick<Moved, 'name'>[]) =>
  moved.length < 2 ? (moved[0]?.name ?? '') : `${moved.slice(0, -1).map((m) => m.name).join(', ')} and ${moved.at(-1)!.name}`

// Up to this many offered, each has its own Install; more, and one Install all asks once for every one of them.
const EACH_UP_TO = 2

/** The words for one offered or more: what moved, and that nothing of theirs was lost. */
const offerText = (moved: readonly Moved[]) =>
  `${names(moved)} ${moved.length === 1 ? 'is' : 'are'} now in the Marketplace. Everything you had in ${moved.length === 1 ? 'it' : 'them'} is kept.`

const OFF_TOO = 'Community extensions are off, so this turns them on too. Each other one stays as you left it.'

/** Asked once before installing: where it's from, that it runs code, and what else turns on. */
function installQuestion({ name, repo, asks }: Found, communityExtensions: boolean): ConfirmRequest {
  const after = [communityExtensions ? undefined : OFF_TOO, 'It starts with everything it had.']
  return { text: `Install ${name}?`, body: fromRepo(repo), ...asksPart(asksFor(name), asks), after: after.filter(Boolean).join('\n\n'), ok: 'Install' }
}

/** Asked once before installing every one offered: what, from where, that they run code, and what else turns on. */
function installAllQuestion(found: readonly Found[], communityExtensions: boolean): ConfirmRequest {
  const body = `${names(found)}, from ${found.map((m) => `github.com/${m.repo}`).join(', ')}. Like every community extension, they run code on your computer with your permissions.`
  const after = [communityExtensions ? undefined : OFF_TOO, 'They start with everything they had.']
  // Every use any of them asks for, once each, as installing a folder of several does.
  const all = { uses: sortUses(found.flatMap((m) => m.asks.uses)), background: found.some((m) => m.asks.background) }
  return { text: `Install ${found.length} extensions?`, body, ...asksPart('What these extensions ask for', all), after: after.filter(Boolean).join('\n\n'), ok: 'Install all' }
}

export function MovedOutNotice({ workFolder, extensions, marketFailures, communityExtensions, restart, running, connected, send, shape, covered = false }: Props) {
  // Installs sent, by id, with how many failures the install had then: a new failure ends the wait.
  const [sent, setSent] = useState<Record<string, number>>({})
  // What they ask for is being looked up, before the question; and why it couldn't be, by id.
  const [lookingUp, setLookingUp] = useState(false)
  const [unread, setUnread] = useState<Record<string, string>>({})
  const online = useOnline()
  const moved = workFolder.movedOut ?? []
  if (!moved.length || (shape === 'banner' && covered)) return null
  const failureOf = (id: string) => marketFailures[marketKey('extension', id)]
  const installedOf = (id: string) => extensions.find((e) => e.id === id && e.community)
  const waitsForRestart = (id: string) => restart.changes.some((change) => change.id === id)
  const stateOf = (m: Moved) => {
    const installed = installedOf(m.id)
    if (installed) return installed.community!.switching ? ('installing' as const) : ('installed' as const)
    if (unread[m.id] !== undefined) return 'failed' as const
    if (sent[m.id] === undefined) return 'offered' as const
    return (failureOf(m.id)?.count ?? 0) === sent[m.id] ? ('installing' as const) : ('failed' as const)
  }
  const startInstalls = (list: readonly Found[]) => {
    setSent((was) => ({ ...was, ...Object.fromEntries(list.map((m) => [m.id, failureOf(m.id)?.count ?? 0])) }))
    for (const m of list) send({ type: 'movedOut.install', id: m.id, asks: m.asks })
  }
  // Asks once for these, with what each asks for as the Marketplace has it now; one it can't read isn't installed.
  const install = async (list: readonly Moved[]) => {
    if (lookingUp) return
    setLookingUp(true)
    const offers = await lookUpOffers(send, list.map((m) => m.id))
    setLookingUp(false)
    setUnread(Object.fromEntries(offers.flatMap((offer) => ('error' in offer ? [[offer.id, offer.error]] : []))))
    const found = offers.flatMap((offer): Found[] => ('error' in offer ? [] : [{ ...list.find((m) => m.id === offer.id)!, ...offer }]))
    if (!found.length) return
    const question = found.length === 1 ? installQuestion(found[0]!, communityExtensions) : installAllQuestion(found, communityExtensions)
    if (await confirm(question)) startInstalls(found)
  }
  const notNow = (ids: readonly string[]) => ids.forEach((id) => send({ type: 'movedOut.dismiss', id }))

  // One notice at a time, the most pressing first: a failure, one installing, a restart (in Settings; the chat pane has
  // the restart banner), then the offer.
  const failed = moved.find((m) => stateOf(m) === 'failed')
  const installing = moved.find((m) => stateOf(m) === 'installing')
  const offered = moved.filter((m) => stateOf(m) === 'offered')
  const installed = moved.filter((m) => stateOf(m) === 'installed' && waitsForRestart(m.id))
  let tone: NoticeTone = 'info'
  let busy = false
  let words: string
  let action: ReactNode
  if (failed) {
    tone = 'error'
    // Failed means it couldn't be looked up, or its failure count went past the one sent, so it has a failure.
    words = `Couldn't install ${failed.name}. ${marketFailure(unread[failed.id] ?? failureOf(failed.id)!.error, online)}`
    action = (
      <>
        <Button variant="ghost" size="small" onClick={() => notNow([failed.id])}>
          Not now
        </Button>
        <Button variant="primary" size="small" disabled={!connected} onClick={() => void install([failed])}>
          Try again
        </Button>
      </>
    )
  } else if (installing) {
    busy = true
    words = `Installing ${installing.name}…`
  } else if (shape === 'callout' && installed.length) {
    // Restart finishes what's installed; anything still offered comes back after it.
    words = `${names(installed)} ${installed.length === 1 ? 'is' : 'are'} installed. Restart Kothar to start ${installed.length === 1 ? 'it' : 'them'}.`
    action = <RestartButton restart={restart} running={running} connected={connected} send={send} />
  } else if (offered.length) {
    words = offerText(offered)
    action = (
      <>
        <Button variant="ghost" size="small" onClick={() => notNow(offered.map((m) => m.id))}>
          Not now
        </Button>
        {offered.length > EACH_UP_TO ? (
          <Button variant="primary" size="small" disabled={!connected} onClick={() => void install(offered)}>
            Install all
          </Button>
        ) : (
          offered.map((m) => (
            <Button key={m.id} variant="primary" size="small" disabled={!connected} onClick={() => void install([m])}>
              {offered.length === 1 ? 'Install' : `Install ${m.name}`}
            </Button>
          ))
        )}
      </>
    )
  } else {
    // In the chat pane, the restart banner says it from here.
    return null
  }
  const Notice = shape === 'banner' ? Banner : Callout
  return (
    <Notice
      // A new state rises in (data-notice), as an extension's notice does.
      key={`${tone}-${busy ? 'busy' : 'still'}`}
      data-notice
      data-moved-out
      aria-label="Now in the Marketplace"
      tone={tone}
      dot={!busy && !lookingUp}
      lead={busy || lookingUp ? <Dots label={busy ? 'Installing' : 'Looking it up'} className="text-accent" /> : undefined}
      action={action}
      {...(shape === 'callout' && { className: 'mb-12' })}
    >
      {words}
    </Notice>
  )
}
