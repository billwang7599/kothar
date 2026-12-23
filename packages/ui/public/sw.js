// The phone's service worker (registered only on a phone that opened Kothar over Tailscale: src/phone/start.tsx). It
// keeps the app's shell, so opening Kothar from the Home Screen while the computer sleeps says so plainly instead of
// showing the browser's error page.
//
// It keeps only the page itself and the built files under /assets/ (hashed names, so a kept one never goes stale) and
// the icons. Nothing else: never a chat, a picture, an upload, /device or /pair, and never anything with a token. The
// page is asked of the computer first and the kept copy used only when it can't be reached.
//
// Notifications come next, here: a 'push' listener that shows one, and 'notificationclick' that opens its chat.
const SHELL = 'kothar-shell-1'
const KEEP = 400
const STATIC = new Set(['/manifest.webmanifest', '/favicon.svg', '/favicon.png', '/apple-touch-icon.png', '/icon-192.png', '/icon-512.png'])

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((name) => name.startsWith('kothar-shell-') && name !== SHELL).map((name) => caches.delete(name))))
      .then(() => self.clients.claim()),
  )
})

// Keeps a copy, dropping the oldest once there are more than KEEP (each release's built files are new names).
async function keep(key, response) {
  const cache = await caches.open(SHELL)
  await cache.put(key, response)
  const keys = await cache.keys()
  for (const old of keys.slice(0, Math.max(0, keys.length - KEEP))) await cache.delete(old)
}

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin || url.search) return
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).then(
        (response) => {
          if (response.ok) event.waitUntil(keep('/', response.clone()))
          return response
        },
        () => caches.match('/').then((kept) => kept ?? Response.error()),
      ),
    )
    return
  }
  if (!url.pathname.startsWith('/assets/') && !STATIC.has(url.pathname)) return
  event.respondWith(
    caches.match(request).then(
      (kept) =>
        kept ??
        fetch(request).then((response) => {
          if (response.ok) event.waitUntil(keep(request, response.clone()))
          return response
        }),
    ),
  )
})
