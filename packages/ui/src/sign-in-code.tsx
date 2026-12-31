// The steps of a running sign-in, shared by Settings' accounts and SignInAgain: a code to paste back, or, for one finished
// in another browser (an engine on a server, or a sign-in started from a paired device), a one-time code to type into its
// page. Loaded only when a sign-in runs or Settings opens, never at launch.
import { useState, type FormEvent, type ReactNode, type Ref } from 'react'
import type { ClientMessage, EngineAccounts } from '@kothar/core/shared'
import { Button, CopyButton, useEscCancels } from './controls.tsx'
import { onPairedDevice } from './paired-device.ts'
import { SIGN_IN_ON_COMPUTER } from './sign-in-again.tsx'
import { Text } from './text-row.tsx'

/** What the step says above the code, the same on the Accounts page, the chat's sign-in and the engine banner. */
export const ENTER_CODE = 'Enter this code on the sign-in page'

/** This sign-in was started on the computer, whose page goes back to localhost, and this window is on a paired device. */
export const finishesElsewhere = (login: NonNullable<EngineAccounts['login']>) => !!login.url && !!login.noCode && !login.userCode && onPairedDevice()

type CodeProps = {
  code: string
  url: string
  /** The engine's words about the code, under it. */
  help?: string
  /** What sits after Open sign-in page on the same line (Cancel). */
  actions?: ReactNode
  size?: 'small' | 'normal'
}

/** The code and the page to type it in; it fills the wrapping row it's in. */
export function SignInCode({ code, url, help, actions, size = 'small' }: CodeProps) {
  return (
    <span className="flex min-w-0 basis-full flex-wrap items-center gap-x-8 gap-y-6" data-sign-in-code>
      <span className="inline-flex items-center gap-4 rounded border bg-bg py-2 pr-2 pl-8">
        {/* One piece, never split at its hyphen; a click (or tap) selects it whole. */}
        <Text kind="value" as="code" className="font-mono text-page font-medium text-text" style={{ userSelect: 'all', WebkitUserSelect: 'all' }} aria-hidden>
          {code}
        </Text>
        {/* Spelled out: read as a word, "WXYZ-12AB3" is no use to type from. */}
        <span className="sr-only">{[...code].join(' ')}</span>
        <CopyButton text={code} label="Copy the code" className="opacity-100!" />
      </span>
      <Button size={size} variant="primary" onClick={() => window.open(url, '_blank', 'noopener,noreferrer')}>
        Open sign-in page ↗
      </Button>
      {actions}
      {help && <span className="basis-full text-sm text-muted">{help}</span>}
    </span>
  )
}

type PasteProps = {
  engine: string
  connected: boolean
  send: (m: ClientMessage) => void
  size?: 'small' | 'normal'
  placeholder: string
  submit: string
  inputRef?: Ref<HTMLInputElement>
  children?: ReactNode
}

/** A box for the code the sign-in page shows, and the button that hands it over; Esc empties it. */
export function PasteCode({ engine, connected, send, size = 'small', placeholder, submit, inputRef, children }: PasteProps) {
  const [code, setCode] = useState('')
  const ref = useEscCancels<HTMLFormElement>(() => setCode(''), { active: code !== '', dirty: code.trim() !== '' })
  const hand = (e: FormEvent) => {
    e.preventDefault()
    if (!code.trim()) return
    send({ type: 'account.code', engine, code: code.trim() })
    setCode('')
  }
  return (
    <form ref={ref} className="flex min-w-0 gap-6" onSubmit={hand}>
      <input
        ref={inputRef}
        className="w-120"
        value={code}
        placeholder={placeholder}
        aria-label="Sign-in code"
        spellCheck={false}
        onChange={(e) => setCode(e.target.value)}
      />
      <Button size={size} variant="primary" disabled={!connected || !code.trim()}>
        {submit}
      </Button>
      {children}
    </form>
  )
}

type ProgressProps = {
  engine: string
  login: NonNullable<EngineAccounts['login']>
  connected: boolean
  send: (m: ClientMessage) => void
  size: 'small' | 'normal'
  cancel: ReactNode
  /** The words until there's a link. */
  opening: ReactNode
  /**
   * The button this user pressed here to start the sign-in, said once: the code box, which comes when the sign-in page's address
   * does (a while after the press), takes focus only then, and only if focus is still on that button, or fell to the page
   * or to the dialog around it (which takes it back itself) as the button went. A sign-in started elsewhere (another window) never moves focus, nor one the user has moved on from.
   */
  takePressed: () => HTMLElement | null
}

/** A saved account's sign-in while it runs (SignInAgain): its link, whichever code it takes or gives, and Cancel. */
export function SignInProgress({ engine, login, connected, send, size, cancel, opening, takePressed }: ProgressProps) {
  const codeBox = (box: HTMLInputElement | null) => {
    const by = box && takePressed()
    if (!by) return
    const active = document.activeElement
    if (!active || active.contains(box) || active === by) box.focus({ preventScroll: true })
  }
  if (!login.url) return <>{opening}{cancel}</>
  if (login.userCode)
    return (
      <>
        <span className="text-sm">{ENTER_CODE}</span>
        <SignInCode code={login.userCode} url={login.url} help={login.instructions} actions={cancel} size={size} />
      </>
    )
  if (finishesElsewhere(login)) return <><span className="text-sm text-muted">{SIGN_IN_ON_COMPUTER}</span>{cancel}</>
  return (
    <>
      <span className="text-sm text-muted">
        Finish in your browser, or{' '}
        <a className="text-accent underline" href={login.url} target="_blank" rel="noreferrer">
          open the sign-in page
        </a>
        .{!login.noCode && ' If it shows a code, paste it here.'}
      </span>
      {!login.noCode && <PasteCode {...{ engine, connected, send, size }} placeholder="Paste code" submit="Submit" inputRef={codeBox} />}
      {cancel}
    </>
  )
}
