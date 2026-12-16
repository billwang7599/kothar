// The setup screen: what a brand-new install opens to, in place of Get started (which stays for reopening from
// Settings). One full window, a few big choices: a short intro (particles settle into Kothar's mark, then a welcome) while
// Kothar looks for engines and the user's setup, then two steps: Pick your AI (the engine cards: install, sign in)
// and Get extensions (a few featured community extensions from the Marketplace, each installed and turned on in place),
// then Where do you want to start? (Import from your setup, or Start new), only when the import scan found something to
// bring over. Leaving the last step shown lands in the app; setup never makes a space or opens New space itself.
// Memory isn't a choice here: it ships on.
// Every step can be skipped (Skip setup, top right, on the steps only, never on the intro). main.tsx opens it on the intro each time the app opens from its first frame, and
// the intro goes on to setup only if setup isn't done; otherwise it hands over to the workspace.
// The intro: dots drift in from the edges and settle into Kothar's mark (intro-field.ts), then the welcome and a quiet
// "Press any key to continue" fade in under it and it waits. A click or key jumps to that finished screen; another goes
// on, to Pick your AI if setup isn't done, or else straight into the workspace.
// No effects: the intro runs on timers from a ref callback, the particles run from ref callbacks, the engines are
// checked again on window focus from another, Get extensions asks for the catalog from one as it shows, and the first
// steps ask the core (on this Mac, never the network) what there is to import from another.
import { useCallback, useState } from 'react'
import { AnimatePresence, m, useIsPresent } from 'motion/react'
import { Dialog } from 'radix-ui'
import type { ClientMessage, EngineAccounts, EngineInfo, ChatInfo, ExtensionInfo, MarketEntry } from '@kothar/core/shared'
import { Button, confirm, EASE_OUT, ErrorText } from './controls.tsx'
import { CheckAgainButton, readiness, useCheckAgain } from './engine-state.tsx'
import { EngineCard, engineReady, foundText, getStartedDismissed, setUpDone } from './get-started.tsx'
import { setupCount, useDetectedSetup, useSuggested } from './import-projects.tsx'
import { createField, FORM_MS, reducedMotion, type Field } from './intro-field.ts'
import { extensionStatus, installQuestion, turnOnExtension, type Market } from './marketplace.tsx'
import { useOnline } from './online.ts'
import { marketKey } from './state.ts'

export type SetupStep = 'intro' | 'ai' | 'extensions' | 'start'
/** The steps shown: Where to start only when there's something to import (or it's already showing). */
const stepsShown = (start: boolean): SetupStep[] => (start ? ['ai', 'extensions', 'start'] : ['ai', 'extensions'])
// A crossfade between two whole screens starts from rest, so it eases in and out (--ease-in-out), not out only.
const LEAVE_FADE = { duration: 0.7, ease: 'easeInOut' } as const

type Props = {
  open: boolean
  engines: EngineInfo[]
  accounts: EngineAccounts[]
  chats: ChatInfo[]
  /** The Marketplace's catalog, installs and community extensions, for Get extensions. */
  market: Market
  connected: boolean
  send: (m: ClientMessage) => void
  /** done: the user went through to the end (Get started needn't open again); false: skipped. */
  close: (done: boolean) => void
  openSettings: (page: string, anchor?: string) => void
  /** Opens Import from your setup, over the app. */
  importProjects?: () => void
  /** Starts on this step (tests); the intro otherwise. */
  start?: SetupStep
  /** Opens at once, with no fade in: at launch, so the app never shows under it first. */
  instant?: boolean
}

