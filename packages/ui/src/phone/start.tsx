// A phone's first screen (loaded only on a phone page: phone/page.ts). It asks the computer whether this browser is
// paired (GET /device, by its cookie and its key: phone/key.ts) and then shows the app, the pairing screen, or why it can't:
//
// - paired: the app, as on the computer, over the same socket.
// - not paired: one code field. On a phone or tablet in the browser, first a choice: add Kothar to the Home Screen
//   (phone/home-screen.tsx), or Continue in browser, remembered until this tab pairs. On an iPhone or iPad, the
//   Home Screen comes first because iOS keeps a Home Screen web app's storage apart from Safari's: pairing in Safari and
//   then adding it would leave the Home Screen app unpaired and the one-time code spent. So it pairs once, in the place
//   it'll be used. It also keeps the pairing: Safari deletes a site's script-written storage (the key, in localStorage)
//   after 7 days of Safari use without the user using that site, but a Home Screen app counts only its own days of use
//   and isn't expected to lose its data (webkit.org/blog/10218, "7-Day Cap on All Script-Writable Storage"). The cookie
//   is set by the server, not a script, so that cap doesn't take it; either half lost means pairing again with a new
//   code. An Android app shares the browser's storage (phone/install.ts), so there the order doesn't matter.
// - the computer not letting devices in, Kothar not running, or the computer out of reach (asleep, offline): one plain
//   line and Try again, tried again by itself when the phone comes back to it or back online.
//
// A code never pairs by itself: the code a QR link carries (#pair=…) only fills the field, so opening the link in the
// wrong place never spends it. POST /pair puts one half of the phone's credential in an HttpOnly cookie and gives the
// page the other, its key. A phone left with one half (the cookie cleared, or the key) gets 401 and pairs again.
import { useState, type FormEvent, type ReactNode } from 'react'
import type { Root } from 'react-dom/client'
import { DEVICE_KEY_HEADER } from '@kothar/core/shared'
import { Button, ErrorText } from '../controls.tsx'
import { deviceKey, keepDeviceKey } from './key.ts'
import { phoneSockets } from '../connection.ts'
import { phoneSocket } from './socket.ts'
import { HomeScreenStep } from './home-screen.tsx'
import { isApple, offersHomeScreen, platformNow, type Platform } from './install.ts'

export type Gate =
  | { kind: 'paired'; name: string }
  | { kind: 'pair' }
  | { kind: 'off' }
  | { kind: 'not-running' }
  | { kind: 'unreachable' }
  | { kind: 'old' }

// The computer asleep or out of reach answers nothing, and the phone's own wait for a connection runs over a minute:
// given up sooner, so the next try (RETRY_MS) comes soon after it wakes.
export const DEVICE_DEADLINE_MS = 10_000

/** What GET /device says about this browser. */
export async function checkDevice(fetcher: typeof fetch = fetch, deadlineMs = DEVICE_DEADLINE_MS): Promise<Gate> {
  let response: Response
  const stop = new AbortController()
  const deadline = setTimeout(() => stop.abort(), deadlineMs)
  try {
    const key = deviceKey()
    response = await fetcher('/device', {
      cache: 'no-store',
      credentials: 'same-origin',
      headers: key ? { [DEVICE_KEY_HEADER]: key } : {},
      signal: stop.signal,
    })
  } catch {
    return { kind: 'unreachable' }
  } finally {
    clearTimeout(deadline)
  }
  if (response.status === 200) {
    const body = (await response.json().catch(() => undefined)) as { name?: unknown } | undefined
    // Kothar 0.5 and older have no /device and answer with their page: an older Kothar holds the computer's port.
    if (typeof body?.name !== 'string') return { kind: 'old' }
    return { kind: 'paired', name: body.name }
  }
  // The server has cleared the cookie, if any; a key left alone is no use either.
  if (response.status === 401) {
    keepDeviceKey('')
    return { kind: 'pair' }
  }
  if (response.status === 404) return { kind: 'off' }
  // Tailscale answered for the computer, but nothing listens behind it: Kothar isn't running there.
  if (response.status === 502) return { kind: 'not-running' }
  return { kind: 'unreachable' }
}

/** Whether to ask for the Home Screen first: an iPhone or iPad, in the browser rather than the Home Screen app. */
export const addFirst = (p: Platform) => isApple(p) && !p.standalone

