// What browser_act and browser_type do to a page: finding the element, the mouse and keys on it, waiting, and what each
// action set off.
import { type CdpClient, CdpError, nextReady, type Page, settle, unlessDialog } from './client.ts'
import { evaluate, onElement } from './page-eval.ts'
import { changesText, snapshotText } from './page-reader.ts'
import { COVERED, HTML_DRAG, SCROLL, UNSENT, WAIT } from './page-scripts.ts'
import type { Asks } from './permission.ts'
import { checkCdp, checkUpload, type Verdict, type Where } from './safety.ts'
import type { FrameNode, RefTarget } from './snapshot.ts'
import { type Connection, tabOf, worldOf } from './tab-connections.ts'

// Once a page is ready, the most to wait for its network to go quiet: a page that keeps fetching is read as it is then.
export const QUIET_CAP_MS = 1500
// The most the page is asked to stay busy for (IDLE): a page that never stops (an animation in script, a ticker) is
// read as it is then.
const IDLE_CAP_MS = 100
// When the page can't be asked (its isolated world went with a navigation), the quiet that stands in for its answer.
const IDLE_FALLBACK_MS = 60

// Keys browser_act's press understands besides a single character: [key, code, keyCode].
const KEYS: Record<string, [string, string, number]> = {
  Enter: ['Enter', 'Enter', 13],
  Tab: ['Tab', 'Tab', 9],
  Escape: ['Escape', 'Escape', 27],
  Backspace: ['Backspace', 'Backspace', 8],
  Delete: ['Delete', 'Delete', 46],
  Space: [' ', 'Space', 32],
  ArrowUp: ['ArrowUp', 'ArrowUp', 38],
  ArrowDown: ['ArrowDown', 'ArrowDown', 40],
  ArrowLeft: ['ArrowLeft', 'ArrowLeft', 37],
  ArrowRight: ['ArrowRight', 'ArrowRight', 39],
  Home: ['Home', 'Home', 36],
  End: ['End', 'End', 35],
  PageUp: ['PageUp', 'PageUp', 33],
  PageDown: ['PageDown', 'PageDown', 34],
}
const MODIFIERS: Record<string, number> = { Alt: 1, Control: 2, Meta: 4, Shift: 8 }

// browser_act's actions.
export const ACTIONS = ['click', 'hover', 'check', 'uncheck', 'select', 'type', 'drag', 'upload', 'press', 'scroll', 'wait', 'accept', 'dismiss']
// The most steps one browser_act call runs.
const STEPS_MAX = 20
// How long a wait waits unless told, and the most it may; and the quiet that counts as an idle network (as Playwright's
// networkidle).
const WAIT_DEFAULT_MS = 10_000
const WAIT_MAX_MS = 60_000
const IDLE_QUIET_MS = 500
// How long a page has to say what closing it would lose.
const HOLDS_MS = 5000
// How many moves a pointer drag makes between where it starts and where it ends.
const DRAG_STEPS = 8

export const target = (connection: Connection, page: Page, ref: unknown) => {
  if (typeof ref !== 'string' || !ref.trim()) throw new Error('Give the ref of an element from the snapshot, e.g. e12')
  const found = tabOf(connection, page).refs.get(ref.trim())
  if (!found) throw new Error(`No element ${ref} on this page: take a browser_snapshot for current refs`)
  return found
}

// The first element on the tab's page (its own document, not its frames') that matches a CSS selector.
const bySelector = async (client: CdpClient, page: Page, selector: string): Promise<RefTarget> => {
  const { result, exceptionDetails } = await client.send<{ result: { objectId?: string; subtype?: string }; exceptionDetails?: unknown }>(
    'Runtime.evaluate',
    { expression: `document.querySelector(${JSON.stringify(selector)})` },
    page.sessionId,
  )
  if (exceptionDetails) throw new Error(`${JSON.stringify(selector)} is not a CSS selector`)
  if (!result.objectId) throw new Error(`Nothing on the page matches ${JSON.stringify(selector)}`)
  try {
    const { node } = await client.send<{ node: { backendNodeId: number } }>('DOM.describeNode', { objectId: result.objectId }, page.sessionId)
    return { session: page.sessionId, backendNodeId: node.backendNodeId }
  } finally {
    void client.send('Runtime.releaseObject', { objectId: result.objectId }, page.sessionId).catch(() => {})
  }
}