export function SetupScreen({ open, close, instant, start = 'intro', ...props }: Props) {
  // Where setup is lives here, above the part that mounts only while the screen is open. Settings opened from it (to
  // sign in, or add an agent) closes the screen for a while; coming back, it's on the same step, and the intro, which
  // plays once per launch, doesn't play again.
  const [step, setStep] = useState<SetupStep>(start)
  const [introDone, setIntroDone] = useState(start !== 'intro')
  // The intro lasts until a key goes on from it and the core has said which engines there are. Then it's setup if
  // setup isn't done yet, or else straight into the workspace: the intro leaves as it would for setup (its dots let
  // go) while the screen fades out over the app. Once it has gone on to setup, setup it stays.
  // Set up: an engine is ready, and setup was gone through to the end before (it makes no space), or there's a space
  // or Home from before setup ended without one.
  const decided = step === 'intro' && introDone && props.engines.length > 0
  const intoWorkspace =
    decided && (setUpDone(props.engines, props.accounts, props.chats) || (getStartedDismissed() && engineReady(props.engines, props.accounts)))
  if (decided && !intoWorkspace) setStep('ai')
  const shown: SetupStep | 'leave' = intoWorkspace ? 'leave' : decided ? 'ai' : step
  // Back from Settings it shows at once, under Settings' own fade, so the app never shows between the two.
  const [opened, setOpened] = useState<'not yet' | 'open' | 'back'>('not yet')
  if (open && opened === 'not yet') setOpened('open')
  if (!open && opened === 'open') setOpened('back')
  return (
    <Dialog.Root open={open} onOpenChange={(open) => open || close(false)}>
      <AnimatePresence>
        {open && (
          <Dialog.Portal forceMount>
            <Dialog.Content
              forceMount
              asChild
              aria-describedby={undefined}
              // On the intro, Esc is "any key" (Intro's own listener): it finishes the animation, then goes on. On the
              // steps it closes setup as skipped, as Skip setup does.
              onEscapeKeyDown={(e) => shown === 'intro' && e.preventDefault()}
              onOpenAutoFocus={(e) => {
                // The screen itself takes focus, so no choice looks picked as it opens.
                e.preventDefault()
                ;(e.currentTarget as HTMLElement).focus()
              }}
            >
              <m.div
                tabIndex={-1}
                data-setup-screen
                className="surface-over fixed inset-0 z-50 flex flex-col overflow-hidden bg-bg text-text outline-none"
                // Going, it fades out slowly over the app, the dots still loosening: the hand-off into the workspace.
                initial={{ opacity: instant || opened === 'back' ? 1 : 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0, transition: LEAVE_FADE }}
              >
                <Screen close={close} step={step} shown={shown} setStep={setStep} introDone={introDone} endIntro={setIntroDone} {...props} />
              </m.div>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  )
}

type StepState = {
  step: SetupStep
  shown: SetupStep | 'leave'
  setStep: (step: SetupStep) => void
  introDone: boolean
  endIntro: (done: true) => void
}

/** The particle field and the steps over it. Mounted while the screen is open, so each opening gets a fresh field. */
function Screen(props: Omit<Props, 'open' | 'start' | 'instant'> & StepState) {
  const [field] = useState<Field>(createField)
  const { canvas } = field
  return (
    <>
      <canvas ref={canvas} aria-hidden="true" className="pointer-events-none absolute inset-0 size-full text-accent" />
      <Steps field={field} {...props} />
    </>
  )
}

type StepsProps = Omit<Props, 'open' | 'start' | 'instant'> & StepState & { field: Field }

function Steps({ engines, accounts, market, connected, send, close, field, shown: current, setStep, introDone, endIntro, openSettings, importProjects }: StepsProps) {
  const endTheIntro = useCallback(() => endIntro(true), [endIntro])
  const leave = useCallback((node: HTMLElement | null) => {
    if (node) close(true)
  }, [close])
  // What there is to import from the user's other agent apps: asked once Pick your AI shows (and again on Get extensions
  // if no answer came yet), so it's known by the time Where to start would come.
  const suggested = useSuggested()
  const setup = useDetectedSetup()
  const answered = suggested !== undefined
  const projects = suggested?.length ?? 0
  const found = importProjects ? projects + setupCount(setup) : 0
  const scan = useCallback(
    (node: HTMLElement | null) => {
      if (node && connected && !answered && importProjects) send({ type: 'projects.suggest' })
    },
    // oxlint-disable-next-line react/exhaustive-deps -- asked again only when the connection comes back or an answer is still missing; send only reaches the core
    [connected, answered],
  )
  // Where to start waits on the answer; nothing found, it gives way to the app as Continue would have.
  const shown: SetupStep | 'leave' = current === 'start' && answered && found === 0 ? 'leave' : current
  const steps = stepsShown(found > 0 || shown === 'start')
  // The next step, or out of setup into the app after the last. Get extensions goes on to Where to start unless the
  // scan has answered with nothing (an answer still to come, Where to start waits for it).
  const next = () => {
    const after = steps[steps.indexOf(shown as SetupStep) + 1] ?? (shown === 'extensions' && !(answered && found === 0) && importProjects ? 'start' : undefined)
    if (after) setStep(after)
    else close(true)
  }
  const finish = (then?: () => void) => {
    close(true)
    then?.()
  }
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {/* The bar keeps its height on the intro, where it's empty, so the steps don't shift when it fills. */}
      <div className="flex min-h-36 items-center justify-end gap-8 px-16 pt-12">
        {/* Skip setup belongs to the steps: the intro shows only the mark, the welcome and its prompt. Where to start has
            none: its Start new already goes on into the app. */}
        {(shown === 'ai' || shown === 'extensions') && (
          <Button variant="ghost" size="small" onClick={() => close(false)}>
            Skip setup
          </Button>
        )}
      </div>
      <div className="flex min-h-0 flex-1 overflow-y-auto">
        <AnimatePresence mode="wait" initial={false}>
          <m.section
            key={shown}
            className="m-auto flex w-[min(640px,100%)] flex-col gap-20 px-20 py-24"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -12 }}
          >
            {/* The step dots belong to the step: over its heading, in its column, coming and going with it, so they
                never sit apart in a corner or jump as the next step's column settles. */}
            {(shown === 'ai' || shown === 'extensions') && <span ref={scan} hidden />}
            {(shown === 'ai' || shown === 'extensions' || shown === 'start') && <StepDots steps={steps} step={shown} />}
            {shown === 'intro' && <Intro field={field} done={endTheIntro} looking={introDone} />}
            {shown === 'leave' && <span ref={leave} hidden />}
            {shown === 'ai' && (
              <AiStep engines={engines} accounts={accounts} connected={connected} send={send} next={next} openSettings={openSettings} />
            )}
            {shown === 'extensions' && <ExtensionsStep market={market} connected={connected} send={send} next={next} />}
            {shown === 'start' && (
              <StartStep
                found={found}
                detail={foundText(projects, setup)}
                connected={connected}
                importProjects={() => finish(importProjects)}
                startNew={() => finish()}
              />
            )}
          </m.section>
        </AnimatePresence>
      </div>
    </div>
  )
}

