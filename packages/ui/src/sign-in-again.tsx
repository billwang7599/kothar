// Signing a saved account in again after its login expired: one button, then the sign-in's progress in place (a link
// to the sign-in page, a code to paste when the engine asks for one, Cancel; failed, why, and Try again). The chat's failed turn and the Accounts
// page both use it, so they say the same thing.
import { useRef, type ComponentProps } from 'react'
import { m, useReducedMotionConfig } from 'motion/react'
import type { Account, ClientMessage, EngineAccounts } from '@kothar/core/shared'
import { Button, ErrorText, MOTION, motionTransition } from './controls.tsx'
import { lateView } from './late.ts'
import { onPairedDevice } from './paired-device.ts'
import { WRAP_ROW } from './shared-classes.ts'
import type { SignInProgress as View } from './sign-in-code.tsx'

/** The sign-in as it runs, loaded when one starts: it's in long before the engine has a link to show. */
export const Progress = lateView<ComponentProps<typeof View>>(() => import('./sign-in-code.tsx').then(({ SignInProgress }) => SignInProgress), {
  fallback: ({ opening, cancel }) => <>{opening}{cancel}</>,
})

/** An account the user can sign in again from Kothar: a login (not a key) Kothar's sign-in reaches, now signed out. */
export function needsSignIn(accounts: EngineAccounts | undefined, account: Account | undefined): account is Account {
  return !!accounts && !accounts.keysOnly && !!account && account.kind === 'login' && account.signedIn === false
}

/**
 * The same, for one that may never have been signed in: an engine with several providers (OpenCode) has to be told which
 * first, so its own login starts from Add account… instead.
 */
export function signsInHere(accounts: EngineAccounts | undefined, account: Account | undefined): account is Account {
  return needsSignIn(accounts, account) && (!accounts?.providers || !!account.provider)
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
  /** The button's look: filled, unless something else in view is the next thing to do. */
  variant?: 'primary' | 'default'
}

/** Sign in again, or the sign-in it started while it runs; only words where it can't be done from here. */
export function SignInAgain({ accounts, account, connected, send, size = 'small', label = 'Sign in again', variant = 'primary' }: Props) {
  const reduced = useReducedMotionConfig()
  const engine = accounts.engine
  const login = accounts.login?.accountId === account.id ? accounts.login : undefined
  const busy = !!accounts.login && !login
  // The button this user pressed here to start the sign-in (sign-in-code.tsx says what for).
  const pressed = useRef<HTMLElement | null>(null)
  const takePressed = () => {
    const by = pressed.current
    pressed.current = null
    return by
  }
  const start = (by: HTMLElement) => {
    pressed.current = by
    send({ type: 'account.signInAgain', engine, accountId: account.id })
  }
  const cancel = () => {
    takePressed()
    send({ type: 'account.cancelLogin', engine })
  }
  if (signsInElsewhere(accounts, account)) return <span className="text-sm text-muted">{SIGN_IN_ON_COMPUTER}</span>
  // One live region from start to end, so a screen reader hears the link or the code as it comes. Each step fades in over
  // the last, keyed, so the swap is smooth without waiting for the old one to leave.
  const role = !login ? undefined : login.error ? 'alert' : 'status'
  return (
    <m.span key={role} className={login ? WRAP_ROW : 'inline-flex'} role={role} {...MOTION.fade} transition={motionTransition(reduced)}>
      {!login ? (
        <Button
          size={size}
          variant={variant}
          disabled={!connected || busy}
          onClick={(e) => start(e.currentTarget)}
        >
          {label}
        </Button>
      ) : login.error ? (
        <>
          <ErrorText>{login.error}</ErrorText>
          <Button size={size} variant={variant} disabled={!connected} onClick={(e) => start(e.currentTarget)}>
            Try again
          </Button>
          <Button size={size} variant="ghost" onClick={cancel}>
            Dismiss
          </Button>
        </>
      ) : (
        <Progress
          {...{ engine, login, connected, send, size, takePressed }}
          opening={<span className="text-sm text-muted">Opening the sign-in page…</span>}
          cancel={
            <Button size={size} disabled={!connected} onClick={cancel}>
              Cancel
            </Button>
          }
        />
      )}
    </m.span>
  )
}
