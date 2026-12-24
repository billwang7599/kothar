// Whether this page is a phone (or tablet, or any other browser) that opened Kothar from the user's computer over
// Tailscale: an https address that isn't this computer, with no window token. The desktop app and `npm run dev` are
// http on loopback and always carry one, so this is never true there, and none of phone/ loads.
//
// A phone has no token the page can read whole. Pairing gives it two halves (core server.ts): an HttpOnly cookie on that
// address, which the browser sends by itself and which alone only shows pictures and files, and a key the page keeps
// here, scoped to its exact origin (port included), sent in a header or the socket's subprotocol and never in a URL.
// Anything that acts needs both, so neither another program on another port of that name (which gets the cookie) nor
// a script on the page (which gets the key) has the whole credential.

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])
const TOKEN_KEY = 'kothar.token'
const DEVICE_KEY = 'kothar.device'

export function isPhonePage(
  page: { protocol: string; hostname: string; hash: string } = location,
  storage: Pick<Storage, 'getItem'> = sessionStorage,
) {
  if (page.protocol !== 'https:' || LOOPBACK.has(page.hostname)) return false
  return !new URLSearchParams(page.hash.slice(1)).get('token') && !storage.getItem(TOKEN_KEY)
}

/** The page's half of a phone's credential, or '' (not a phone, not paired, or storage refused). */
export function deviceKey(storage: Pick<Storage, 'getItem'> = localStorage): string {
  try {
    return storage.getItem(DEVICE_KEY) ?? ''
  } catch {
    return ''
  }
}

/** Keeps the page's half after pairing, or forgets it (''). False when the browser won't keep it. */
export function keepDeviceKey(key: string, storage: Pick<Storage, 'setItem' | 'removeItem'> = localStorage): boolean {
  try {
    if (key) storage.setItem(DEVICE_KEY, key)
    else storage.removeItem(DEVICE_KEY)
    return true
  } catch {
    return false
  }
}