/** Where setup is: a dot per step, the current one a longer accent bar, over the step's heading. */
function StepDots({ steps, step }: { steps: SetupStep[]; step: SetupStep }) {
  return (
    <ol className="-mb-8 flex gap-6" aria-label="Setup steps" data-step-dots>
      {steps.map((s) => (
        <li key={s} aria-current={s === step ? 'step' : undefined} className={`h-4 rounded-full ${s === step ? 'w-20 bg-accent' : 'w-8 bg-border'}`} />
      ))}
    </ol>
  )
}

/** The welcome, in Kothar's voice, and the one quiet line under it that says how to go on. */
// The intro plays once each time the app opens. Remembered for the window's session, so a reload or a hot reload in
// the same window doesn't play it again; a new window (or the app opening again) does.
const PLAYED_KEY = 'kothar.intro.played'
export const introPlayed = () => sessionStorage.getItem(PLAYED_KEY) === 'true'
const markIntroPlayed = () => sessionStorage.setItem(PLAYED_KEY, 'true')

export const WELCOME = {
  title: 'Welcome to Kothar',
  prompt: 'Press any key to continue',
  /** The same line once a key was pressed but the engines aren't known yet. */
  looking: 'Looking for your agents…',
}

/**
 * When the welcome comes in, in ms from the intro's start. The heading waits for the K to settle and its light to
 * pass (FORM_MS + the shimmer), then the prompt follows a beat later. Under reduced motion the K just fades in over
 * ~400 ms, so the two follow it sooner. A key or click before then shows both at once.
 */