// An element named by a ref (e12) or, failing that, a CSS selector.
export const element = async (connection: Connection, page: Page, ref: unknown, selector: unknown): Promise<RefTarget & { name: string }> => {
  if (typeof ref === 'string' && ref.trim()) return { ...target(connection, page, ref), name: ref.trim() }
  if (typeof selector === 'string' && selector.trim()) return { ...(await bySelector(connection.client, page, selector.trim())), name: JSON.stringify(selector.trim()) }
  throw new Error('Give the ref of an element from the snapshot (e12), or a CSS selector')
}

// The element's middle on the screen, scrolled into view first.
const pointOf = async (client: CdpClient, session: string, backendNodeId: number, scroll = true) => {
  if (scroll) await client.send('DOM.scrollIntoViewIfNeeded', { backendNodeId }, session).catch(() => {})
  const { quads } = await client.send<{ quads: number[][] }>('DOM.getContentQuads', { backendNodeId }, session)
  const quad = quads.find((q) => q.length === 8)
  if (!quad) throw new Error('That element is not visible on the page')
  const x = (quad[0]! + quad[2]! + quad[4]! + quad[6]!) / 4
  const y = (quad[1]! + quad[3]! + quad[5]! + quad[7]!) / 4
  return { x, y }
}

// The three mouse events go together, not each after the last's answer: Chrome runs a session's calls in order. First
// what's under the pointer: something on top (a cookie banner, a sticky header, a modal) would take the click, so the
// agent hears what covers it instead.
const click = async (client: CdpClient, session: string, backendNodeId: number, ref: string) => {
  const { x, y } = await pointOf(client, session, backendNodeId)
  const cover = await onElement<string | null>(client, session, backendNodeId, COVERED, [x, y]).catch(() => null)
  if (typeof cover === 'string' && cover) {
    throw new Error(`${ref} is covered by ${cover}, which would take the click: close it or scroll it away first, or focus ${ref} and press Enter`)
  }
  await Promise.all([
    client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, session),
    client.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, session),
    client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }, session),
  ])
}

// A key combination (Control+a) as the two events that press it.
const keysOf = (combo: string) => {
  const parts = combo.split('+').filter(Boolean)
  const name = parts.pop() ?? ''
  let modifiers = 0
  for (const part of parts) {
    const bit = MODIFIERS[part]
    if (!bit) throw new Error(`Unknown modifier ${part}: use Alt, Control, Meta or Shift`)
    modifiers |= bit
  }
  const known = KEYS[name]
  if (!known && [...name].length !== 1) throw new Error(`Unknown key ${name}: a single character, or one of ${Object.keys(KEYS).join(', ')}`)
  const [key, code, keyCode] = known ?? [name, name.length === 1 && /[a-z]/i.test(name) ? `Key${name.toUpperCase()}` : '', name.toUpperCase().charCodeAt(0)]
  const text = modifiers & ~MODIFIERS.Shift! ? undefined : key === 'Enter' ? '\r' : key.length === 1 ? key : undefined
  const base = { key, code, windowsVirtualKeyCode: keyCode, modifiers }
  return [{ type: text ? 'keyDown' : 'rawKeyDown', ...base, ...(text && { text }) }, { type: 'keyUp', ...base }]
}
const press = (client: CdpClient, session: string, combo: string) =>
  Promise.all(keysOf(combo).map((event) => client.send('Input.dispatchKeyEvent', event, session)))

// The files an upload names.
const filesOf = (input: Record<string, any>) => {
  const files: string[] = Array.isArray(input.files) ? input.files.map(String) : []
  if (!files.length || files.some((f) => !f.startsWith('/'))) throw new Error('Give files as absolute paths')
  return files
}

