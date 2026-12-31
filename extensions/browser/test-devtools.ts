// For tests: a fake Chrome with its Remote debugging switch on, never a real one. A user data folder with the
// DevToolsActivePort file Chrome writes, and a DevTools WebSocket that holds each connection until the test clicks
// Allow (or Deny) for the user, with windows, tabs and sessions in memory.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage } from 'node:http'
import { join } from 'node:path'
import { WebSocketServer, type WebSocket } from 'ws'
import type { ChromeInstall } from './direct.ts'

type Target = { targetId: string; type: string; url: string; title: string; windowId: number; openerId?: string }

export async function fakeDevtools(dir: string, { version = 159 }: { version?: number } = {}) {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'Last Version'), `${version}.0.1.2\n`)
  writeFileSync(join(dir, 'Local State'), '{}')
  const install: ChromeInstall = { name: 'Chrome', app: 'Google Chrome', dir }
  const targets = new Map<string, Target>()
  // Sessions Kothar attached, by id: each a tab's.
  const sessions = new Map<string, string>()
  const calls: { method: string; params: any; sessionId?: string }[] = []
  let socket: WebSocket | undefined
  let next = 1
  let window = 1
  // Connections waiting for the user's Allow, and whether the next one is let in at once.
  const asking: ((allow: boolean) => void)[] = []
  let allowAll = false
  const origins: (string | undefined)[] = []
  // The tab the user is typing at.
  const focus: { targetId?: string } = {}
  // Methods whose answers wait until the test lets them go.
  const held = new Map<string, { reached: () => void; gate: Promise<void> }>()
  // The user's own tab, in their own window, before Kothar came.
  targets.set('USER', { targetId: 'USER', type: 'page', url: 'https://mail.example/', title: 'Mail', windowId: 1 })

  const emit = (method: string, params: object, sessionId?: string) =>
    socket?.send(JSON.stringify({ method, params, ...(sessionId && { sessionId }) }))
  const info = (t: Target) => ({ targetId: t.targetId, type: t.type, url: t.url, title: t.title, attached: false, ...(t.openerId && { openerId: t.openerId }) })
  const addTarget = (fields: Partial<Target> & { windowId: number }) => {
    const t: Target = { targetId: `T${next++}`, type: 'page', url: 'about:blank', title: '', ...fields }
    targets.set(t.targetId, t)
    emit('Target.targetCreated', { targetInfo: info(t) })
    return t
  }

  const handle = (method: string, params: any, sessionId?: string): unknown => {
    if (sessionId) {
      const targetId = sessions.get(sessionId)
      if (!targetId) throw new Error(`No session with given id`)
      const t = targets.get(targetId)!
      if (method === 'Runtime.evaluate') {
        if (/window\.open\(/.test(params.expression)) {
          if (!params.userGesture) throw new Error('Pop-up blocked')
          addTarget({ windowId: t.windowId, openerId: t.targetId })
          return { result: { type: 'undefined' } }
        }
        if (params.expression === 'document.hasFocus()') return { result: { value: focus.targetId === t.targetId } }
        if (params.expression === 'document.readyState') return { result: { value: 'complete' } }
        if (/location\.href/.test(params.expression)) return { result: { value: { url: t.url, title: t.title } } }
        return { result: { type: 'undefined' } }
      }
      if (method === 'Page.navigate') {
        t.url = params.url
        setTimeout(() => emit('Page.loadEventFired', {}, sessionId), 0)
        return { frameId: targetId, loaderId: 'L1' }
      }
      if (method === 'Accessibility.getFullAXTree') return { nodes: [] }
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: targetId } } }
      return {}
    }
    switch (method) {
      case 'Target.setDiscoverTargets':
        return {}
      case 'Target.getTargets':
        return { targetInfos: [...targets.values()].map(info) }
      case 'Target.getTargetInfo':
        return { targetInfo: info(targets.get(params.targetId)!) }
      case 'Browser.getVersion':
        return { product: `Chrome/${version}.0.1.2`, protocolVersion: '1.3' }
      case 'Browser.getWindowForTarget': {
        const t = targets.get(params.targetId)
        if (!t) throw new Error('No target with given id')
        return { windowId: t.windowId, bounds: {} }
      }
      case 'Target.createTarget': {
        const windowId = params.newWindow ? ++window : 1
        return { targetId: addTarget({ windowId, url: params.url }).targetId }
      }
      case 'Target.attachToTarget': {
        if (!targets.has(params.targetId)) throw new Error('No target with given id')
        const sessionId = `S${next++}`
        sessions.set(sessionId, params.targetId)
        return { sessionId }
      }
      case 'Target.detachFromTarget':
        sessions.delete(params.sessionId)
        return {}
      case 'Target.activateTarget':
        return {}
      case 'Target.closeTarget':
        close(params.targetId)
        return { success: true }
    }
    throw new Error(`'${method}' wasn't found`)
  }

  const close = (targetId: string) => {
    targets.delete(targetId)
    for (const [session, id] of sessions) {
      if (id !== targetId) continue
      sessions.delete(session)
      emit('Target.detachedFromTarget', { sessionId: session, targetId })
    }
    emit('Target.targetDestroyed', { targetId })
  }

  const server = createServer((_request, response) => response.writeHead(404).end())
  const wss = new WebSocketServer({
    server,
    // As Chrome: the connection waits on the user's Allow.
    verifyClient: (given: { req: IncomingMessage }, done: (ok: boolean, code?: number) => void) => {
      origins.push(given.req.headers.origin)
      if (allowAll) return done(true)
      asking.push((allow) => (allow ? done(true) : done(false, 403)))
    },
  })
  wss.on('connection', (ws) => {
    socket = ws
    ws.on('message', async (data) => {
      const { id, method, params, sessionId } = JSON.parse(String(data))
      calls.push({ method, params, ...(sessionId && { sessionId }) })
      const hold = sessionId ? undefined : held.get(method)
      if (hold) {
        hold.reached()
        await hold.gate
      }
      try {
        const result = handle(method, params ?? {}, sessionId)
        ws.send(JSON.stringify({ id, result: result ?? {}, ...(sessionId && { sessionId }) }))
      } catch (error) {
        ws.send(JSON.stringify({ id, error: { code: -32000, message: (error as Error).message }, ...(sessionId && { sessionId }) }))
      }
    })
  })

  let port = 0
  // Chrome's switch: on listens and writes the file; off stops and removes it.
  const switchOn = async () => {
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve))
    port = (server.address() as { port: number }).port
    writeFileSync(join(dir, 'DevToolsActivePort'), `${port}\n/devtools/browser/fake-browser-id\n`)
  }
  const quit = async () => {
    rmSync(join(dir, 'DevToolsActivePort'), { force: true })
    for (const answer of asking.splice(0)) answer(false)
    for (const client of wss.clients) client.terminate()
    socket = undefined
    sessions.clear()
    server.closeAllConnections()
    await new Promise<void>((resolve) => (server.listening ? server.close(() => resolve()) : resolve()))
  }
  return {
    install,
    focus,
    targets,
    sessions,
    calls,
    origins,
    emit,
    addTarget,
    close,
    switchOn,
    quit,
    get asking() {
      return asking.length
    },
    allow: () => asking.shift()?.(true),
    deny: () => asking.shift()?.(false),
    allowEveryone: () => {
      allowAll = true
      for (const answer of asking.splice(0)) answer(true)
    },
    // Holds the answers to this method: `reached` once Kothar called it, and `release` sends the answer.
    hold: (method: string) => {
      let reached!: () => void
      let release!: () => void
      const came = new Promise<void>((resolve) => (reached = resolve))
      const gate = new Promise<void>((resolve) => (release = resolve))
      held.set(method, { reached, gate })
      return {
        reached: came,
        release: () => {
          held.delete(method)
          release()
        },
      }
    },
    // The user drags a tab to another window.
    move: (targetId: string, windowId: number) => void (targets.get(targetId)!.windowId = windowId),
  }
}
