// The notice that extensions which used to come with Kothar (Git, Notes, Home and others) are now in the Marketplace
// (moved-out.ts in the core). An older install that had them on sees it, at the top of the chat pane and in Settings → Marketplace, until it
// installs them or says Not now. Kothar never installs them on its own: Install asks once, then the core installs and
// turns it on, to run from the next start with everything it had. One notice that steps through its states (DESIGN.md,
// "Waiting on something outside Kothar"): offered, installing, couldn't install, installed and waiting for a restart.
import { useState, type ReactNode } from 'react'
import type { ClientMessage, ExtensionInfo, RestartState, WorkFolder } from '@kothar/core/shared'
import { Button, confirm } from './controls.tsx'
import { Banner, Callout, type NoticeTone } from './banners.tsx'
import { Dots } from './chat/parts.tsx'
import { RestartButton } from './restart.tsx'
import { marketKey } from './state.ts'
import { fromRepo, marketFailure } from './market-shared.tsx'
import { useOnline } from './online.ts'

type Moved = NonNullable<WorkFolder['movedOut']>[number]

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
const names = (moved: readonly Moved[]) =>
  moved.length < 2 ? (moved[0]?.name ?? '') : `${moved.slice(0, -1).map((m) => m.name).join(', ')} and ${moved.at(-1)!.name}`

// Up to this many offered, each has its own Install; more, and one Install all asks once for every one of them.
const EACH_UP_TO = 2

/** The words for one offered or more: what moved, and that nothing of theirs was lost. */
const offerText = (moved: readonly Moved[]) =>
  `${names(moved)} ${moved.length === 1 ? 'is' : 'are'} now in the Marketplace. Everything you had in ${moved.length === 1 ? 'it' : 'them'} is kept.`

const OFF_TOO = 'Community extensions are off, so this turns them on too. Each other one stays as you left it.'

/** Asked once before installing: where it's from, that it runs code, and what else turns on. */
export function installQuestion(moved: Moved, communityExtensions: boolean) {
  const paragraphs = [
    fromRepo(moved.repo),
    communityExtensions ? undefined : OFF_TOO,
    `It starts when Kothar restarts, with everything it had.`,
  ]
  return { text: `Install ${moved.name}?`, body: paragraphs.filter(Boolean).join('\n\n'), ok: 'Install' }
}

/** Asked once before installing every one offered: what, from where, that they run code, and what else turns on. */
function installAllQuestion(moved: readonly Moved[], communityExtensions: boolean) {
  const paragraphs = [
    `${names(moved)}, from ${moved.map((m) => `github.com/${m.repo}`).join(', ')}. Like every community extension, they run code on your computer with your permissions.`,
    communityExtensions ? undefined : OFF_TOO,
    `They start when Kothar restarts, with everything they had.`,
  ]
  return { text: `Install ${moved.length} extensions?`, body: paragraphs.filter(Boolean).join('\n\n'), ok: 'Install all' }
}

export function MovedOutNotice({ workFolder, extensions, marketFailures, communityExtensions, restart, running, connected, send, shape, covered = false }: Props) {
  // Installs sent, by id, with how many failures the install had then: a new failure ends the wait.
  const [sent, setSent] = useState<Record<string, number>>({})
  const online = useOnline()
  const moved = workFolder.movedOut ?? []
  if (!moved.length || (shape === 'banner' && covered)) return null
  const failureOf = (id: string) => marketFailures[marketKey('extension', id)]
  const installedOf = (id: string) => extensions.find((e) => e.id === id && e.community)
  const stateOf = (m: Moved) => {
    if (installedOf(m.id)) return 'installed' as const
    if (sent[m.id] === undefined) return 'offered' as const
    return (failureOf(m.id)?.count ?? 0) === sent[m.id] ? ('installing' as const) : ('failed' as const)
  }
  const startInstalls = (list: readonly Moved[]) => {
    setSent((was) => ({ ...was, ...Object.fromEntries(list.map((m) => [m.id, failureOf(m.id)?.count ?? 0])) }))
    for (const m of list) send({ type: 'movedOut.install', id: m.id })
  }
  const install = async (m: Moved) => {
    if (await confirm(installQuestion(m, communityExtensions))) startInstalls([m])
  }
  const installAll = async (list: readonly Moved[]) => {
    if (await confirm(installAllQuestion(list, communityExtensions))) startInstalls(list)
  }
  const notNow = (ids: readonly string[]) => ids.forEach((id) => send({ type: 'movedOut.dismiss', id }))

  // One notice at a time, the most pressing first: a failure, one installing, a restart (in Settings; the chat pane has
  // the restart banner), then the offer.
  const failed = moved.find((m) => stateOf(m) === 'failed')
  const installing = moved.find((m) => stateOf(m) === 'installing')
  const offered = moved.filter((m) => stateOf(m) === 'offered')
  const installed = moved.filter((m) => stateOf(m) === 'installed')
  let tone: NoticeTone = 'info'
  let busy = false
  let words: string
  let action: ReactNode
  if (failed) {
    tone = 'error'
    // Failed means its failure count went past the one sent, so it has a failure.
    words = `Couldn't install ${failed.name}. ${marketFailure(failureOf(failed.id)!.error, online)}`
    action = (
      <>
        <Button variant="ghost" size="small" onClick={() => notNow([failed.id])}>
          Not now
        </Button>
        <Button variant="primary" size="small" disabled={!connected} onClick={() => void install(failed)}>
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
          <Button variant="primary" size="small" disabled={!connected} onClick={() => void installAll(offered)}>
            Install all
          </Button>
        ) : (
          offered.map((m) => (
            <Button key={m.id} variant="primary" size="small" disabled={!connected} onClick={() => void install(m)}>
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
      dot={!busy}
      lead={busy ? <Dots label="Installing" className="text-accent" /> : undefined}
      action={action}
      {...(shape === 'callout' && { className: 'mb-12' })}
    >
      {words}
    </Notice>
  )
}
