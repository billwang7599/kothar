// The setup screen: Kothar's one first-run surface, what a brand-new install opens to; Settings → Engines and the
// command palette's Setup reopen it on Pick your AI. One full window, a few big choices: a short intro (particles turn in a ring, then form Kothar's mark, then a welcome) while
// Kothar looks for engines and the user's setup, then Pick your AI (the engine cards: install, sign in), the one thing
// setup is for, then Where do you want to start? (Import from your setup, or Start new), only when the import scan found
// something to bring over. Leaving the last step shown lands in the app; setup never makes a space or opens New space
// itself. Memory and Home aren't choices here: they're part of Kothar. Community extensions and other agents (ACP) wait
// for Settings and the Marketplace. It reads nothing from the network.
// Every step can be skipped (Pick your AI's Skip for now, or Esc; never on the intro). main.tsx opens it on the intro each time the app opens from its first frame, and
// the intro goes on to setup only if setup isn't done; otherwise it hands over to the workspace.
// The intro: dots gather into a turning ring until the core has answered, then form Kothar's mark (intro-field.ts), and
// the welcome fades in under it. When setup is next, a quiet "Press any key to continue" follows and it waits: a click or key jumps to that
// finished screen, and another goes on to Pick your AI. When setup is done there's no prompt and no wait: half a second
// after the K settles it goes on into the workspace by itself (a key goes on sooner). Going on plays the intro in reverse: the
// K and the words break back into dots, which draw the next screen's hairlines (lines) or drift off (dissolve), and then
// the canvas goes for good. Reduced motion: a plain crossfade.
// Leaving setup for the app (Start new, Import from your setup, or Continue on Pick your AI with nothing to import) plays
// the same hand-off: the step's heading, words and cards' outlines break into dots that draw the app's hairlines, then
// the screen fades out over the app. Import opens over the app once that's done.
// No effects: the intro runs on timers from a ref callback, the particles run from ref callbacks, the engines are
// checked again on window focus from another, and Pick your AI asks the core (on this Mac, never the network) what there is to import from another.
import { useCallback, useRef, useState } from 'react'
import { AnimatePresence, m, useIsPresent, type Transition } from 'motion/react'
import { Dialog } from 'radix-ui'
import type { ClientMessage, EngineAccounts, EngineInfo, ChatInfo, FirstRunState } from '@kothar/core/shared'
import { Button, CARD_LIFT, EASE_OUT } from './controls.tsx'
import { CheckAgainButton, readiness, useCheckAgain } from './engine-state.tsx'
import { EngineCard, foundText, opensWorkspace } from './setup-parts.tsx'
import { settingAnchor } from './settings/search.ts'
import { setupCount, useDetectedSetup, useSuggested } from './setup-store.ts'
import { markIntroPlayed, saveSetupStep } from './setup-session.ts'
import { earlyKeysLapse, forgetEarlyKeys, introUsed, keepEarlyKeys } from './early-keys.ts'
import { holdIdle } from './idle-gate.ts'
import { introRests } from './intro-news.ts'
import { createField, EXIT_MS, FORM_MS, hairlines, onGoOn, REVEAL_FADE, reducedMotion, ringStart, type ExitVariant, type Field } from './intro-field.ts'
import { RING } from './intro-ring.ts'
import { BY_FINGER } from './layout.ts'
import { FILL_COLUMN, STACK_FILL } from './shared-classes.ts'
import { signsInElsewhere } from './sign-in-again.tsx'
import { engineName } from './state.ts'

export type SetupStep = 'intro' | 'ai' | 'start'
/** The steps shown: Where to start only when there's something to import (or it's already showing). */
const stepsShown = (start: boolean): SetupStep[] => (start ? ['ai', 'start'] : ['ai'])
// Leaving a step for the app without dots to carry the eye over: the step's words go first, over the screen's own solid
// ground, then the ground, so the two screens' words never show on top of each other. Reduced motion: one short fade.
const WORDS_GO_MS = 120
const GROUND_FADE = { delay: WORDS_GO_MS / 1000, duration: 0.24, ease: 'easeInOut' } as const
const REDUCED_FADE = { duration: 0.15, ease: 'easeInOut' } as const
// How the screen goes. drawn: dots have drawn the app's lines, and it fades while they hold.
const LEAVE = { gone: (drawn: boolean) => ({ opacity: 0, transition: reducedMotion() ? REDUCED_FADE : drawn ? REVEAL_FADE : GROUND_FADE }) }