export const INTRO_TIMES = {
  title: FORM_MS + 800,
  prompt: FORM_MS + 1500,
  reduced: { title: 350, prompt: 800 },
}
// The heading's fade is long and soft; the prompt's a little shorter. Skipped, both come in quickly.
const TITLE_FADE = { duration: 0.8, ease: EASE_OUT }
const PROMPT_FADE = { duration: 0.7, ease: EASE_OUT }
const SKIPPED_FADE = { duration: 0.35, ease: EASE_OUT }

type Phase = 'forming' | 'title' | 'ready'

/**
 * The intro: an empty box the particles settle into as Kothar's mark, then the welcome under it, then it waits for a
 * key or click. Its own timers, not the canvas, decide when the welcome shows, so it works with no canvas at all
 * (tests, a failed context) and under reduced motion (everything just fades in, and it still waits). A key or click
 * before the prompt shows jumps to the finished screen; once it's there, the next one goes on (done). looking: a key
 * went on, but the engines aren't known yet.
 */
function Intro({ field, done, looking }: { field: Field; done: () => void; looking: boolean }) {
  const [phase, setPhase] = useState<Phase>('forming')
  const [skipped, setSkipped] = useState(false)
  // Leaving, the box goes at once (not after the section's fade), which lets the dots loosen into the swirl.
  const present = useIsPresent()
  const { mark } = field
  const run = useCallback(
    (node: HTMLElement | null) => {
      if (!node) return
      markIntroPlayed()
      const times = reducedMotion() ? INTRO_TIMES.reduced : INTRO_TIMES
      let ready = false
      let went = false
      const title = setTimeout(() => setPhase((p) => (p === 'forming' ? 'title' : p)), times.title)
      const prompt = setTimeout(() => {
        ready = true
        setPhase('ready')
      }, times.prompt)
      // A click or key: before the prompt, it jumps to the finished screen; after, it goes on. Esc is a key like any
      // other here (the dialog doesn't take it on the intro, so it never quietly skips setup); Tab, shortcuts and
      // buttons are left alone.
      const press = (event: Event) => {
        if (event instanceof KeyboardEvent && (event.key === 'Tab' || event.metaKey || event.ctrlKey || event.altKey)) return
        if (event.target instanceof Element && event.target.closest('button')) return
        if (ready) {
          if (!went) done()
          went = true
          return
        }
        clearTimeout(title)
        clearTimeout(prompt)
        ready = true
        field.skip()
        setSkipped(true)
        setPhase('ready')
      }
      window.addEventListener('keydown', press)
      window.addEventListener('pointerdown', press)
      return () => {
        clearTimeout(title)
        clearTimeout(prompt)
        window.removeEventListener('keydown', press)
        window.removeEventListener('pointerdown', press)
      }
    },
    [done, field],
  )
  const titleShown = phase !== 'forming'
  const promptShown = phase === 'ready'
  return (
    <div ref={run} className="flex flex-col items-center gap-28 text-center" data-intro data-phase={phase}>
      {/* Kothar's mark is drawn on the canvas, into this box (the K's own proportions). */}
      <div className="h-[120px] w-[156px]" aria-hidden="true">
        {present && <div ref={mark} className="size-full" data-intro-mark />}
      </div>
      <div className="flex w-full flex-col items-center gap-16">
        <m.div
          initial={false}
          animate={titleShown ? { opacity: 1, y: 0 } : { opacity: 0, y: 8 }}
          transition={skipped ? SKIPPED_FADE : TITLE_FADE}
        >
          <Dialog.Title className="display text-[22px] leading-[1.2]">{WELCOME.title}</Dialog.Title>
        </m.div>
        <m.p
          className="text-sm text-muted"
          initial={false}
          animate={promptShown ? { opacity: 1, y: 0 } : { opacity: 0, y: 4 }}
          transition={skipped ? { ...SKIPPED_FADE, delay: 0.12 } : PROMPT_FADE}
          aria-hidden={!promptShown}
          aria-live="polite"
          data-intro-prompt
        >
          {looking ? WELCOME.looking : WELCOME.prompt}
        </m.p>
      </div>
    </div>
  )
}

