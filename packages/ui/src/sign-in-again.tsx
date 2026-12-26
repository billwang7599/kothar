// Signing a saved account in again after its login expired: one button, then the sign-in's progress in place (a link
// to the sign-in page, a code to paste when the engine asks for one, Cancel). The chat's failed turn and the Accounts
// page both use it, so they say the same thing.
import { useRef, useState, type FormEvent } from 'react'
import { m, useReducedMotionConfig } from 'motion/react'
import type { Account, ClientMessage, EngineAccounts } from '@kothar/core/shared'
import { Button, ErrorText, MOTION, motionTransition, useEscCancels } from './controls.tsx'
import { onPairedDevice } from './paired-device.ts'
import { WRAP_ROW } from './shared-classes.ts'

/** An account the user can sign in again from Kothar: a login (not a key) Kothar's sign-in reaches, now signed out. */
export function needsSignIn(accounts: EngineAccounts | undefined, account: Account | undefined): account is Account {
  return !!accounts && !accounts.keysOnly && !!account && account.kind === 'login' && account.signedIn === false
}

/** What stands in for a sign-in button on a paired device that can't finish that sign-in. */
export const SIGN_IN_ON_COMPUTER = 'Sign in on your computer'

/**
 * Whether this way to sign in (an engine's own, or one of a provider's) has to happen on the computer Kothar runs on, and
 * this window is on a paired device: the sign-in page sends the browser back to localhost, which there is the device.
 */
export const wayIsElsewhere = (way: { localSignIn?: true }) => way.localSignIn === true && onPairedDevice()

/** The same for an account: by the way its own provider signs in, when the engine has several. */
export function signsInElsewhere(accounts: EngineAccounts | undefined, account?: Account): boolean {
  if (!accounts) return false
  const way = accounts.providers?.find((p) => p.id === account?.provider)?.methods.find((m) => m.kind === 'login')
  return wayIsElsewhere(way ?? accounts)
}

type Props = {
  accounts: EngineAccounts
  account: Account
  connected: boolean
  send: (m: ClientMessage) => void
  size?: 'small' | 'normal'
  /** The button's words: "Sign in again" for an account that was signed in, "Sign in…" where it may never have been. */
  label?: string
}

/** Sign in again, or the sign-in it started while it runs; only words where it can't be done from here. */
export function SignInAgain({ accounts, account, connected, send, size = 'small', label = 'Sign in again' }: Props) {
  const reduced = useReducedMotionConfig()
  const engine = accounts.engine
  const login = accounts.login?.accountId === account.id ? accounts.login : undefined
  const busy = !!accounts.login && !login
  const [code, setCode] = useState('')
  const codeRef = useEscCancels<HTMLFormElement>(() => setCode(''), { active: code !== '', dirty: code.trim() !== '' })
  // The button this user pressed here to start the sign-in: the code box, which comes when the sign-in page's address
  // does (a while after the press), takes focus only then, and only if focus is still on that button or fell to the page
  // as it went. A sign-in started elsewhere (another window) never moves focus, nor one the user has moved on from.
  const pressed = useRef<HTMLElement | null>(null)
  const cancel = () => {
    pressed.current = null
    send({ type: 'account.cancelLogin', engine })
  }
  const codeBox = (box: HTMLInputElement | null) => {
    const by = pressed.current
    if (!box || !by) return
    pressed.current = null
    const active = document.activeElement
    if (!active || active === document.body || active === by) box.focus({ preventScroll: true })
  }
  const submitCode = (e: FormEvent) => {
    e.preventDefault()
    if (!code.trim()) return
    send({ type: 'account.code', engine, code: code.trim() })
    setCode('')
  }
  if (signsInElsewhere(accounts, account)) return <span className="text-sm text-muted">{SIGN_IN_ON_COMPUTER}</span>
  // Each step fades in over the last, keyed, so the swap is smooth without waiting for the old one to leave.
  const motionProps = { initial: MOTION.fade.initial, animate: MOTION.fade.animate, transition: motionTransition(reduced) }
  return (
    <>
      {!login ? (
        <m.span key="start" className="inline-flex" {...motionProps}>
          <Button
            size={size}
            variant="primary"
            disabled={!connected || busy}
            onClick={(e) => {
              pressed.current = e.currentTarget
              send({ type: 'account.signInAgain', engine, accountId: account.id })
            }}
          >
            {label}
          </Button>
        </m.span>
      ) : login.error ? (
        <m.span key="error" className={WRAP_ROW} role="alert" {...motionProps}>
          <ErrorText>{login.error}</ErrorText>
          <Button size={size} onClick={cancel}>
            Dismiss
          </Button>
        </m.span>
      ) : (
        <m.span key="running" className={WRAP_ROW} role="status" {...motionProps}>
          <span className="text-sm text-muted">
            {login.url ? (
              <>
                Finish in your browser, or{' '}
                <a className="text-accent underline" href={login.url} target="_blank" rel="noreferrer">
                  open the sign-in page
                </a>
                {login.instructions ? ` and ${login.instructions.replace(/^Enter/, 'enter')}` : ''}.
              </>
            ) : (
              'Opening the sign-in page…'
            )}
          </span>
          {login.url && !login.noCode && (
            <form ref={codeRef} className="flex min-w-0 gap-6" onSubmit={submitCode}>
              <input
                ref={codeBox}
                className="w-120"
                value={code}
                placeholder="Paste code"
                aria-label="Sign-in code"
                spellCheck={false}
                onChange={(e) => setCode(e.target.value)}
              />
              <Button size={size} variant="primary" disabled={!connected || !code.trim()}>
                Submit
              </Button>
            </form>
          )}
          <Button size={size} disabled={!connected} onClick={cancel}>
            Cancel
          </Button>
        </m.span>
      )}
    </>
  )
}