/**
 * How the intro goes: its K and words break into dots that stream to the next screen's hairlines and draw them
 * ('lines'), or drift out and fade ('dissolve'). One constant, to compare the two; a build can set
 * VITE_KOTHAR_INTRO_EXIT=dissolve to record the other.
 */
export const INTRO_EXIT: ExitVariant = import.meta.env.VITE_KOTHAR_INTRO_EXIT === 'dissolve' ? 'dissolve' : 'lines'

/**
 * Where the intro's exit is. none: not going yet. gathering: the dots are loose and the first step is mounted, held
 * invisible, to be measured for them. revealed: the next screen is fading in over the last of the dots. over: the
 * canvas has gone. plain: there was no particle exit (reduced motion, no canvas), so the screens just crossfade.
 */
type IntroExit = 'none' | 'gathering' | 'revealed' | 'over' | 'plain'

/**
 * Where the hand-off from the last step into the app is. none: not leaving. playing: the step's dots are on their way to
 * the app's lines. revealed: the screen is fading out over the app. over: the canvas has gone.
 */
type Handoff = 'none' | 'playing' | 'revealed' | 'over'
const handingOff = (handoff: Handoff) => handoff === 'playing' || handoff === 'revealed'

type Props = {
  open: boolean
  engines: EngineInfo[]
  accounts: EngineAccounts[]
  chats: ChatInfo[]
  /** Setup's own state from the main folder's settings.json: undefined in an empty one. */
  setup?: FirstRunState
  connected: boolean
  send: (m: ClientMessage) => void
  /** done: the user went through to the end (remembered, so the next launch goes straight to the app); false: skipped. */
  close: (done: boolean) => void
  openSettings: (page: string, anchor?: string) => void
  /** Opens Import from your setup, over the app. */
  importProjects?: () => void
  /** Starts on this step (tests); the intro otherwise. */
  start?: SetupStep
  /** Opens at once, with no fade in: at launch, so the app never shows under it first. */
  instant?: boolean
}