function Heading({ title, sub }: { title: string; sub: string }) {
  return (
    <div className="flex flex-col gap-6">
      <Dialog.Title className="display text-title leading-[1.2]">{title}</Dialog.Title>
      <p className="text-muted">{sub}</p>
    </div>
  )
}

type AiStepProps = Pick<Props, 'engines' | 'accounts' | 'connected' | 'send' | 'openSettings'> & { next: () => void }

function AiStep({ engines, accounts, connected, send, openSettings, next }: AiStepProps) {
  const accountsOf = (engine: EngineInfo) => accounts.find((a) => a.engine === engine.id)
  const ready = engines.some((e) => readiness(e, accountsOf(e)) === 'ready')
  const primary = ready
    ? undefined
    : engines.find((e) => {
        const state = readiness(e, accountsOf(e))
        return state === 'off' || (state === 'signedOut' && !!accountsOf(e))
      })?.id
  const check = useCheckAgain(engines, send)
  const { checking, checkAgain } = check
  // Back from installing or signing in: the engines are detected again as the window gets focus.
  const watchFocus = useCallback(
    (node: HTMLElement | null) => {
      if (!node || ready || !connected || checking) return
      const onFocus = () => checkAgain()
      window.addEventListener('focus', onFocus)
      return () => window.removeEventListener('focus', onFocus)
    },
    [ready, connected, checking, checkAgain],
  )
  const turnOn = (engine: EngineInfo) => send({ type: 'engine.setEnabled', engine: engine.id, enabled: true })
  return (
    <>
      <Heading title="Pick your AI" sub="Sign in to one. You can add more later." />
      <ul ref={watchFocus} className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-8" aria-label="Engines">
        {engines.map((engine) => (
          <EngineCard
            key={engine.id}
            engine={engine}
            state={readiness(engine, accountsOf(engine))}
            canSignIn={!!accountsOf(engine)}
            connected={connected}
            primary={engine.id === primary}
            signIn={() => {
              if (!engine.enabled) turnOn(engine)
              openSettings('accounts', `accounts-${engine.id}`)
            }}
            turnOn={() => turnOn(engine)}
          />
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-8">
        <CheckAgainButton check={check} connected={connected} quiet />
        <Button variant="ghost" size="small" onClick={() => openSettings('engines', 'add-acp-agent')}>
          Add another agent…
        </Button>
        <Button className="ml-auto" variant={ready ? 'primary' : 'ghost'} onClick={next}>
          {ready ? 'Continue' : 'Skip for now'}
        </Button>
      </div>
    </>
  )
}

/**
 * The community extensions Get extensions offers, in its order: a short line each, in setup's own words (the catalog's
 * descriptions run to a paragraph). One the catalog doesn't list isn't shown. The Marketplace has the rest.
 */
export const FEATURED_EXTENSIONS: { id: string; line: string }[] = [
  { id: 'home', line: 'Your assistant beside your spaces, for anything that isn’t one project.' },
  { id: 'git', line: 'Branches, changes and pull requests for your git folders.' },
  { id: 'notes', line: 'Markdown notes, shared with the spaces you pick.' },
  { id: 'browser', line: 'Agents browse in your own Chrome, with your logins.' },
  { id: 'artifacts', line: 'Pages, apps and diagrams agents make for you to open.' },
]

export const EXTENSIONS_STEP = {
  loading: 'Looking in the Marketplace…',
  offline: 'You’re offline. You can add extensions later from the Marketplace.',
  failed: 'Couldn’t load extensions. You can add them later from the Marketplace.',
}

type ExtensionsStepProps = Pick<Props, 'market' | 'connected' | 'send'> & { next: () => void }

/**
 * Get extensions: a few featured community extensions, each with Install (the Marketplace's own confirm and install, with
 * Installing… while it runs) and then Turn on… (the same confirm as the Marketplace's). The catalog is asked for only
 * as this step shows, never before; offline or when it can't load, one calm line says so and Continue still goes on.
 */
function ExtensionsStep({ market, connected, send, next }: ExtensionsStepProps) {
  const { catalog, installed = [], marketFailures, extensions = [], communityExtensions = false } = market
  const online = useOnline()
  // Installs sent from here, with how many failures each had when sent: Installing… until it's installed or fails.
  const [sent, setSent] = useState<Record<string, number>>({})
  // The catalog answer being replaced by the one asked for (Try again), so it reads as loading meanwhile.
  const [asked, setAsked] = useState<Market['catalog'] | null>(null)
  const needed = catalog === undefined || !!catalog.error
  const list = () => {
    setAsked(catalog)
    send({ type: 'marketplace.list' })
  }
  // Asked once as the step shows, and again when the connection or the computer comes back. needed stays true through
  // a failed answer, so a failure never asks again by itself.
  const ask = useCallback(
    (node: HTMLElement | null) => {
      if (!node || !connected || !online || !needed) return
      setAsked(catalog)
      send({ type: 'marketplace.list' })
    },
    // oxlint-disable-next-line react/exhaustive-deps -- with catalog as a dep each failed answer would ask again, in a loop; send only reaches the core
    [connected, online, needed],
  )
  const loading = online && (catalog === undefined || asked === catalog)
  const entries = FEATURED_EXTENSIONS.flatMap(({ id, line }) => {
    const entry = catalog?.entries?.find((e) => e.kind === 'extension' && e.id === id)
    return entry ? [{ entry, line }] : []
  })
  const problem = !online ? EXTENSIONS_STEP.offline : !loading && (catalog?.error || !entries.length) ? EXTENSIONS_STEP.failed : undefined
  const anyInstalled = entries.some(({ entry }) => installed.some((i) => i.kind === 'extension' && i.id === entry.id))
  const install = async (entry: MarketEntry) => {
    if (!(await confirm(installQuestion(entry.name, entry.latest?.uses)))) return
    const key = marketKey('extension', entry.id)
    setSent((was) => ({ ...was, [key]: marketFailures[key]?.count ?? 0 }))
    send({ type: 'market.install', kind: 'extension', id: entry.id })
  }
  return (
    <>
      <Heading title="Get extensions" sub="Add a few to start. The Marketplace has more." />
      <div ref={ask} className="flex flex-col gap-8" data-get-extensions>
        {problem ? (
          <div className="flex flex-wrap items-center gap-x-12 gap-y-6" role="status" data-extensions-problem>
            <p className="text-muted">{problem}</p>
            {online && (
              <Button variant="ghost" size="small" disabled={!connected} onClick={list}>
                Try again
              </Button>
            )}
          </div>
        ) : loading ? (
          <p className="text-muted" role="status">
            {EXTENSIONS_STEP.loading}
          </p>
        ) : (
          <ul className="flex flex-col divide-y rounded-lg border bg-bg" aria-label="Extensions">
            {entries.map(({ entry, line }) => (
              <FeaturedRow
                key={entry.id}
                entry={entry}
                line={line}
                installed={installed.some((i) => i.kind === 'extension' && i.id === entry.id)}
                info={extensions.find((e) => e.id === entry.id && e.community)}
                communityExtensions={communityExtensions}
                sentAt={sent[marketKey('extension', entry.id)]}
                failure={marketFailures[marketKey('extension', entry.id)]}
                connected={connected}
                install={() => void install(entry)}
                turnOn={(info) => void turnOnExtension(info, communityExtensions, send)}
              />
            ))}
          </ul>
        )}
      </div>
      <div className="flex justify-end">
        <Button variant={anyInstalled ? 'primary' : 'ghost'} onClick={next}>
          {anyInstalled ? 'Continue' : 'Skip for now'}
        </Button>
      </div>
    </>
  )
}

type FeaturedRowProps = {
  entry: MarketEntry
  line: string
  installed: boolean
  info?: ExtensionInfo
  communityExtensions: boolean
  /** Failures it had when Install was pressed here; undefined if it wasn't. */
  sentAt?: number
  failure?: { error: string; count: number }
  connected: boolean
  install: () => void
  turnOn: (info: ExtensionInfo) => void
}

/** One featured extension: its name over its line, and the one thing to do next on the right. */
function FeaturedRow({ entry, line, installed, info, communityExtensions, sentAt, failure, connected, install, turnOn }: FeaturedRowProps) {
  const failures = failure?.count ?? 0
  const installing = !installed && sentAt !== undefined && failures === sentAt
  const failed = !installed && sentAt !== undefined && failures > sentAt
  const on = installed && !!info?.enabled
  // Once on, what's left to know (it starts when Kothar restarts), in place of the line.
  const status = on ? extensionStatus(info, communityExtensions) : undefined
  return (
    <li className="flex min-w-0 items-center gap-12 px-14 py-12" aria-label={entry.name} data-featured={entry.id}>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <span className="font-semibold wrap-break-word">{entry.name}</span>
        <span className="text-sm text-muted">{status ?? line}</span>
        {failed && <ErrorText>Couldn’t install it. Try again, or later from the Marketplace.</ErrorText>}
      </div>
      <div className="shrink-0">
        {!installed ? (
          <Button size="small" disabled={!connected || installing} onClick={install}>
            {installing ? 'Installing…' : 'Install'}
          </Button>
        ) : on ? (
          <span className="text-sm text-green">On</span>
        ) : info ? (
          <Button size="small" variant="primary" disabled={!connected} onClick={() => turnOn(info)}>
            Turn on…
          </Button>
        ) : (
          <span className="text-sm text-muted">Installed</span>
        )}
      </div>
    </li>
  )
}

export const START_STEP = {
  title: 'Where do you want to start?',
  sub: 'Pick one. The rest is a click away later.',
  importTitle: 'Import from your setup',
  newTitle: 'Start new',
  newDetail: 'Begin with a clean slate. Make spaces as you go.',
}

type StartStepProps = { found: number; detail: string; connected: boolean; importProjects: () => void; startNew: () => void }

/**
 * Where do you want to start?: shown only when the scan found something to import. Two cards and nothing else: Import
 * from your setup opens the import over the app; Start new goes into the app as it is, with no space made.
 */
function StartStep({ found, detail, connected, importProjects, startNew }: StartStepProps) {
  return (
    <>
      <Heading title={START_STEP.title} sub={START_STEP.sub} />
      <div className="flex flex-col gap-8" data-start-step>
        {found > 0 && <Choice title={START_STEP.importTitle} detail={detail} primary disabled={!connected} onClick={importProjects} />}
        <Choice title={START_STEP.newTitle} detail={START_STEP.newDetail} primary={!found} onClick={startNew} />
      </div>
    </>
  )
}

type ChoiceProps = { title: string; detail: string; primary?: boolean; disabled?: boolean; onClick: () => void }

/** One big choice: a card the user clicks whole. */
function Choice({ title, detail, primary = false, disabled, onClick }: ChoiceProps) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      data-primary={primary || undefined}
      className={`group flex items-center gap-12 rounded-lg border p-16 text-left transition-[background-color,border-color] hover:border-accent disabled:opacity-60 ${
        primary ? 'border-accent bg-panel' : 'bg-bg'
      }`}
    >
      <span className="flex min-w-0 flex-1 flex-col gap-2">
        <span className="font-semibold">{title}</span>
        <span className="text-sm text-muted">{detail}</span>
      </span>
      <span aria-hidden="true" className="text-muted transition-transform group-hover:translate-x-2">
        ›
      </span>
    </button>
  )
}
