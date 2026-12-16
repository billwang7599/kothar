// Get started: the one first-run screen (the work folder takes its default without asking), a short checklist that opens until every step is done or the user closes
// it (remembered in localStorage, like the window's other preferences). Settings → Engines and the Get started
// shortcut open it again. Engine status comes from the adapters' own detection (EngineInfo), never from engine names.
// Only the two steps a first task needs; the second offers Import from your setup first when the engines found
// projects, MCP servers, skills or instructions to bring over (import-projects.tsx), else New space alone; extensions and the Marketplace live in Settings and ⌘⇧X, and the hotkey row
// shows in the empty chat, not here.
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { Dialog } from 'radix-ui'
import type { ChatInfo, ClientMessage, DetectedSetup, EngineAccounts, EngineInfo } from '@kothar/core/shared'
import { Button, CHAT_NOUN, Chevron, Hint, MOTION, useReturnFocus } from './controls.tsx'
import { CheckAgainButton, EngineStatus, InstallCommand, readiness, useCheckAgain, type EngineReadiness } from './engine-state.tsx'
import { formatBinding, useBindings } from './shortcuts.ts'
import { engineName } from './state.ts'
import { setupCount, useDetectedSetup, useSuggestions } from './import-projects.tsx'

const DISMISSED_KEY = 'kothar.getStarted.dismissed'
// How long "You're set up" shows before Get started closes by itself.
export const SET_UP_MS = 1400

const HOME_KEY = 'kothar.getStarted.home'

export const getStartedDismissed = () => localStorage.getItem(DISMISSED_KEY) === 'true'
export const dismissGetStarted = () => localStorage.setItem(DISMISSED_KEY, 'true')
/** The user picked Just chat in Home: the second step is done without a space of their own. */
export const homePicked = () => localStorage.getItem(HOME_KEY) === 'true'
export const pickHome = () => localStorage.setItem(HOME_KEY, 'true')

/** Home's chat, while there is one: what Just chat in Home opens. */
export const HOME_CHAT = 'main'

/** A top-level chat the user made: not Home or another extension's chat, and not a worker. */
export const hasSpace = (chats: Pick<ChatInfo, 'parentId' | 'extension'>[]) =>
  chats.some((c) => !c.parentId && !c.extension)

/**
 * Every step needed is done: an engine that's ready, and a space (or Home, picked with Just chat in Home). Extensions
 * and the Marketplace are optional.
 */
export const setUpDone = (engines: EngineInfo[], accounts: EngineAccounts[], chats: ChatInfo[]) =>
  engineReady(engines, accounts) && (hasSpace(chats) || homePicked())

/** Some engine is installed, signed in and on. */
export const engineReady = (engines: EngineInfo[], accounts: EngineAccounts[]) =>
  engines.some((e) => readiness(e, accounts.find((a) => a.engine === e.id)) === 'ready')

type Props = {
  open: boolean
  /** finished: every required step got done while it was open, so it closed itself. */
  close: (finished?: boolean) => void
  engines: EngineInfo[]
  accounts: EngineAccounts[]
  chats: ChatInfo[]
  connected: boolean
  send: (m: ClientMessage) => void
  /** Settings at a page, scrolled to the anchor (an engine's accounts). */
  openSettings: (page: string, anchor?: string) => void
  newSpace: () => void
  /** Opens a chat, such as Home for Just chat in Home. */
  openChat?: (chatId: string) => void
  /**
   * Import from your setup: the engines' recent folders as spaces, and their MCP servers, skills and instructions;
   * 'carryover' opens it at Bring what your old agent knows.
   */
  importProjects?: (start?: 'carryover') => void
}