/** A name for this device in the computer's list, which the user may change. */
export function deviceName(p: Pick<Platform, 'userAgent' | 'maxTouchPoints'>) {
  if (/iPhone|iPod/.test(p.userAgent)) return 'iPhone'
  if (/iPad/.test(p.userAgent) || (/Macintosh/.test(p.userAgent) && p.maxTouchPoints > 1)) return 'iPad'
  if (/Android/.test(p.userAgent)) return /Mobile/.test(p.userAgent) ? 'Android phone' : 'Android tablet'
  return 'Browser'
}

// Until this tab pairs, it keeps (in sessionStorage, this tab's own) the code a QR link brought and that the user chose
// the browser, so a reload neither loses the code nor asks again. Pairing, or a code that's used or ran out, clears both.
const LINK_CODE = 'kothar.phone.code'
const IN_BROWSER = 'kothar.phone.browser'

const kept = (key: string) => {
  try {
    return sessionStorage.getItem(key) ?? ''
  } catch {
    return ''
  }
}
const keep = (key: string, value: string) => {
  try {
    if (value) sessionStorage.setItem(key, value)
    else sessionStorage.removeItem(key)
  } catch {
    // A browser that keeps nothing only asks again after a reload.
  }
}

/** The code a QR link carries (#pair=…), taken out of the address so it isn't kept in history; after a reload, kept. */
export function codeFromLink(): string {
  const code = new URLSearchParams(location.hash.slice(1)).get('pair') ?? ''
  if (!code) return kept(LINK_CODE)
  history.replaceState(null, '', location.pathname + location.search)
  keep(LINK_CODE, code)
  return code
}

const PAIR_ERRORS: Record<string, string> = {
  'bad-code': 'That code isn’t right. Check it on your computer.',
  used: 'That code was already used. Make a new one on your computer.',
  expired: 'That code ran out. Make a new one on your computer.',
  'slow-down': 'Too many tries. Wait a minute, then try again.',
  unavailable: 'Your computer can’t pair right now. Open Settings → Paired devices there.',
}

/** Trades the code for this device's cookie and key. Undefined when paired; otherwise why not, in plain words. */
export async function pair(code: string, device: string, fetcher: typeof fetch = fetch): Promise<string | undefined> {
  let response: Response
  try {
    response = await fetcher('/pair', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code, device, cookie: true }),
    })
  } catch {
    return 'Can’t reach your computer. Check that it’s awake and Tailscale is on here.'
  }
  if (response.ok) {
    const body = (await response.json().catch(() => ({}))) as { key?: unknown }
    if (typeof body.key === 'string' && body.key && keepDeviceKey(body.key)) {
      // Asks the browser to keep the key through its clear-outs. Safari grants it to Home Screen apps, which it never
      // clears anyway; a Safari tab may still lose the key after a week unopened (PairScreen says so).
      void navigator.storage?.persist?.().catch(() => false)
      return undefined
    }
    return 'This browser won’t keep Kothar’s sign-in. Turn off private browsing, then pair with a new code.'
  }
  if (response.status === 403) return `${OUT_OF_REACH.off.title}. ${OUT_OF_REACH.off.text}`
  const body = (await response.json().catch(() => ({}))) as { error?: unknown }
  return PAIR_ERRORS[String(body.error)] ?? 'Couldn’t pair. Try again.'
}

const FIELD = 'h-44 w-full min-w-0 rounded border bg-transparent px-12 text-title outline-none focus-visible:border-accent'
const BIG_BUTTON = 'h-44 w-full justify-center text-title'

function Screen({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="flex h-full flex-col items-center overflow-y-auto px-20 pt-24 pb-24" data-phone-screen>
      <div className="flex w-full max-w-[480px] flex-col gap-16">
        <img src="/favicon.svg" alt="" width={44} height={44} className="rounded-lg" />
        <h1 className="text-page font-semibold">{title}</h1>
        {children}
      </div>
    </main>
  )
}