export function SetupScreen({ open, close: closeScreen, instant, start = 'intro', ...props }: Props) {
  // Where setup is lives here, above the part that mounts only while the screen is open. Settings opened from it (to
  // add an account, or fix an agent) closes the screen for a while; coming back, it's on the same step, and the intro, which
  // plays once per launch, doesn't play again.
  const [step, setStepShown] = useState<SetupStep>(start)
  // Each step the user reaches is remembered for the window, so a reload partway through comes back to it.
  const setStep = useCallback((next: SetupStep) => {
    saveSetupStep(next)
    setStepShown(next)
  }, [])
  const close = useCallback(
    (done: boolean) => {
      saveSetupStep(undefined)
      earlyKeysLapse()
      closeScreen(done)
    },
    [closeScreen],
  )
  const [introDone, setIntroDone] = useState(start !== 'intro')
  const [exit, setExit] = useState<IntroExit>('none')
  const [handoff, setHandoff] = useState<Handoff>('none')
  // The intro lasts until it goes on (a key, or by itself into the workspace) and the core has said which engines there are. Then it's setup if
  // setup isn't done yet, or else straight into the workspace: the intro leaves as it would for setup (its dots let
  // go) while the screen fades out over the app. Once it has gone on to setup, setup it stays.
  // Into the workspace: setup was gone through to the end before (it makes no space), or there's a space from before
  // setup ended without one, and an engine is on, ready or not: a signed-out one signs in from the banner over the
  // chat, not here (setup-parts.tsx opensWorkspace).
  // Where the intro leads, once the core has listed its engines. Into the workspace, the intro doesn't wait for a key:
  // it goes on by itself a moment after the K settles (Intro).
  const heading = step === 'intro' && props.engines.length > 0 ? (opensWorkspace(props.engines, props.chats, props.setup) ? 'app' : 'ai') : undefined
  // Decided, the intro plays its exit (Intro starts it); the next screen comes once the exit says so.
  const going = introDone ? heading : undefined
  if (going === 'ai' && exit !== 'none') setStepShown('ai')
  const shown: SetupStep | 'leave' = going && exit !== 'none' ? (going === 'app' ? 'leave' : 'ai') : step
  // The particles live only in the intro and its exit: once it's over, the canvas is gone and nothing draws or idles.
  const particles = shown === 'intro' || exit === 'gathering' || exit === 'revealed' || handingOff(handoff)
  // Going, whether the dots have drawn the app's lines, which the screen then fades out under (LEAVE).
  const drawn = handoff === 'revealed' || (shown === 'leave' && (exit === 'revealed' || exit === 'over'))
  // Back from Settings it shows at once, under Settings' own fade, so the app never shows between the two.
  const [opened, setOpened] = useState<'not yet' | 'open' | 'back'>('not yet')
  if (open && opened === 'not yet') setOpened('open')
  if (!open && opened === 'open') setOpened('back')
  return (
    <Dialog.Root open={open} onOpenChange={(open) => open || close(false)}>
      {/* custom reaches the leaving screen as it is now; its own props are those of its last draw while open. */}
      <AnimatePresence custom={drawn}>
        {open && (
          <Dialog.Portal forceMount>
            <Dialog.Content
              forceMount
              asChild
              aria-describedby={undefined}
              // On the intro, Esc is "any key" (Intro's own listener): it finishes the animation, then goes on. On the
              // steps it closes setup as skipped.
              // During a hand-off into the app, Esc is a key like any other: it jumps to the end, never skipping setup.
              onEscapeKeyDown={(e) => (shown === 'intro' || exit === 'gathering' || exit === 'revealed' || handingOff(handoff)) && e.preventDefault()}
              onOpenAutoFocus={(e) => {
                // The screen itself takes focus, so no choice looks picked as it opens.
                e.preventDefault()
                ;(e.currentTarget as HTMLElement).focus()
              }}
            >
              <m.div
                tabIndex={-1}
                // Enter on the screen itself (focus is put there so no choice looks picked) goes on once an AI is
                // Ready, as Continue does; on a focused button or field, Enter stays theirs.
                onKeyDown={(e) => {
                  if (e.key !== 'Enter' || e.target !== e.currentTarget || e.nativeEvent.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
                  const go = e.currentTarget.querySelector<HTMLButtonElement>('[data-setup-continue]:not(:disabled)')
                  if (!go) return
                  e.preventDefault()
                  go.click()
                }}
                data-setup-screen
                className="surface-over fixed inset-0 z-50 flex flex-col overflow-hidden bg-bg text-text outline-none"
                initial={{ opacity: instant || opened === 'back' ? 1 : 0 }}
                animate={{ opacity: 1 }}
                variants={LEAVE}
                exit="gone"
              >
                <Screen
                  close={close}
                  step={step}
                  shown={shown}
                  setStep={setStep}
                  introDone={introDone}
                  endIntro={setIntroDone}
                  heading={heading}
                  going={going}
                  exit={exit}
                  setExit={setExit}
                  handoff={handoff}
                  setHandoff={setHandoff}
                  particles={particles}
                  {...props}
                />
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
  /** Where the intro leads, once the engines are known. */
  heading: 'ai' | 'app' | undefined
  /** Where the intro is going, once it went on (a key, or by itself into the app) and the engines are known. */
  going: 'ai' | 'app' | undefined
  exit: IntroExit
  setExit: (exit: IntroExit) => void
  handoff: Handoff
  setHandoff: (handoff: Handoff) => void
  /** Whether the canvas is there: the intro and its exit, and the hand-off into the app, only. */
  particles: boolean
}

/** The particle field and the steps over it. Mounted while the screen is open, so each opening gets a fresh field. */
function Screen(props: Omit<Props, 'open' | 'start' | 'instant'> & StepState) {
  const [field] = useState<Field>(createField)
  const { canvas } = field
  return (
    <>
      {props.particles && <canvas ref={canvas} aria-hidden="true" className="pointer-events-none absolute inset-0 size-full text-accent" data-intro-canvas />}
      <Steps field={field} {...props} />
    </>
  )
}

type StepsProps = Omit<Props, 'open' | 'start' | 'instant'> & StepState & { field: Field }

function Steps(props: StepsProps) {
  const { engines, accounts, connected, send, close, field, shown: current, setStep, introDone, endIntro, heading, going, exit, setExit } = props
  const { handoff, setHandoff, openSettings, importProjects } = props
  const endTheIntro = useCallback(() => {
    // The workspace is laid out with it if it isn't yet (intro-news.ts), before the dots set off for its lines.
    introRests()
    endIntro(true)
  }, [endIntro])
  // The first step, held invisible while the dots gather on its heading and its cards' outlines: measured as it mounts.
  const held = exit === 'gathering'
  // Leaving for the app, the step can't be clicked or focused: a click or key then only jumps the hand-off to its end.
  const leaving = handingOff(handoff)
  const gather = useCallback(
    (node: HTMLElement | null) => {
      if (node?.parentElement) field.target(hairlines(node.parentElement))
    },
    [field],
  )
  const leave = useCallback((node: HTMLElement | null) => {
    if (node) close(true)
  }, [close])
  // What there is to import from the user's other agent apps: asked once Pick your AI shows, so it's known by the time
  // Where to start would come.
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
  // The next step, or out of setup into the app after the last. Pick your AI goes on to Where to start unless the scan
  // has answered with nothing (an answer still to come, Where to start waits for it).
  const next = () => {
    const after = steps[steps.indexOf(shown as SetupStep) + 1] ?? (shown === 'ai' && !(answered && found === 0) && importProjects ? 'start' : undefined)
    if (after) setStep(after)
    else finish()
  }
  // Into the app: the step's text and lines break into dots that draw the app's lines (the canvas mounts for it, and
  // `handOff` starts it as the step re-renders), then the screen fades out over the app and `then` runs (Import opens
  // over the app). Reduced motion, or nothing to play it on: a plain crossfade, and `then` at once.
  const then = useRef<(() => void) | undefined>(undefined)
  const finish = (after?: () => void) => {
    if (reducedMotion()) {
      close(true)
      after?.()
      return
    }
    then.current = after
    setHandoff('playing')
  }
  const handOff = useCallback(
    (node: HTMLElement | null) => {
      const section = node?.parentElement
      if (!section) return
      const after = () => {
        const run = then.current
        then.current = undefined
        run?.()
      }
      const played = field.handoff({
        from: section,
        words: [...section.querySelectorAll<HTMLElement>('[data-handoff-text]')],
        targets: () => hairlines(document, '[data-setup-screen]'),
        reveal: () => {
          setHandoff('revealed')
          close(true)
        },
        end: () => {
          setHandoff('over')
          after()
        },
      })
      if (played) return
      setHandoff('none')
      close(true)
      after()
    },
    // oxlint-disable-next-line react/exhaustive-deps -- started once per hand-off; setHandoff is a state setter
    [field, close],
  )
  const present = useIsPresent()
  return (
    <div
      className={FILL_COLUMN}
      style={present || reducedMotion() ? undefined : { opacity: 0, transition: `opacity ${WORDS_GO_MS}ms ease-out` }}
      data-setup-words
    >
      {/* One way past setup, not two: Pick your AI's own Skip for now (Continue once an AI is ready), beside Check
          again, and Esc. A Skip setup in the corner as well read as a second, different exit. */}
      <div className="flex min-h-0 flex-1 overflow-y-auto">
        <AnimatePresence mode="wait" initial={false} custom={exit}>
          <m.section
            key={shown}
            className="m-auto flex w-[min(640px,100%)] flex-col gap-20 px-20 py-24"
            custom={exit}
            variants={SECTION}
            initial="enter"
            animate={held ? 'held' : leaving ? 'broken' : 'shown'}
            exit="leave"
            // Held, it can't be clicked or focused: a click then only jumps the exit to its end.
            inert={held || leaving || undefined}
          >
            {held && <span ref={gather} hidden />}
            {handoff === 'playing' && <span ref={handOff} hidden />}
            {/* The step dots belong to the step: over its heading, in its column, coming and going with it, so they
                never sit apart in a corner or jump as the next step's column settles. */}
            {(shown === 'ai' || shown === 'start') && <span ref={scan} hidden />}
            {(shown === 'ai' || shown === 'start') && <StepDots steps={steps} step={shown} />}
            {shown === 'intro' && <Intro field={field} done={endTheIntro} looking={introDone} heading={heading} going={going} setExit={setExit} />}
            {shown === 'leave' && <span ref={leave} hidden />}
            {shown === 'ai' && (
              <AiStep engines={engines} accounts={accounts} connected={connected} send={send} next={next} openSettings={openSettings} />
            )}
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

/**
 * The steps' comings and goings. Normally a step rises in and the last one rises out. After the intro's particles the
 * intro leaves at once (its K and words are already dots), and the next step fades in where it will stay, with no rise,
 * so the lines the dots drew sit exactly on its own. Held, it's there to be measured but not yet seen.
 */
const particlesPlaying = (exit: IntroExit) => exit === 'gathering' || exit === 'revealed'
const SECTION = {
  enter: (exit: IntroExit) => (particlesPlaying(exit) && INTRO_EXIT === 'lines' ? { opacity: 0, y: 0 } : { opacity: 0, y: particlesPlaying(exit) ? 8 : 12 }),
  held: { opacity: 0, y: 0 },
  // Leaving for the app: the step gives way to its dots, as the intro's words do.
  broken: { opacity: 0, y: 0, transition: { duration: EXIT_MS.break / 1000, ease: 'easeInOut' as const } },
  shown: (exit: IntroExit) => (particlesPlaying(exit) ? { opacity: 1, y: 0, transition: REVEAL_FADE } : { opacity: 1, y: 0 }),
  leave: (exit: IntroExit) => (particlesPlaying(exit) ? { opacity: 0, transition: { duration: 0 } } : { opacity: 0, y: -12 }),
}

/**
 * Where setup is: a dot per step shown, the current one a longer accent bar, over the step's heading. With a single step
 * there's nothing to count, so the dots keep their room but don't show (and nothing shifts if a second step turns up).
 */
function StepDots({ steps, step }: { steps: SetupStep[]; step: SetupStep }) {
  const alone = steps.length < 2
  return (
    <ol className={`-mb-8 flex gap-6 ${alone ? 'invisible' : ''}`} aria-label="Setup steps" aria-hidden={alone || undefined} data-step-dots>
      {steps.map((s) => (
        <li key={s} aria-current={s === step ? 'step' : undefined} className={`h-4 rounded-full ${s === step ? 'w-20 bg-accent' : 'w-8 bg-border'}`} />
      ))}
    </ol>
  )
}

export { introPlayed } from './setup-session.ts'

/** The welcome, in Kothar's voice, and the one quiet line under it that says how to go on (by a tap where there are no keys). */
export const WELCOME = {
  title: 'Welcome to Kothar',
  prompt: BY_FINGER ? 'Tap to continue' : 'Press any key to continue',
  /** The same line once a key was pressed but the engines aren't known yet. */
  looking: 'Looking for your agents…',
}

/**
 * How long the ring waits for the core to say which engines there are, in ms from the intro's first frame. After that the
 * K forms regardless, and a key says Kothar is still looking.
 */
export const RING_WAIT_MS = 5000

/**
 * When the welcome comes in, in ms from the ring's breaking up. Into setup: the heading waits for the K to settle and its
 * light to pass (FORM_MS + the shimmer), then the prompt follows a beat later. Into the workspace there's no prompt:
 * the heading comes in under the light (`early`), and the intro goes on by itself at `go`, half a second after the
 * light has passed. Under reduced motion the still ring just fades to the K over ~400 ms, so all of it follows sooner. A key or click
 * before then shows the finished screen at once (and, into the workspace, goes on).
 */
export const INTRO_TIMES = {
  title: FORM_MS + 800,
  prompt: FORM_MS + 1500,
  early: FORM_MS + 300,
  go: FORM_MS + 1200,
  reduced: { title: 350, prompt: 800, early: 350, go: 900 },
}
// The heading's fade is long and soft; the prompt's a little shorter. Skipped, both come in quickly.
const TITLE_FADE = { duration: 0.8, ease: EASE_OUT }
const PROMPT_FADE = { duration: 0.7, ease: EASE_OUT }
const SKIPPED_FADE = { duration: 0.35, ease: EASE_OUT }
// Going on, the words give way to their dots as quickly as the K does (EXIT_MS.break).
const BREAK_FADE = { duration: EXIT_MS.break / 1000, ease: 'easeInOut' } as const

/** forming: the ring, then the K. */
type Phase = 'forming' | 'title' | 'ready'

/**
 * The intro: the particles' ring, then an empty box they settle into as Kothar's mark, then the welcome under it. The ring
 * breaks up once the engines are known (RING_WAIT_MS at most) and it has been there long enough to be seen (RING.least). Into setup (heading
 * 'ai', or not known yet) it then waits for a key or click under "Press any key to continue". Into the workspace
 * (heading 'app': setup is done) it shows no prompt and waits for nothing: it goes on by itself a moment after the K
 * settles. Its own timers, not the canvas, decide all of it, so it works with no canvas at all (tests, a failed
 * context) and under reduced motion (everything just fades in, by the same rule). A key or click before the prompt
 * shows jumps to the finished screen, or into the workspace goes on at once; once the prompt is there, the next one goes
 * on (done). looking: a key went on, but the engines aren't known yet. going: where it goes, once known: then it plays
 * its exit, the K and the words breaking into dots (the field), and tells the screen how far that has got (setExit).
 */
type IntroProps = {
  field: Field
  done: () => void
  looking: boolean
  heading: 'ai' | 'app' | undefined
  going: 'ai' | 'app' | undefined
  setExit: (exit: IntroExit) => void
}

function Intro({ field, done, looking, heading, going, setExit }: IntroProps) {
  const [phase, setPhase] = useState<Phase>('forming')
  const [skipped, setSkipped] = useState(false)
  // Into the workspace: once the K has settled (settled), the intro goes on by itself.
  const [settled, setSettled] = useState(false)
  const intoApp = heading === 'app'
  // Read by the key listener, set up once at mount: whether a key now goes straight on.
  const intoAppNow = useRef(intoApp)
  // oxlint-disable-next-line react/refs -- the latest value, for the key listener
  intoAppNow.current = intoApp
  // Once the engines are known the ring may break up: set while it's waiting for that (run).
  const known = useRef({ engines: false, then: () => {} }).current
  const enginesKnown = useCallback(
    (node: HTMLElement | null) => {
      if (!node) return
      known.engines = true
      known.then()
    },
    [known],
  )
  // The words hand over to their dots: they go almost at once, as the dots come in where they were.
  const [broken, setBroken] = useState(false)
  const title = useRef<HTMLHeadingElement>(null)
  const prompt = useRef<HTMLParagraphElement>(null)
  // Mounts once it's known where the intro goes: the exit starts then, from what's on screen now.
  const begin = useCallback(
    (node: HTMLElement | null) => {
      if (!node || !going) return
      // Setup has no message box: what was typed under the intro was for nothing there.
      if (going === 'ai') forgetEarlyKeys()
      const played = field.exit({
        variant: INTRO_EXIT,
        words: [title.current, prompt.current],
        // Into the app, its lines are already there under the screen; into setup, Pick your AI is measured as it mounts.
        targets: going === 'app' ? () => hairlines(document, '[data-setup-screen]') : undefined,
        gather: () => setExit('gathering'),
        reveal: () => setExit('revealed'),
        end: () => setExit('over'),
      })
      if (played) setBroken(true)
      else setExit('plain')
    },
    // oxlint-disable-next-line react/exhaustive-deps -- started once, when where it goes is first known
    [going],
  )
  // Leaving, the box goes at once (not after the section's fade), which lets the dots loosen into the swirl.
  const present = useIsPresent()
  const { mark } = field
  const run = useCallback(
    (node: HTMLElement | null) => {
      if (!node) return
      markIntroPlayed()
      keepEarlyKeys()
      const times = reducedMotion() ? INTRO_TIMES.reduced : INTRO_TIMES
      // The window's idle-time loads wait while the intro plays (idle-gate.ts): until it waits for a key, or goes (its
      // exit holds them on until the canvas has gone).
      const release = holdIdle()
      let ready = false
      let went = false
      const timers: ReturnType<typeof setTimeout>[] = []
      const after = (ms: number, then: () => void) => void timers.push(setTimeout(then, ms))
      const stopTimers = () => {
        known.then = () => {}
        timers.splice(0).forEach(clearTimeout)
      }
      // The ring breaks up: the welcome's times count from here.
      const form = () => {
        stopTimers()
        field.form()
        const showTitle = () => setPhase((p) => (p === 'forming' ? 'title' : p))
        after(times.title, showTitle)
        after(times.prompt, () => {
          ready = true
          setPhase('ready')
          if (!intoAppNow.current) release()
        })
        // Into the workspace (known by then), the heading comes in under the light rather than after it.
        after(times.early, () => intoAppNow.current && showTitle())
        after(times.go, () => setSettled(true))
      }
      // A ring the page before drew has been there a while already.
      after(Math.max(0, ringStart() + RING.least - performance.timeOrigin - performance.now()), () => {
        if (known.engines) form()
        else known.then = form
      })
      after(RING_WAIT_MS, form)
      // A click or key: before the prompt, it jumps to the finished screen; after, it goes on. Into the workspace it
      // goes on at once. Esc is a key like any other here (the dialog doesn't take it on the intro, so it never quietly
      // skips setup); Tab, shortcuts and buttons are left alone.
      const stopListening = onGoOn((event) => {
        const goes = ready || intoAppNow.current
        if (goes && went) return
        introUsed(event)
        if (goes) {
          went = true
          done()
          return
        }
        stopTimers()
        ready = true
        field.skip()
        setSkipped(true)
        setPhase('ready')
        setSettled(true)
        if (!intoAppNow.current) release()
      })
      return () => {
        stopTimers()
        release()
        stopListening()
      }
    },
    [done, field, known],
  )
  // Mounts once the K has settled when the intro leads into the workspace: it goes on, with no key.
  const goOn = useCallback((node: HTMLElement | null) => void (node && done()), [done])
  const titleShown = phase !== 'forming'
  // Into the workspace there's nothing to press: the prompt never shows.
  const promptShown = phase === 'ready' && !intoApp
  /** How the welcome's lines come in, from `y` px below, and go with their dots. */
  const comes = (shown: boolean, y: number, fade: Transition) => ({
    initial: false,
    animate: { opacity: shown && !broken ? 1 : 0, y: shown || broken ? 0 : y },
    transition: broken ? BREAK_FADE : fade,
  })
  return (
    <div ref={run} className="flex flex-col items-center gap-28 text-center" data-intro data-phase={phase} data-exit={broken || undefined}>
      {heading && <span ref={enginesKnown} hidden />}
      {going && <span ref={begin} hidden />}
      {intoApp && settled && !going && <span ref={goOn} hidden />}
      {/* Kothar's mark is drawn on the canvas, into this box (the K's own proportions). */}
      <div className="h-[120px] w-[156px]" aria-hidden="true">
        {present && <div ref={mark} className="size-full" data-intro-mark />}
      </div>
      <div className="flex w-full flex-col items-center gap-16">
        <m.div {...comes(titleShown, 8, skipped ? SKIPPED_FADE : TITLE_FADE)}>
          <Dialog.Title ref={title} className="display text-[22px] leading-[1.2]">
            {WELCOME.title}
          </Dialog.Title>
        </m.div>
        <m.p
          ref={prompt}
          className="text-sm text-muted"
          {...comes(promptShown, 4, skipped ? { ...SKIPPED_FADE, delay: 0.12 } : PROMPT_FADE)}
          aria-hidden={!promptShown}
          aria-live="polite"
          data-intro-prompt
        >
          {looking && !going ? WELCOME.looking : WELCOME.prompt}
        </m.p>
      </div>
    </div>
  )
}

function Heading({ title, sub }: { title: string; sub: string }) {
  return (
    <div className="flex flex-col gap-6">
      <Dialog.Title className="display text-title leading-[1.2]" data-hairline="text">
        {title}
      </Dialog.Title>
      <p className="text-muted" data-handoff-text>
        {sub}
      </p>
    </div>
  )
}

type AiStepProps = Pick<Props, 'engines' | 'accounts' | 'connected' | 'send' | 'openSettings'> & { next: () => void }

function AiStep({ engines, accounts, connected, send, openSettings, next }: AiStepProps) {
  const accountsOf = (engine: EngineInfo) => accounts.find((a) => a.engine === engine.id)
  const ready = engines.some((e) => readiness(e, accountsOf(e)) === 'ready')
  // The one engine that's installed and signed in needs no picking: it's ticked, and Continue turns it on.
  const usable = engines.filter((e) => ['off', 'ready'].includes(readiness(e, accountsOf(e))))
  const picked = !ready && usable.length === 1 ? usable[0]!.id : undefined
  const goes = ready || !!picked
  const sub = picked
    ? `${engineName(usable[0])} is ready to use. You can add more later.`
    : usable.length
      ? 'Turn on one. You can add more later.'
      : 'Kothar works with an AI you already have. Pick one to set up.'
  const goOn = () => {
    if (picked) send({ type: 'engine.setEnabled', engine: picked, enabled: true })
    next()
  }
  const primary = goes
    ? undefined
    : engines.find((e) => {
        const state = readiness(e, accountsOf(e))
        return state === 'off' || (state === 'signedOut' && !!accountsOf(e) && !signsInElsewhere(accountsOf(e)))
      })?.id
  // The Not installed card that's open on how to install it: one at a time.
  const [opened, setOpened] = useState<string>()
  const check = useCheckAgain(engines, send)
  const { checking, checkAgain } = check
  // Back from installing or signing in: the engines are detected again as the window gets focus.
  const watchFocus = useCallback(
    (node: HTMLElement | null) => {
      if (!node || (ready && !opened) || !connected || checking) return
      const onFocus = () => checkAgain()
      window.addEventListener('focus', onFocus)
      return () => window.removeEventListener('focus', onFocus)
    },
    [ready, opened, connected, checking, checkAgain],
  )
  return (
    <>
      <Heading title="Pick your AI" sub={sub} />
      <ul ref={watchFocus} className="flex flex-col gap-8" aria-label="Engines">
        {engines.map((engine) => (
          <EngineCard
            key={engine.id}
            engine={engine}
            accounts={accountsOf(engine)}
            connected={connected}
            primary={engine.id === primary}
            picked={engine.id === picked}
            open={engine.id === opened}
            toggle={() => setOpened(engine.id === opened ? undefined : engine.id)}
            send={(m) => {
              if (m.type === 'account.signInAgain') setOpened(undefined)
              send(m)
            }}
            openAccounts={() => openSettings('accounts', `accounts-${engine.id}`)}
            openEngine={() => openSettings('engines', settingAnchor('engine', engine.id))}
          />
        ))}
      </ul>
      {/* The way on stays in reach: on a short window (a laptop, with a card open) the row is pinned to the bottom while
          the cards scroll under it, fading out just above it. */}
      <div
        className="sticky bottom-0 z-1 flex flex-wrap items-center gap-8 bg-bg-solid py-12 before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-20 before:bg-linear-to-t before:from-bg before:to-transparent"
        data-setup-actions
      >
        <CheckAgainButton check={check} connected={connected} quiet />
        {/* With an AI to go on with, Enter on the screen itself presses it (SetupScreen's onKeyDown). */}
        <Button className="ml-auto" variant={goes ? 'primary' : 'ghost'} disabled={!!picked && !connected} onClick={goOn} data-setup-continue={goes || undefined}>
          {goes ? 'Continue' : 'Skip for now'}
        </Button>
      </div>
    </>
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
      data-hairline="outline"
      className={`group flex items-center gap-12 p-16 text-left hover:border-accent disabled:opacity-60 ${CARD_LIFT} ${primary ? 'border-accent' : ''}`}
    >
      <span className={STACK_FILL}>
        <span className="font-semibold" data-handoff-text>
          {title}
        </span>
        <span className="text-sm text-muted" data-handoff-text>
          {detail}
        </span>
      </span>
      <span aria-hidden="true" className="text-muted transition-transform group-hover:translate-x-2">
        ›
      </span>
    </button>
  )
}