export function GetStartedDialog({ open, close, engines, accounts, chats, connected, send, ...actions }: Props) {
  const focus = useReturnFocus()
  const accountsOf = (engine: EngineInfo) => accounts.find((a) => a.engine === engine.id)
  const engineReady = engines.some((e) => readiness(e, accountsOf(e)) === 'ready')
  // Just chat in Home: for someone with no project folder, Home is enough to start, so it counts as the second step.
  const [home, setHome] = useState(homePicked)
  const homeChat = chats.some((c) => c.id === HOME_CHAT)
  const spaceMade = hasSpace(chats) || home
  const chatInHome = () => {
    pickHome()
    setHome(true)
    actions.openChat?.(HOME_CHAT)
  }
  const done = engineReady && spaceMade
  const doneCount = Number(engineReady) + Number(spaceMade)
  const primaryEngine = engineReady
    ? undefined
    : engines.find((e) => {
        const state = readiness(e, accountsOf(e))
        return state === 'off' || (state === 'signedOut' && !!accountsOf(e))
      })?.id

  // Closes itself only when the last required step gets done while it's open, never when it opens already done: first
  // a short "You're set up", then it goes by itself (SET_UP_MS, timed from that view's ref callback).
  const [celebrating, setCelebrating] = useState(false)
  if (!open && celebrating) setCelebrating(false)
  const leaveSoon = useCallback(
    (node: HTMLElement | null) => {
      if (!node) return
      const timer = setTimeout(() => close(true), SET_UP_MS)
      return () => clearTimeout(timer)
    },
    [close],
  )
  const doneBefore = useRef<boolean | null>(null)
  const finished = useRef(false)
  useEffect(() => {
    if (!open) {
      doneBefore.current = null
      return
    }
    if (doneBefore.current === false && done) {
      finished.current = true
      setCelebrating(true)
    }
    doneBefore.current = done
  }, [open, done, close])

  const check = useCheckAgain(engines, send)
  // Back from installing or signing in elsewhere: the engines are detected again as the window gets focus, so nobody
  // has to press Check again. Only while no engine is ready, through a ref callback on a plain element (Motion's keeps
  // its first ref callback), not an effect.
  const { checking, checkAgain } = check
  const watchFocus = useCallback(
    (node: HTMLElement | null) => {
      if (!node || engineReady || !connected || checking) return
      const onFocus = () => checkAgain()
      window.addEventListener('focus', onFocus)
      return () => window.removeEventListener('focus', onFocus)
    },
    [engineReady, connected, checking, checkAgain],
  )
  // What the engines' own files hold: with anything, the space step leads with importing it.
  const suggestions = useSuggestions(open && !spaceMade && !!actions.importProjects, connected, send)
  const setup = useDetectedSetup()
  const projects = suggestions?.length ?? 0
  const found = actions.importProjects && !spaceMade ? projects + setupCount(setup) : 0
  const skillsKeys = useBindings().marketplace
  // Signing in happens in Settings → Accounts, which lists an engine's accounts only while it's on.
  const signIn = (engine: EngineInfo) => {
    if (!engine.enabled) send({ type: 'engine.setEnabled', engine: engine.id, enabled: true })
    actions.openSettings('accounts', `accounts-${engine.id}`)
  }

  return (
    <Dialog.Root open={open} onOpenChange={(open) => open || close()}>
      <AnimatePresence>
        {open && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay forceMount asChild>
              <m.div className="fixed inset-0 bg-backdrop" {...MOTION.fade} />
            </Dialog.Overlay>
            <Dialog.Content
              forceMount
              asChild
              aria-describedby={undefined}
              onOpenAutoFocus={(e) => {
                // The dialog itself takes focus, so no step's button looks picked when it opens.
                focus.remember()
                e.preventDefault()
                ;(e.currentTarget as HTMLElement).focus()
              }}
              onCloseAutoFocus={(e) => {
                if (finished.current) e.preventDefault()
                else focus.restore(e)
                finished.current = false
              }}
            >
              <m.div
                tabIndex={-1}
                className="fixed inset-0 outline-none m-auto flex h-fit max-h-[calc(100vh-32px)] w-[min(560px,calc(100vw-32px))] flex-col gap-16 scroll-inset overflow-y-auto rounded-xl border bg-panel pt-14 pr-2 pb-16 pl-16 text-text shadow-overlay"
                {...MOTION.pop}
              >
                {celebrating ? (
                  <div ref={leaveSoon} className="flex flex-col items-center gap-12 py-24 pr-14 text-center" data-set-up>
                    <SetUpCheck />
                    <Dialog.Title className="display text-title leading-[1.2]">You’re set up</Dialog.Title>
                    <p className="text-muted">Say hi to your agent.</p>
                  </div>
                ) : (
                <>
                <div className="flex flex-col gap-4">
                  <Dialog.Title className="display text-title leading-[1.2]">Let’s get you set up</Dialog.Title>
                  <p className="text-sm text-muted">{doneCount} of 2 done</p>
                </div>
                <ol ref={watchFocus} className="flex flex-col gap-16 pr-14">
                  <Step
                    n={1}
                    done={engineReady}
                    title="Pick your AI"
                    about="Sign in to one. You can add more later."
                  >
                    <ul className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-8" aria-label="Engines">
                      {engines.map((engine) => (
                        <EngineCard
                          key={engine.id}
                          engine={engine}
                          state={readiness(engine, accountsOf(engine))}
                          canSignIn={!!accountsOf(engine)}
                          connected={connected}
                          primary={engine.id === primaryEngine}
                          signIn={() => signIn(engine)}
                          turnOn={() => send({ type: 'engine.setEnabled', engine: engine.id, enabled: true })}
                        />
                      ))}
                      {!engines.length && <li className="py-10 text-sm text-muted">No engines yet.</li>}
                    </ul>
                    <div className="flex flex-wrap items-center gap-8">
                      <CheckAgainButton check={check} connected={connected} primary={!engineReady && !primaryEngine} quiet />
                      <Button
                        variant="ghost"
                        size="small"
                        onClick={() => actions.openSettings('engines', 'add-acp-agent')}
                      >
                        Add another agent…
                      </Button>
                    </div>
                  </Step>
                  <Step
                    n={2}
                    done={spaceMade}
                    title={`Start your first ${CHAT_NOUN.one}`}
                    about="A folder you work in, with its own agent, context and history."
                  >
                    {found > 0 && (
                      <p className="text-sm">{foundText(projects, setup)}</p>
                    )}
                    <div className="flex flex-wrap gap-8">
                      {found > 0 && (
                        <Button
                          size="small"
                          variant={engineReady ? 'primary' : 'default'}
                          disabled={!connected}
                          onClick={() => actions.importProjects?.()}
                        >
                          Import from your setup…
                        </Button>
                      )}
                      <Button
                        size="small"
                        variant={engineReady && !found ? 'primary' : 'default'}
                        disabled={!connected}
                        onClick={actions.newSpace}
                      >
                        New {CHAT_NOUN.one}…
                      </Button>
                      {homeChat && actions.openChat && (
                        <Hint text="No project folder needed">
                          <Button size="small" variant="ghost" disabled={!connected} onClick={chatInHome}>
                            Just chat in Home
                          </Button>
                        </Hint>
                      )}
                    </div>
                    {actions.importProjects && !spaceMade && (
                      <p className="flex flex-wrap items-center gap-x-8 text-sm text-muted">
                        Used another AI app?
                        <Button size="small" variant="ghost" disabled={!connected} onClick={() => actions.importProjects?.('carryover')}>
                          Bring what it knows…
                        </Button>
                      </p>
                    )}
                  </Step>
                </ol>
                <div className="flex flex-wrap items-center justify-end gap-x-12 gap-y-8 pr-14">
                  <span className="mr-auto text-sm text-muted">
                    {skillsKeys ? `Add skills and MCP servers any time with ${formatBinding(skillsKeys)}.` : 'Reopen from Settings → Engines.'}
                  </span>
                  <Dialog.Close asChild>
                    <Button variant={done ? 'primary' : 'default'}>{done ? 'Done' : 'Close'}</Button>
                  </Dialog.Close>
                </div>
                </>
                )}
              </m.div>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  )
}

type StepProps = {
  n: number
  title: string
  /** What the step is for, in a few words, shown under its title. */
  about?: string
  done?: boolean
    children: ReactNode
}

/** A step of the checklist. A finished one folds to its title line, which opens it again. */
function Step({ n, title, about, done = false, children }: StepProps) {
  const [opened, setOpened] = useState(false)
  const bodyId = useId()
  const folded = done && !opened
  const heading = <span className="font-semibold">{title}</span>
  return (
    <li className="flex gap-10" aria-label={`${title}${done ? ', done' : ''}`}>
      <span
        aria-hidden="true"
        className={`grid size-22 shrink-0 place-items-center rounded-full border text-sm ${done ? 'border-green bg-green text-on-accent' : 'text-muted'}`}
      >
        {done ? '✓' : n}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-8 pt-1">
        {done ? (
          <button
            type="button"
            className="group -my-2 flex min-h-24 w-fit items-center gap-8 rounded text-left"
            data-open={!folded || undefined}
            aria-expanded={!folded}
            aria-controls={bodyId}
            onClick={() => setOpened(!opened)}
          >
            {heading}
            <span className="text-sm text-green">Done</span>
            <Chevron />
          </button>
        ) : (
          <div className="flex items-baseline gap-8">{heading}</div>
        )}
        {!folded && (
          <div id={bodyId} className="flex flex-col gap-8">
            {about && <p className="-mt-6 text-sm text-muted">{about}</p>}
            {children}
          </div>
        )}
      </div>
    </li>
  )
}

export type EngineCardProps = {
  engine: EngineInfo
  state: EngineReadiness
  canSignIn: boolean
  connected: boolean
  /** Its action is the checklist's next step. */
  primary: boolean
  signIn: () => void
  turnOn: () => void
}

/** One engine as a card: its name, where it stands, and the one thing to do next. A ready one has a green edge. */
export function EngineCard({ engine, state, canSignIn, connected, primary, signIn, turnOn }: EngineCardProps) {
  const name = engineName(engine)
  // Without an install command (an ACP agent), what detection said, such as "x not found".
  const install = state === 'missing' && !!engine.install
  const note = state === 'missing' && !install ? engine.detail : state === 'signedOut' && !canSignIn ? engine.detail : undefined
  const ready = state === 'ready'
  return (
    <li
      className={`flex min-w-0 flex-col gap-8 rounded-lg border bg-bg p-12 transition-colors ${ready ? 'border-green' : ''}`}
      aria-label={name}
      data-ready={ready || undefined}
      data-hairline="outline"
    >
      <div className="flex min-w-0 items-start gap-8">
        <span className="min-w-0 flex-1 font-semibold wrap-break-word">{name}</span>
        {ready && (
          <span aria-hidden="true" className="grid size-20 shrink-0 place-items-center rounded-full bg-green text-xs text-on-accent">
            ✓
          </span>
        )}
      </div>
      <EngineStatus state={state} />
      {state === 'signedOut' && canSignIn && (
        <Button size="small" className="w-fit" variant={primary ? 'primary' : 'default'} disabled={!connected} onClick={signIn}>
          Sign in…
        </Button>
      )}
      {state === 'off' && (
        <Button size="small" className="w-fit" variant={primary ? 'primary' : 'default'} disabled={!connected} onClick={turnOn}>
          Turn on
        </Button>
      )}
      {install && <InstallCommand engine={engine} />}
      {note && <span className="text-sm text-muted wrap-break-word">{note}</span>}
    </li>
  )
}

/** The "You're set up" tick: a green circle whose check draws itself (still under reduced motion). */
export function SetUpCheck({ size = 56 }: { size?: number }) {
  return (
    <m.svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 56 56"
      className="text-green"
      initial={{ scale: 0.6, opacity: 0 }}
      animate={{ scale: 1, opacity: 1 }}
      transition={{ type: 'spring', stiffness: 380, damping: 22 }}
    >
      <circle cx="28" cy="28" r="26" fill="currentColor" />
      <m.path
        d="M17 29 l7 7 l15 -16"
        fill="none"
        stroke="var(--color-on-accent, white)"
        strokeWidth="4.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        initial={{ pathLength: 0 }}
        animate={{ pathLength: 1 }}
        transition={{ delay: 0.15, duration: 0.35, ease: 'easeOut' }}
      />
    </m.svg>
  )
}

/** What Get started says it found: "Found 3 projects, 2 MCP servers and your CLAUDE.md." */
export function foundText(projects: number, setup: DetectedSetup | undefined) {
  const count = (n: number, one: string, many: string) => (n ? [`${n} ${n === 1 ? one : many}`] : [])
  const files = (setup?.instructions ?? []).map((f) => f.path.split('/').at(-1)!)
  const parts = [
    ...count(projects, 'project', 'projects'),
    ...count(setup?.servers.length ?? 0, 'MCP server', 'MCP servers'),
    ...count(setup?.skills.reduce((n, s) => n + s.count, 0) ?? 0, 'skill', 'skills'),
    ...(files.length === 1 ? [`your ${files[0]}`] : count(files.length, 'instruction file', 'instruction files')),
  ]
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : (parts[0] ?? '')
  return `Found ${list} from your other agent apps.`
}