// Whether the keys a press names may be pressed: Control+V brings the user's clipboard into the page.
const checkPress = (input: Record<string, any>, where: Where) => checkCdp('Input.dispatchKeyEvent', keysOf(String(input.value ?? ''))[0], where)

// What a browser_act call's steps ask about by themselves, as far as it can be told before they run: on the page the tab
// shows now. One that can't run (no such key, no files) asks nothing: it fails when its turn comes.
export const carriedBy = (steps: unknown[], where: Where): Verdict[] =>
  steps.slice(0, STEPS_MAX).flatMap((raw) => {
    const step = raw && typeof raw === 'object' ? (raw as Record<string, any>) : {}
    try {
      if (step.action === 'upload') return [checkUpload(filesOf(step), where)]
      if (step.action === 'press') return [checkPress(step, where)]
    } catch {}
    return []
  })

// Types into the focused element: what's in it is selected and replaced, unless append; submit presses Enter after.
export const typeInto = async (client: CdpClient, at: RefTarget, text: string, append: boolean, submit: boolean) => {
  await client.send('DOM.focus', { backendNodeId: at.backendNodeId }, at.session)
  if (!append) {
    await onElement(
      client,
      at.session,
      at.backendNodeId,
      `function () {
        if ('value' in this && typeof this.select === 'function') this.select()
        else if (this.isContentEditable) { const range = document.createRange(); range.selectNodeContents(this); const s = getSelection(); s.removeAllRanges(); s.addRange(range) }
      }`,
    )
    await Promise.all([
      client.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 }, at.session),
      client.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 }, at.session),
      client.send('Input.insertText', { text }, at.session),
    ])
  } else await client.send('Input.insertText', { text }, at.session)
  if (submit) await press(client, at.session, 'Enter')
}

// Scrolls the page, or the box an element sits in, and says where it got to. With an element and no direction, it's
// brought into view. Script, not wheel events: it lands at once (smooth scrolling off for it), and a page that
// doesn't scroll itself (an app with its own scroller) scrolls its biggest box on screen.
const scroll = async (client: CdpClient, page: Page, at: (RefTarget & { name: string }) | undefined, value: string) => {
  const fn = SCROLL
  const args = [value]
  const said = at
    ? await onElement<string>(client, at.session, at.backendNodeId, fn, args)
    : await evaluate<string>(client, page.sessionId, `(${fn}).apply(null, ${JSON.stringify(args)})`)
  return at ? said.replace('the element', at.name) : said
}

// Drags one element onto another. A source marked draggable (HTML drag and drop) gets the drag events in the page
// with one DataTransfer between them: Chrome's own drag would be the computer's, under the user's pointer. Anything
// else (sortable lists, sliders, canvases that follow the pointer) gets the mouse pressed on it, moved over in steps
// and let go on the other, with Chrome told to keep any drag it starts to itself.
const drag = async (client: CdpClient, from: RefTarget & { name: string }, to: RefTarget & { name: string }) => {
  if (from.session !== to.session) throw new Error(`${from.name} and ${to.name} are in different frames: drag within one`)
  const start = await pointOf(client, from.session, from.backendNodeId)
  const end = await pointOf(client, to.session, to.backendNodeId, false).catch(() => undefined)
  if (!end) throw new Error(`${to.name} isn't on screen with ${from.name}: scroll so both show, then drag`)
  const html = await onElement<boolean>(client, from.session, from.backendNodeId, `function () { return !!this.closest('[draggable=true]') }`)
  if (html) {
    const { object } = await client.send<{ object: { objectId: string } }>('DOM.resolveNode', { backendNodeId: to.backendNodeId }, to.session)
    const source = await client.send<{ object: { objectId: string } }>('DOM.resolveNode', { backendNodeId: from.backendNodeId }, from.session)
    try {
      const { exceptionDetails } = await client.send<{ exceptionDetails?: { exception?: { description?: string } } }>(
        'Runtime.callFunctionOn',
        { objectId: source.object.objectId, functionDeclaration: HTML_DRAG, arguments: [{ objectId: object.objectId }, { value: [start.x, start.y, end.x, end.y] }], returnByValue: true },
        from.session,
      )
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description?.split('\n')[0] ?? 'The page threw')
    } finally {
      for (const id of [object.objectId, source.object.objectId]) void client.send('Runtime.releaseObject', { objectId: id }, from.session).catch(() => {})
    }
    return
  }
  await client.send('Input.setInterceptDrags', { enabled: true }, from.session).catch(() => {})
  try {
    const mouse = (type: string, { x, y }: { x: number; y: number }, extra: object = {}) =>
      client.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', ...extra }, from.session)
    await mouse('mouseMoved', start, { button: 'none' })
    await mouse('mousePressed', start, { clickCount: 1, buttons: 1 })
    // In steps, each answered before the next, so a list that starts dragging after a few pixels sees it start.
    for (let i = 1; i <= DRAG_STEPS; i++) {
      await mouse('mouseMoved', { x: start.x + ((end.x - start.x) * i) / DRAG_STEPS, y: start.y + ((end.y - start.y) * i) / DRAG_STEPS }, { buttons: 1 })
    }
    await mouse('mouseReleased', end, { clickCount: 1, buttons: 0 })
  } finally {
    void client.send('Input.setInterceptDrags', { enabled: false }, from.session).catch(() => {})
  }
}

