// Adding Kothar to a phone's Home Screen (loaded only on a phone page: phone/start.tsx, settings/add-later.tsx).
//
// - iPhone and iPad: no page can add itself. Safari has no beforeinstallprompt, and WebKit doesn't plan one (WebKit
//   standards-positions #619). Add to Home Screen is an action of the system's share sheet that a browser offers for its
//   own page (Apple's WKWebView docs: the browser passes the web view itself to the sheet); navigator.share hands the
//   sheet only a link and a title, and no source says that sheet has it. So the page shows the steps.
// - Android: Chrome (and Edge, Samsung Internet) fire beforeinstallprompt once the page can be installed, which may be
//   before any of the app's code has run, so index.html catches it first and leaves it in window.kotharInstall. The
//   event is used once: prompt() on a tap, then it's spent whatever the answer. It may never come (Firefox has none,
//   Chrome has engagement rules, or Kothar is installed already), so the menu steps show until it does. An installed
//   Android app, a WebAPK or a plain shortcut, keeps the browser's cookies and storage (web.dev/articles/webapks,
//   web.dev/learn/pwa/installation), so pairing in either covers both.
import { useSyncExternalStore } from 'react'

type InstallEvent = Event & { prompt(): Promise<unknown>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> }

declare global {
  interface Window {
    kotharInstall?: InstallEvent
  }
}

export type Platform = { userAgent: string; maxTouchPoints: number; standalone: boolean }

export const platformNow = (): Platform => ({
  userAgent: navigator.userAgent,
  maxTouchPoints: navigator.maxTouchPoints,
  standalone: matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true,
})

/** An iPhone or iPad (iPadOS says it's a Mac, but has touch). */
export const isApple = (p: Platform) => /iPhone|iPad|iPod/.test(p.userAgent) || (/Macintosh/.test(p.userAgent) && p.maxTouchPoints > 1)
export const isAndroid = (p: Platform) => /Android/.test(p.userAgent)

/** Whether to offer the Home Screen: a phone or tablet, in the browser rather than an app on its Home Screen. */
export const offersHomeScreen = (p: Platform) => (isApple(p) || isAndroid(p)) && !p.standalone

/** 'offer': the browser's own install can open on a tap. 'installed': added from here. 'none': neither, show steps. */
export type InstallState = 'offer' | 'installed' | 'none'

let offer: InstallEvent | undefined
let installed = false
let listening = false
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())

const caught = (e: Event) => {
  e.preventDefault()
  offer = e as InstallEvent
  emit()
}
const added = () => {
  installed = true
  offer = undefined
  emit()
}

function listen() {
  if (listening) return
  listening = true
  offer ??= window.kotharInstall
  window.kotharInstall = undefined
  window.addEventListener('beforeinstallprompt', caught)
  window.addEventListener('appinstalled', added)
}

const subscribe = (l: () => void) => {
  listen()
  listeners.add(l)
  return () => listeners.delete(l)
}

export function installState(): InstallState {
  listen()
  return installed ? 'installed' : offer ? 'offer' : 'none'
}

export const useInstall = () => useSyncExternalStore(subscribe, installState)

/** Opens the browser's install on a tap, once. What the user answered, or 'none' with nothing to open. */
export async function install(): Promise<'accepted' | 'dismissed' | 'none'> {
  const event = offer
  if (!event) return 'none'
  offer = undefined
  emit()
  try {
    await event.prompt()
    const { outcome } = await event.userChoice
    if (outcome === 'accepted') added()
    return outcome
  } catch {
    return 'dismissed'
  }
}

/** For tests: forgets what was caught. */
export function resetInstall() {
  window.removeEventListener('beforeinstallprompt', caught)
  window.removeEventListener('appinstalled', added)
  offer = undefined
  installed = false
  listening = false
  emit()
}
