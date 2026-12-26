// The files the core serves from its own data (the built UI is static-files.ts): a chat's attachments, the pictures and
// files its replies and views show, and pictures from an extension's folders. Which file a path names, and whether it may
// be served, is each finder's own job in the core; here is only how it goes out.
//
// The UI shares this origin in the desktop app, so nothing in a served file may run as Kothar: every answer is sandboxed
// by its route's own Content-Security-Policy.
import { existsSync } from 'node:fs'
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from 'node:http'
import type { Core } from './core.ts'
import { asksHttp, httpReader, type Rules } from './request-access.ts'
import { IMAGE_TYPES } from './shared.ts'
import { sendFile } from './static-files.ts'

// A file to send, with the headers only this route gives, or the status that says why not.
type Found = { path: string; headers: OutgoingHttpHeaders } | { status: number } | undefined

type FileRoute = {
  path: RegExp
  /** The file these path parts and `?path=` name. Throwing (a part that can't be decoded) is not found. */
  find: (core: Pick<Core, 'attachment' | 'chatImage' | 'chatFile' | 'extensionFile'>, parts: string[], asked: string) => Found
  policy: string
  /** A not-found answer names the asking Origin too, so the window can read why. */
  refusalNamesOrigin?: true
  /** Answers any method as a GET; the others take GET and HEAD only. */
  anyMethod?: true
}

// Why a chat's image wasn't served, as the status the window reads (file-links.ts ChatImageRefusal).
const REFUSED_STATUS = { 'not-found': 404, 'not-image': 415, 'too-big': 413, 'cleaned-up': 410 } as const
const sized = ({ path, mimeType, size }: { path: string; mimeType: string; size: number }): Found => ({
  path,
  headers: { 'content-type': mimeType, 'content-length': String(size) },
})

const ROUTES: FileRoute[] = [
  {
    path: /^\/chats\/([^/]+)\/attachments\/([^/]+)$/,
    find(core, [chatId, file]) {
      const found = core.attachment(decodeURIComponent(chatId!), decodeURIComponent(file!))
      if (!found || !existsSync(found.path)) return undefined
      // Nothing but a plain image or a PDF may render here.
      if ([...IMAGE_TYPES, 'application/pdf'].includes(found.mimeType)) return { path: found.path, headers: { 'content-type': found.mimeType } }
      const name = encodeURIComponent(found.name.toWellFormed())
      return { path: found.path, headers: { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename*=UTF-8''${name}` } }
    },
    policy: 'sandbox',
    anyMethod: true,
  },
  // A picture a chat's reply shows inline: only from the chat's own places, only picture types.
  {
    path: /^\/chats\/([^/]+)\/image$/,
    find(core, [chatId], asked) {
      const found = core.chatImage(decodeURIComponent(chatId!), asked)
      return found && ('error' in found ? { status: REFUSED_STATUS[found.error] } : sized(found))
    },
    // An SVG opened on its own runs nothing and loads nothing; through <img>, as the window shows it, it never could.
    policy: "sandbox; default-src 'none'; style-src 'unsafe-inline'",
    refusalNamesOrigin: true,
  },
  // A file an extension's file view shows: only from the chat's own places, only PDFs.
  {
    path: /^\/chats\/([^/]+)\/file$/,
    find(core, [chatId], asked) {
      const found = core.chatFile(decodeURIComponent(chatId!), asked)
      // The file view says nothing finer than not found, so cleaned-up stays 404 here.
      return found && ('error' in found ? { status: found.error === 'cleaned-up' ? 404 : REFUSED_STATUS[found.error] } : sized(found))
    },
    policy: 'sandbox',
    refusalNamesOrigin: true,
  },
  // A picture from an extension's own folders, such as one pasted into a note.
  {
    path: /^\/extensions\/([a-z0-9-]+)\/files$/,
    find(core, [extensionId], asked) {
      const found = core.extensionFile(extensionId!, asked)
      return found && { path: found.path, headers: { 'content-type': found.mimeType } }
    },
    policy: 'sandbox',
  },
]

/** Answers a request for one of these files, to anyone who may read (httpReader); false when the path isn't one. */
export function serveFile(core: Core, rules: Rules, url: URL, request: IncomingMessage, response: ServerResponse): boolean {
  for (const route of ROUTES) {
    const parts = url.pathname.match(route.path)?.slice(1)
    if (!parts) continue
    answer(route, parts, core, rules, url, request, response)
    return true
  }
  return false
}

function answer(route: FileRoute, parts: string[], core: Core, rules: Rules, url: URL, request: IncomingMessage, response: ServerResponse) {
  const head = request.method === 'HEAD'
  if (!route.anyMethod && request.method !== 'GET' && !head) return response.writeHead(405).end()
  const caller = httpReader(rules, asksHttp(request.headers, url))
  if (!caller) return response.writeHead(401).end()
  const cors = { 'access-control-allow-origin': caller.cors }
  let found: Found
  try {
    found = route.find(core, parts, url.searchParams.get('path') ?? '')
  } catch {}
  if (!found || 'status' in found) return response.writeHead(found?.status ?? 404, route.refusalNamesOrigin && cors).end()
  response.writeHead(200, { ...found.headers, 'x-content-type-options': 'nosniff', 'content-security-policy': route.policy, ...cors })
  if (head) return response.end()
  sendFile(found.path, response)
}