export function PairScreen({ platform, initialCode, done }: { platform: Platform; initialCode: string; done: () => void }) {
  const [inBrowser, setInBrowser] = useState(() => kept(IN_BROWSER) === '1')
  const [code, setCode] = useState(initialCode)
  const [name, setName] = useState(() => deviceName(platform))
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  if (offersHomeScreen(platform) && !inBrowser) {
    const onward = () => {
      keep(IN_BROWSER, '1')
      setInBrowser(true)
    }
    return (
      <Screen title="Add Kothar to your Home Screen">
        <HomeScreenStep platform={platform} onward={onward} />
      </Screen>
    )
  }
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (busy || !code.trim()) return
    setBusy(true)
    setProblem(null)
    const why = await pair(code.trim(), name.trim() || deviceName(platform))
    setBusy(false)
    if (why === PAIR_ERRORS.used || why === PAIR_ERRORS.expired) keep(LINK_CODE, '')
    if (why) return setProblem(why)
    keep(LINK_CODE, '')
    keep(IN_BROWSER, '')
    done()
  }
  return (
    <Screen title="Pair with your computer">
      <p className="text-body text-muted">On your computer, open Settings → Paired devices and enter the code shown there.</p>
      {addFirst(platform) && (
        <p className="text-sm text-muted" data-pair-browser-note>
          Safari may forget this pairing if you don’t use Kothar here for a week. The Home Screen app keeps it.
        </p>
      )}
      <form className="flex flex-col gap-12" onSubmit={submit} aria-label="Pair" data-pair-form>
        <input
          className={`${FIELD} font-mono uppercase`}
          aria-label="Pairing code"
          placeholder="KOTHAR-…"
          value={code}
          autoFocus={!initialCode}
          spellCheck={false}
          autoCapitalize="characters"
          autoComplete="one-time-code"
          onChange={(e) => setCode(e.target.value)}
        />
        <label className="flex flex-col gap-4 text-sm text-muted">
          Name on your computer
          <input className={FIELD} value={name} maxLength={100} autoComplete="off" onChange={(e) => setName(e.target.value)} />
        </label>
        {problem && <ErrorText>{problem}</ErrorText>}
        <Button type="submit" variant="primary" className={BIG_BUTTON} disabled={busy || !code.trim()}>
          {busy ? 'Pairing…' : 'Pair'}
        </Button>
      </form>
    </Screen>
  )
}

const OUT_OF_REACH: Record<'off' | 'not-running' | 'unreachable' | 'old', { title: string; text: string }> = {
  // A no-break space, so a phone's width never leaves "in" on a line of its own.
  off: { title: 'Your computer isn’t letting devices\u00a0in', text: 'On your computer, open Settings → Paired devices and turn on “Let paired devices open Kothar”.' },
  'not-running': {
    title: 'Kothar isn’t open',
    text: 'Your computer is awake, but Kothar isn’t open there. Open Kothar on it. This page keeps trying.',
  },
  unreachable: {
    title: 'Can’t reach your computer',
    text: 'It may be asleep or offline. Pressing any key on it wakes it, and it can stay locked. Check that Tailscale is on here too. This page keeps trying.',
  },
  old: {
    title: 'An older Kothar is open',
    text: 'Your computer has an older Kothar open that paired devices can’t use. Quit it there and open the new one. This page keeps trying.',
  },
}

export function OutOfReach({ kind, retry }: { kind: keyof typeof OUT_OF_REACH; retry: () => void }) {
  const { title, text } = OUT_OF_REACH[kind]
  return (
    <Screen title={title}>
      <p className="text-body text-muted" role="status">
        {text}
      </p>
      <Button className={BIG_BUTTON} onClick={retry}>
        Try again
      </Button>
    </Screen>
  )
}

const RETRY_MS = [2000, 4000, 8000, 15_000]

/**
 * Starts a phone page: registers the service worker that keeps the app's shell (public/sw.js), then shows the app once
 * this browser is paired, and until then the screen for what stands in the way.
 */
export function startPhone(root: Root, app: ReactNode) {
  // The app's socket on a phone: its key, and replaced when the computer's sleep leaves it dead (phone/socket.ts).
  phoneSockets.current = phoneSocket
  if ('serviceWorker' in navigator) void navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {})
  const platform = platformNow()
  const initialCode = codeFromLink()
  let tries = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let checking = false
  const stopListening = () => {
    clearTimeout(timer)
    document.removeEventListener('visibilitychange', onBack)
    window.removeEventListener('online', onBack)
  }
  const check = async () => {
    if (checking) return
    checking = true
    clearTimeout(timer)
    const gate = await checkDevice()
    checking = false
    if (gate.kind === 'paired') {
      stopListening()
      document.title = `Kothar · ${gate.name}`
      return root.render(app)
    }
    if (gate.kind === 'pair') {
      stopListening()
      return root.render(<PairScreen platform={platform} initialCode={initialCode} done={() => void check()} />)
    }
    root.render(<OutOfReach kind={gate.kind} retry={() => void check()} />)
    // Off stays off until the user acts at the computer, so it's only tried on Try again or when the phone is back.
    if (gate.kind !== 'off') timer = setTimeout(() => void check(), RETRY_MS[Math.min(tries++, RETRY_MS.length - 1)])
  }
  const onBack = () => {
    if (document.hidden) return
    tries = 0
    void check()
  }
  document.addEventListener('visibilitychange', onBack)
  window.addEventListener('online', onBack)
  void check()
}
