// Whether this page is a phone (or tablet, or any other browser) that opened Kothar from the user's computer over
// Tailscale: an https address that isn't this computer, with no window token. The desktop app and `npm run dev` are
// http on loopback and always carry one, so this is never true there, and none of phone/ loads.
//
// A phone has no token the page can read: pairing gives it an HttpOnly cookie on that address (core server.ts), which
// the browser sends by itself with the socket, pictures and uploads.

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])
const TOKEN_KEY = 'kothar.token'

export function isPhonePage(
  page: { protocol: string; hostname: string; hash: string } = location,
  storage: Pick<Storage, 'getItem'> = sessionStorage,
) {
  if (page.protocol !== 'https:' || LOOPBACK.has(page.hostname)) return false
  return !new URLSearchParams(page.hash.slice(1)).get('token') && !storage.getItem(TOKEN_KEY)
}
