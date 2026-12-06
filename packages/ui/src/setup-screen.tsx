// The setup screen: what a brand-new install opens to, in place of Get started (which stays for reopening from
// Settings). One full window, a few big choices: a short intro over drifting particles while Kothar looks for engines
// and the user's setup, then Pick your AI (the engine cards), Pick your tools (a tile per built-in extension, all on as
// they ship; a tap switches one off), and Where to start (Import from your setup, New space, or Just chat in Home,
// which ends on You're set up with a few starter prompts).
// Every step can be skipped. Installs from before it never see it: main.tsx shows it only after first run's work folder.
// No effects: the intro ends on a timer from a ref callback, the particles run from a ref callback, and the engines are checked
// again on window focus from another.
import { useCallback, useState } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { Dialog } from 'radix-ui'
import type { ChatInfo, ClientMessage, EngineAccounts, EngineInfo, ExtensionInfo } from '@kothar/core/shared'
import { Button, CHAT_NOUN, Hint, MOTION } from './controls.tsx'
import { CheckAgainButton, readiness, useCheckAgain } from './engine-state.tsx'
import { EngineCard, foundText, HOME_CHAT, pickHome, SetUpCheck } from './get-started.tsx'
import { HOME_STARTERS, pickStarter, StarterChips } from './chat/starters.tsx'
import { setupCount, useDetectedSetup, useSuggestions } from './import-projects.tsx'

export type SetupStep = 'intro' | 'ai' | 'tools' | 'start' | 'done'
const STEPS: SetupStep[] = ['ai', 'tools', 'start']
// The intro's bar fills in this long, so the particles get a moment before the first choice.
const INTRO_SECONDS = 1.6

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
}

export function SetupScreen({ open, close, ...props }: Props) {
  return (
    <Dialog.Root open={open} onOpenChange={(open) => open || close(false)}>
      <AnimatePresence>
        {open && (
          <Dialog.Portal forceMount>
            <Dialog.Content
              forceMount
              asChild
              aria-describedby={undefined}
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
                {...MOTION.fade}
              >
                <canvas ref={particles} aria-hidden="true" className="pointer-events-none absolute inset-0 size-full text-accent" />
                <Steps close={close} {...props} />
              </m.div>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  )
}

function Steps({ engines, accounts, chats, extensions, connected, send, close, start = 'intro', ...actions }: Omit<Props, 'open'>) {
  const [step, setStep] = useState<SetupStep>(start)
  const [introDone, setIntroDone] = useState(start !== 'intro')
  const endIntro = useCallback(() => setIntroDone(true), [])
  // The intro lasts until its bar has filled and the core has said which engines there are.
  const shown: SetupStep = step === 'intro' && introDone && engines.length ? 'ai' : step
  const next = () => setStep(STEPS[STEPS.indexOf(shown) + 1] ?? shown)
  const finish = (then: () => void) => {
    close(true)
    then()
  }
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-end gap-8 px-16 pt-12">
        {shown !== 'intro' && shown !== 'done' && (
          <ol className="mr-auto flex gap-6" aria-label="Setup steps">
            {STEPS.map((s) => (
              <li
                key={s}
                aria-current={s === shown ? 'step' : undefined}
                className={`h-4 rounded-full transition-[width,background-color] ${s === shown ? 'w-20 bg-accent' : 'w-8 bg-border'}`}
              />
            ))}
          </ol>
        )}
        {shown !== 'done' && (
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
            {shown === 'intro' && <Intro done={endIntro} />}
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

function Intro({ done }: { done: () => void }) {
  // Its own timer, not the bar's animation end, which reduced motion or a hidden window may never deliver. A ref
  // callback starts it as the intro mounts and clears it if the intro goes first.
  const time = useCallback(
    (node: HTMLElement | null) => {
      if (!node) return
      const timer = setTimeout(done, INTRO_SECONDS * 1000)
      return () => clearTimeout(timer)
    },
    [done],
  )
  return (
    <div ref={time} className="flex flex-col items-center gap-16 text-center">
      <Dialog.Title className="display text-[40px] leading-[1.1]">Kothar</Dialog.Title>
      <p className="text-muted">Getting things ready…</p>
      <div className="h-2 w-160 overflow-hidden rounded-full bg-border" aria-hidden="true">
        <m.div
          className="h-full origin-left bg-accent"
          initial={{ scaleX: 0 }}
          animate={{ scaleX: 1 }}
          transition={{ duration: INTRO_SECONDS, ease: 'easeInOut' }}
        />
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

/**
 * The drifting particles behind the setup screen: a slow swirl of dots in the accent colour (the canvas's text
 * colour), thickest in a ring round the middle. 30 frames a second at most, nothing drawn while the window is
 * unfocused or hidden (window-focus.ts), and one still frame under reduced motion. A ref callback: it starts when the
 * canvas mounts and stops (the cleanup it returns) when the screen goes.
 */
export function particles(canvas: HTMLCanvasElement | null) {
  if (!canvas) return
  let context: CanvasRenderingContext2D | null = null
  try {
    context = canvas.getContext('2d')
  } catch {
    return
  }
  if (!context) return
  const ctx = context
  const still = matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
  const dots = Array.from({ length: 240 }, () => ({
    angle: Math.random() * Math.PI * 2,
    // Most in a ring round the middle, some spread wide.
    ring: 0.55 + (Math.random() - 0.5) * (Math.random() < 0.7 ? 0.35 : 1.4),
    speed: (0.04 + Math.random() * 0.1) * (Math.random() < 0.5 ? 1 : -1),
    size: 0.6 + Math.random() * 1.6,
    phase: Math.random() * Math.PI * 2,
  }))
  let frame = 0
  let last = 0
  const draw = (time: number) => {
    const dpr = window.devicePixelRatio || 1
    const width = canvas.clientWidth
    const height = canvas.clientHeight
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr)
      canvas.height = Math.round(height * dpr)
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, width, height)
    ctx.fillStyle = getComputedStyle(canvas).color
    const t = time / 1000
    const reach = Math.min(width, height) * 0.5
    for (const dot of dots) {
      const angle = dot.angle + t * dot.speed
      const breathe = 1 + Math.sin(t * 0.6 + dot.phase) * 0.05
      const r = reach * dot.ring * breathe
      const x = width / 2 + Math.cos(angle) * r
      const y = height / 2 + Math.sin(angle) * r * 0.62
      ctx.globalAlpha = Math.max(0.08, 0.85 - Math.abs(dot.ring - 0.55) * 0.7) * (0.55 + 0.45 * Math.sin(t + dot.phase))
      ctx.beginPath()
      ctx.arc(x, y, dot.size, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.globalAlpha = 1
  }
  const tick = (time: number) => {
    frame = requestAnimationFrame(tick)
    const resting = document.hidden || document.documentElement.hasAttribute('data-unfocused')
    if (resting || time - last < 1000 / 30) return
    last = time
    draw(time)
  }
  if (still) draw(0)
  else frame = requestAnimationFrame(tick)
  return () => cancelAnimationFrame(frame)
}
