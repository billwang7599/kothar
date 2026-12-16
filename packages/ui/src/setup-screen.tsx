// The setup screen: what a brand-new install opens to, in place of Get started (which stays for reopening from
// Settings). One full window, a few big choices: a short intro (particles settle into Kothar's mark, then a welcome) while Kothar looks for engines
// and the user's setup, then Pick your AI (the engine cards), Pick your tools (a tile per built-in extension, all on as
// they ship; a tap switches one off), and Where to start (Import from your setup, New space, or Just chat in Home,
// which ends on You're set up with a few starter prompts).
// Every step can be skipped (Skip setup, top right, on the steps only, never on the intro). main.tsx opens it on the intro each time the app opens from its first frame, and
// the intro goes on to setup only if setup isn't done; otherwise it hands over to the workspace.
// The intro: dots drift in from the edges and settle into Kothar's mark (intro-field.ts), then the welcome and a quiet
// "Press any key to continue" fade in under it and it waits. A click or key jumps to that finished screen; another goes
// on, to Pick your AI if setup isn't done, or else straight into the workspace.
// No effects: the intro runs on timers from a ref callback, the particles run from ref callbacks, and the engines are
// checked again on window focus from another.
import { useCallback, useState } from 'react'
import { AnimatePresence, m, useIsPresent } from 'motion/react'
import { Dialog } from 'radix-ui'
import type { ChatInfo, ClientMessage, EngineAccounts, EngineInfo, ExtensionInfo } from '@kothar/core/shared'
import { Button, CHAT_NOUN, EASE_OUT, Hint } from './controls.tsx'
import { CheckAgainButton, readiness, useCheckAgain } from './engine-state.tsx'
import { EngineCard, foundText, HOME_CHAT, pickHome, SetUpCheck, setUpDone } from './get-started.tsx'
import { HOME_STARTERS, pickStarter, StarterChips } from './chat/starters.tsx'
import { setupCount, useDetectedSetup, useSuggestions } from './import-projects.tsx'
import { createField, FORM_MS, reducedMotion, type Field } from './intro-field.ts'

export type SetupStep = 'intro' | 'ai' | 'tools' | 'start' | 'done'
const STEPS: SetupStep[] = ['ai', 'tools', 'start']
// A crossfade between two whole screens starts from rest, so it eases in and out (--ease-in-out), not out only.
const LEAVE_FADE = { duration: 0.7, ease: 'easeInOut' } as const