// own (it sees the same page, whatever its origin), and cross-site ones through their own sessions, theirs too. A
// frame that can't be reached is left out.
const frameDocs = async (client: CdpClient, page: Page) => {
  const docs: [string, number | undefined][] = []
  const add = async (session: string, own: boolean) => {
    if (own) docs.push([session, undefined])
    const { frameTree } = await client.send<{ frameTree: FrameNode }>('Page.getFrameTree', {}, session)
    const ids: string[] = []
    const walk = (node: FrameNode): void => node.childFrames?.forEach((child) => void (ids.push(child.frame.id), walk(child)))
    walk(frameTree)
    await Promise.all(
      ids.map(async (frameId) => {
        const world = await client.send<{ executionContextId: number }>('Page.createIsolatedWorld', { frameId, worldName: 'kothar' }, session).catch(() => undefined)
        if (world?.executionContextId) docs.push([session, world.executionContextId])
      }),
    )
  }
  await Promise.all([add(page.sessionId, false), ...[...page.children.values()].map((session) => add(session, true))].map((p) => p.catch(() => {})))
  return docs
}

// Asks the tab's page whether it's done (IDLE), in Kothar's isolated world in it (made once per document, so the page
// never sees it and can't change what it uses). If the page can't be asked, a short quiet stands in.
export const idleOf = (connection: Connection, page: Page) => async () => {
  const client = connection.client
  const tab = tabOf(connection, page)
  const contextId = await worldOf(connection, page)
  const world = tab.world
  try {
    await evaluate(client, page.sessionId, `kothar.idle(${IDLE_CAP_MS})`, IDLE_CAP_MS + 5000, contextId)
  } catch {
    // Its document went (a navigation), or the page couldn't run it: make the world again next time.
    if (tab.world === world) tab.world = undefined
    await new Promise((resolve) => setTimeout(resolve, IDLE_FALLBACK_MS))
  }
}

// What closing the tab would lose (tab-tidy.ts): text typed in it, or in a frame of it, and not sent, or a load still
// going. Throws when the page doesn't answer.
export const holds = async (connection: Connection, page: Page): Promise<'unsent' | 'loading' | undefined> => {
  const { client, pages } = connection
  await pages.prepare(page)
  const state = await evaluate<string>(client, page.sessionId, 'document.readyState', HOLDS_MS)
  const docs: [string, number | undefined][] = [[page.sessionId, undefined], ...(await frameDocs(client, page))]
  const typed = await Promise.all(
    docs.map(([session, contextId], i) =>
      evaluate<boolean>(client, session, UNSENT, HOLDS_MS, contextId).catch((error) => {
        if (i) return false
        throw error
      }),
    ),
  )
  return typed.includes(true) ? 'unsent' : state !== 'complete' || page.arriving !== undefined ? 'loading' : undefined
}