type Props = {
  open: boolean
  engines: EngineInfo[]
  accounts: EngineAccounts[]
  chats: ChatInfo[]
  extensions: ExtensionInfo[]
  connected: boolean
  send: (m: ClientMessage) => void
  /** done: the user went through to the end (Get started needn't open again); false: skipped. */
  close: (done: boolean) => void
  openSettings: (page: string, anchor?: string) => void
  newSpace: () => void
  importProjects?: () => void
  openChat: (chatId: string) => void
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
  const decided = step === 'intro' && introDone && props.engines.length > 0
  const intoWorkspace = decided && setUpDone(props.engines, props.accounts, props.chats)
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

function Steps({ engines, accounts, chats, extensions, connected, send, close, field, step, shown, setStep, introDone, endIntro, ...actions }: StepsProps) {
  const endTheIntro = useCallback(() => endIntro(true), [endIntro])
  const leave = useCallback((node: HTMLElement | null) => {
    if (node) close(true)
  }, [close])
  const next = () => setStep(STEPS[STEPS.indexOf(shown as SetupStep) + 1] ?? step)
  const finish = (then: () => void) => {
    close(true)
    then()
  }
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {/* The bar keeps its height on the intro, where it's empty, so the steps don't shift when it fills. */}
      <div className="flex min-h-36 items-center justify-end gap-8 px-16 pt-12">
        {/* Skip setup belongs to the steps: the intro shows only the mark, the welcome and its prompt. */}
        {(shown === 'ai' || shown === 'tools' || shown === 'start') && (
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
            {(shown === 'ai' || shown === 'tools' || shown === 'start') && <StepDots step={shown} />}
            {shown === 'intro' && <Intro field={field} done={endTheIntro} looking={introDone} />}
            {shown === 'leave' && <span ref={leave} hidden />}
            {shown === 'ai' && (
              <AiStep engines={engines} accounts={accounts} connected={connected} send={send} next={next} {...actions} />
            )}
            {shown === 'tools' && <ToolsStep extensions={extensions} connected={connected} send={send} next={next} />}
            {shown === 'start' && (
              <StartStep
                chats={chats}
                connected={connected}
                send={send}
                newSpace={() => finish(actions.newSpace)}
                importProjects={actions.importProjects && (() => finish(actions.importProjects!))}
                chatInHome={() => {
                  // Home stays behind the screen for the set-up moment, which hands over to it.
                  pickHome()
                  actions.openChat(HOME_CHAT)
                  setStep('done')
                }}
              />
            )}
            {shown === 'done' && (
              <Done
                connected={connected}
                start={(prompt) =>
                  finish(() => {
                    actions.openChat(HOME_CHAT)
                    if (prompt) pickStarter(HOME_CHAT, prompt)
                  })
                }
              />
            )}
          </m.section>
        </AnimatePresence>
      </div>
    </div>
  )
}

/** Where setup is: a dot per step, the current one a longer accent bar, over the step's heading. */
function StepDots({ step }: { step: SetupStep }) {
  return (
    <ol className="-mb-8 flex gap-6" aria-label="Setup steps" data-step-dots>
      {STEPS.map((s) => (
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

/** You're set up: a tick that draws itself, then a few things to ask Home, or just start. */
function Done({ connected, start }: { connected: boolean; start: (prompt?: string) => void }) {
  return (
    <div className="flex flex-col items-center gap-16 text-center" data-set-up>
      <SetUpCheck size={72} />
      <div className="flex flex-col gap-6">
        <Dialog.Title className="display text-title leading-[1.2]">You’re set up</Dialog.Title>
        <p className="text-muted">Try one of these, or just start typing.</p>
      </div>
      <StarterChips chatId={HOME_CHAT} starters={HOME_STARTERS} disabled={!connected} onPick={(starter) => start(starter.prompt)} />
      <Button variant="primary" onClick={() => start()}>
        Start chatting
      </Button>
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

type ToolsStepProps = Pick<Props, 'extensions' | 'connected' | 'send'> & { next: () => void }

/** A tile per built-in extension the user can switch: on as it ships, a tap switches it. */
function ToolsStep({ extensions, connected, send, next }: ToolsStepProps) {
  const tiles = extensions.filter((e) => !e.community && !e.alwaysOn && !e.loadError)
  return (
    <>
      <Heading title="Pick your tools" sub="Keep what you’ll use. Change it any time in Settings." />
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-8" aria-label="Extensions">
        {tiles.map((extension) => (
          <li key={extension.id} className="flex">
            <Hint text={extension.description.trim()}>
              <button
                type="button"
                aria-pressed={extension.enabled}
                disabled={!connected}
                onClick={() => send({ type: 'extension.setEnabled', extensionId: extension.id, enabled: !extension.enabled })}
                className={`flex min-h-56 flex-1 items-center gap-10 rounded-lg border p-12 text-left transition-[background-color,border-color,opacity] disabled:opacity-60 ${
                  extension.enabled ? 'border-accent bg-panel' : 'bg-bg text-muted'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`grid size-18 shrink-0 place-items-center rounded-full border text-xs transition-colors ${
                    extension.enabled ? 'border-accent bg-accent text-on-accent' : ''
                  }`}
                >
                  {extension.enabled ? '✓' : ''}
                </span>
                <span className="min-w-0 font-semibold wrap-break-word">{extension.name}</span>
              </button>
            </Hint>
          </li>
        ))}
      </ul>
      <div className="flex justify-end">
        <Button variant="primary" onClick={next}>
          Continue
        </Button>
      </div>
    </>
  )
}

type StartStepProps = Pick<Props, 'chats' | 'connected' | 'send'> & {
  newSpace: () => void
  importProjects?: () => void
  chatInHome: () => void
}

function StartStep({ chats, connected, send, newSpace, importProjects, chatInHome }: StartStepProps) {
  const suggestions = useSuggestions(!!importProjects, connected, send)
  const setup = useDetectedSetup()
  const projects = suggestions?.length ?? 0
  const found = importProjects ? projects + setupCount(setup) : 0
  const home = chats.some((c) => c.id === HOME_CHAT)
  return (
    <>
      <Heading title="Where do you want to start?" sub="Pick one. The rest is a click away later." />
      <div className="flex flex-col gap-8">
        {found > 0 && (
          <Choice title="Import from your setup" detail={foundText(projects, setup)} primary disabled={!connected} onClick={importProjects!} />
        )}
        <Choice
          title={`New ${CHAT_NOUN.one}`}
          detail="A folder you work in, with its own agent and history."
          primary={!found}
          disabled={!connected}
          onClick={newSpace}
        />
        {home && <Choice title="Just chat in Home" detail="No folder needed. Ask anything." disabled={!connected} onClick={chatInHome} />}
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