// A step as the Activity and a failure name it: "click e12", "wait "Saved"".
export const stepName = (input: Record<string, any>) =>
  [input.action, input.ref ?? (input.selector && JSON.stringify(input.selector)), input.to && `onto ${input.to}`, input.text !== undefined && JSON.stringify(String(input.text)), input.value !== undefined && input.action !== 'type' && String(input.value)]
    .filter(Boolean)
    .join(' ')

// What an agent hears after acting: the new page whole if the tab went to one, else what changed, after any notes.
export const afterText = async (connection: Connection, page: Page, navigated: boolean | 'dialog', notes: string[]) => {
  const text = navigated ? await snapshotText(connection, page) : await changesText(connection, page)
  return notes.length ? `${notes.join('\n')}\n${text}` : text
}

// settleMs: how long the network must be quiet before a new page is read; readyCapMs: the most a page that arrived waits
// to count as ready.
export function createPageActions({ settleMs, readyCapMs }: { settleMs: number; readyCapMs: number }) {
  // Waits for what an action set off, and no longer: the requests it started, or a new page to be ready, then a quiet
  // network (up to QUIET_CAP_MS), and the page itself done with it (IDLE). An action that sets nothing off is done as soon
  // as the page says so, a few milliseconds. Says whether the tab went to a new page, or 'dialog' when the action opened
  // a JavaScript dialog, which pauses the page until it's answered.
  const afterAction = async (connection: Connection, page: Page, run: () => Promise<unknown>): Promise<boolean | 'dialog'> => {
    const client = connection.client
    const url = page.url
    // The page is about to change: a cursor from before reads it again.
    tabOf(connection, page).paged = undefined
    // Made when a navigation starts, so its document's ready events are the ones waited for.
    let ready: Promise<unknown> | undefined
    const started = (params: { frameId?: string }, sessionId: string | undefined) => {
      if (sessionId === page.sessionId && params.frameId === page.targetId) ready ??= nextReady(client, page, 10_000, readyCapMs)
    }
    const offs = [client.on('Page.frameRequestedNavigation', started), client.on('Page.frameStartedLoading', started)]
    const idle = idleOf(connection, page)
    try {
      const how = await unlessDialog(client, page, async () => {
        await run()
        // Going to a new page: its own wait below.
        await settle(client, page, { timeoutMs: QUIET_CAP_MS, quietMs: 0, idle: () => (ready ? Promise.resolve() : idle()) })
      })
      if (how === 'dialog') return how
    } finally {
      for (const off of offs) off()
    }
    if (ready && (await unlessDialog(client, page, () => settle(client, page, { load: ready, timeoutMs: 10_000, quietMs: settleMs, capMs: QUIET_CAP_MS, loadedQuietMs: 0, idle: idleOf(connection, page) }))) === 'dialog') {
      return 'dialog'
    }
    // A download it set off: saved before the agent hears what changed, so its note comes with this result.
    await connection.quiet.settled(page.sessionId)
    return ready !== undefined || page.url !== url
  }

  // Waits until text shows on the tab's page (or, with gone, stops showing), an element matching a selector shows (or
  // goes), or the network goes quiet; at most timeoutMs. Watched in the page, which answers when it happens: no polling
  // from here. A navigation meanwhile is waited through, and the new page watched. Says how long it took.
  // The documents of a tab's frames, as [session, execution context]: same-site ones in an isolated world of their
  const waitFor = async (connection: Connection, page: Page, input: Record<string, any>) => {
    const client = connection.client
    const timeoutMs = Math.max(0, Math.min(WAIT_MAX_MS, Number(input.timeout) || WAIT_DEFAULT_MS))
    const text = typeof input.text === 'string' && input.text.trim() ? input.text.replace(/\s+/g, ' ').trim() : undefined
    const selector = typeof input.selector === 'string' && input.selector.trim() ? input.selector.trim() : undefined
    const gone = input.gone === true
    const began = Date.now()
    const took = () => `${((Date.now() - began) / 1000).toFixed(1)} s`
    const secs = `${(timeoutMs / 1000).toLocaleString()} s`
    if (!text && !selector) {
      if (!input.idle) throw new Error('Say what to wait for: text, selector (either with gone: true to wait for it to go), or idle: true')
      const how = await settle(client, page, { timeoutMs, quietMs: IDLE_QUIET_MS })
      if (how !== 'settled') throw new Error(`The network was still busy after ${secs}`)
      return `The network went quiet after ${took()}.`
    }
    const what = text ? JSON.stringify(text) : `An element matching ${JSON.stringify(selector)}`
    for (;;) {
      const left = timeoutMs - (Date.now() - began)
      try {
        const watch = `(${WAIT})(${JSON.stringify(text ?? null)}, ${JSON.stringify(selector ?? null)}, ${gone}, ${Math.max(0, left)})`
        // The tab's document, and each frame's in it: one that goes away counts as without it.
        const tab = evaluate<boolean>(client, page.sessionId, watch, left + 2000)
        // Its failure is taken below; meanwhile, while the frames are found, it isn't an unhandled one.
        tab.catch(() => {})
        const each = [
          tab,
          ...(await frameDocs(client, page)).map(([session, contextId]) => evaluate<boolean>(client, session, watch, left + 2000, contextId).catch(() => gone)),
        ]
        // Shown in any of them, or gone from all.
        const met = gone ? (await Promise.all(each)).every(Boolean) : await new Promise<boolean>((resolve, reject) => {
          let open = each.length
          for (const one of each) one.then((yes) => (yes ? resolve(true) : --open || resolve(false)), reject)
        })
        if (met) return `${what} ${gone ? 'went' : 'showed'} after ${took()}.`
        throw new Error(`${what} ${gone ? 'was still on the page' : "didn't show"} after ${secs}`)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        // The page went away under the watch: watch the next one once it's ready.
        if (!/context was destroyed|navigated or closed|Cannot find context/i.test(message) || Date.now() - began >= timeoutMs) {
          if (/SyntaxError|not a valid selector/i.test(message)) throw new Error(`${JSON.stringify(selector)} is not a CSS selector`)
          throw error
        }
        await nextReady(client, page, Math.max(1, timeoutMs - (Date.now() - began)), readyCapMs).catch(() => {})
      }
    }
  }

  // One action on the chat's tab (browser_act's input, or a step of its steps). Says whether the tab went to a new page
  // (or 'dialog': one opened), and anything worth saying beyond what changed (where a scroll got to, how long a wait
  // took).
  const actOnce = async (connection: Connection, page: Page, input: Record<string, any>, asks: Asks): Promise<{ navigated: boolean | 'dialog'; note?: string }> => {
    const client = connection.client
    const action = String(input.action ?? '')
    if (action === 'accept' || action === 'dismiss') {
      const dialog = page.dialog
      if (!dialog) throw new Error('No dialog is open on your tab')
      // Answered: the page runs again, and what it does next (a navigation, another dialog) is waited for as usual.
      page.dialog = undefined
      const answer = { accept: action === 'accept', ...(input.value !== undefined && { promptText: String(input.value) }) }
      const navigated = await afterAction(connection, page, () =>
        client.send('Page.handleJavaScriptDialog', answer, page.sessionId).catch((error) => {
          page.dialog ??= dialog
          throw error
        }),
      )
      return { navigated }
    }
    if (page.dialog) return { navigated: 'dialog' }
    if (action === 'wait') {
      const url = page.url
      tabOf(connection, page).paged = undefined
      const note = await waitFor(connection, page, input)
      return { navigated: page.url !== url, note }
    }
    let note: string | undefined
    const navigated = await afterAction(connection, page, async () => {
      if (action === 'press') {
        await asks.permit(checkPress(input, { page: page.url }))
        if (input.ref || input.selector) {
          const at = await element(connection, page, input.ref, input.selector)
          await client.send('DOM.focus', { backendNodeId: at.backendNodeId }, at.session)
        }
        return press(client, page.sessionId, String(input.value ?? ''))
      }
      if (action === 'scroll') {
        const at = input.ref || input.selector ? await element(connection, page, input.ref, input.selector) : undefined
        note = await scroll(client, page, at, String(input.value ?? (at ? 'into view' : 'down')))
        return
      }
      const at = await element(connection, page, input.ref, input.selector)
      if (action === 'click') return click(client, at.session, at.backendNodeId, at.name)
      if (action === 'type') return typeInto(client, at, String(input.text ?? input.value ?? ''), input.append === true, input.submit === true)
      if (action === 'drag') {
        const to = String(input.to ?? '').trim()
        if (!to) throw new Error('Give to: the ref (or CSS selector) of the element to drop on')
        return drag(client, at, /^\[?e\d+\]?$/.test(to) ? await element(connection, page, to, undefined) : await element(connection, page, undefined, to))
      }
      if (action === 'hover') {
        const { x, y } = await pointOf(client, at.session, at.backendNodeId)
        return client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, at.session)
      }
      if (action === 'check' || action === 'uncheck') {
        const checked = await onElement<boolean>(client, at.session, at.backendNodeId, 'function () { return this.checked ?? this.getAttribute("aria-checked") === "true" }')
        if (checked !== (action === 'check')) await click(client, at.session, at.backendNodeId, at.name)
        return
      }
      if (action === 'select') {
        const wanted = String(input.value ?? '')
        const picked = await onElement<string | null>(
          client,
          at.session,
          at.backendNodeId,
          `function (wanted) {
            if (!(this instanceof HTMLSelectElement)) throw new Error('Not a <select>: click it and the option instead')
            const option = [...this.options].find((o) => o.label === wanted || o.value === wanted || o.text.trim() === wanted)
            if (!option) return null
            option.selected = true
            this.dispatchEvent(new Event('input', { bubbles: true }))
            this.dispatchEvent(new Event('change', { bubbles: true }))
            return option.label
          }`,
          [wanted],
        )
        if (picked === null) throw new Error(`No option ${JSON.stringify(wanted)} in that list`)
        return
      }
      if (action === 'upload') {
        const files = filesOf(input)
        await asks.permit(checkUpload(files, { page: page.url }))
        return client.send('DOM.setFileInputFiles', { files, backendNodeId: at.backendNodeId }, at.session)
      }
      throw new Error(`Unknown action ${action}`)
    })
    return { navigated, ...(note && { note }) }
  }

  // browser_act's steps, one after another, each waiting for what it set off as a single action does. The first that
  // fails stops the rest; either way the agent hears once, at the end, what changed in all.
  const runSteps = async (connection: Connection, page: Page, steps: unknown[], asks: Asks) => {
    if (steps.length > STEPS_MAX) throw new Error(`At most ${STEPS_MAX} steps in one call`)
    const notes: string[] = []
    let navigated: boolean | 'dialog' = false
    for (const [i, raw] of steps.entries()) {
      const step = raw && typeof raw === 'object' ? (raw as Record<string, any>) : {}
      const label = `Step ${i + 1} of ${steps.length} (${stepName(step) || 'steps'})`
      try {
        if ('steps' in step) throw new Error('A step has no steps of its own')
        const done = await actOnce(connection, page, step, asks)
        if (done.note) notes.push(`${label}: ${done.note}`)
        if (done.navigated === 'dialog') {
          if (i < steps.length - 1) notes.push(`${label} opened a dialog, so the steps after it didn't run.`)
          navigated = 'dialog'
          break
        }
        navigated ||= done.navigated
      } catch (error) {
        const message = error instanceof CdpError ? `${error.method}: ${error.message}` : error instanceof Error ? error.message : String(error)
        notes.push(`${label} failed: ${message}${i < steps.length - 1 ? '. The steps after it didn\'t run.' : ''}`)
        return afterText(connection, page, navigated, notes)
      }
    }
    notes.unshift(`Did all ${steps.length} steps.`)
    return afterText(connection, page, navigated, notes)
  }

  return { afterAction, actOnce, runSteps }
}
