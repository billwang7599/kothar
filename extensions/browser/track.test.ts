// @vitest-environment jsdom
// TRACK, the watcher a read runs in Kothar's isolated world (page-reader.ts), on a page with open shadow roots: what it says
// to read again. Run in jsdom, which has shadow roots and MutationObserver but no layout: every element counts as shown
// unless it or what holds it is hidden, and nothing is modal.
import { describe, expect, it } from 'vitest'
import { TRACK } from './track.ts'

const DEEP = 0
const SHALLOW = 1

const proto = Element.prototype as unknown as { checkVisibility: () => boolean }
const shown = (el: Element | null): boolean => !el || (!el.hasAttribute('hidden') && shown(el.parentElement ?? ((el.getRootNode() as ShadowRoot).host ?? null)))
proto.checkVisibility = function (this: Element) {
  return shown(this)
}
// jsdom's selectors don't know :modal; nothing here is.
for (const Type of [Document, ShadowRoot, Element]) {
  const query = Type.prototype.querySelector
  Type.prototype.querySelector = function (this: ParentNode, selector: string) {
    return selector === ':modal' ? null : query.call(this, selector)
  } as typeof query
}

function pageWith(body: string) {
  // A new document: nothing watched in it yet.
  delete (globalThis as { kotharWatch?: unknown }).kotharWatch
  document.body.innerHTML = body
  const track = new Function(`return (${TRACK})`)() as (mode: string) => unknown
  // What take says, as [what, how] with each node named by its id (or its text).
  const take = () => {
    const out = track('take')
    if (!Array.isArray(out)) return out
    const pairs: [string, number][] = []
    for (let i = 0; i < out.length; i += 2) pairs.push([(out[i] as Element).id || `"${(out[i] as Node).textContent}"`, out[i + 1] as number])
    return pairs.sort()
  }
  return { document, track, take }
}

describe('TRACK on a page with shadow DOM', () => {
  const CARDS = '<x-card id="card"><span id="light">light</span></x-card><div id="later"><b>later</b></div><x-card id="other"></x-card>'
  const setup = () => {
    const page = pageWith(CARDS)
    const shadow = page.document.getElementById('card')!.attachShadow({ mode: 'open' })
    shadow.innerHTML = '<section id="inside"><h3 id="title">Card</h3><button id="open">Open</button><slot></slot><slot name="extra"></slot></section>'
    page.document.getElementById('other')!.attachShadow({ mode: 'open' }).innerHTML = '<p id="deeper">Deeper</p>'
    // The first read finds the shadow roots after the tree is read ('base'), so the next is whole; watched from then
    // on, not given up on as a page whose changes it can't see.
    expect(page.track('start')).toBe(true)
    expect(page.track('base')).toBe(true)
    expect(page.take()).toBe('whole')
    expect(page.track('start')).toBe(true)
    expect(page.track('base')).toBe(true)
    return { ...page, shadow }
  }

  it('reads again what changed inside a shadow root, not the whole page', () => {
    const { shadow, take } = setup()
    expect(take()).toEqual([])
    shadow.getElementById('title')!.firstChild!.textContent = 'Card, changed'
    expect(take()).toEqual([['"Card, changed"', DEEP]])
    const button = shadow.ownerDocument.createElement('button')
    button.textContent = 'Added'
    shadow.getElementById('inside')!.append(button)
    expect(take()).toEqual([['inside', SHALLOW]])
  })

  it("reads a host whole when where its children show changes: a child added or moved to another slot, or the shadow tree's own children", () => {
    const { document, shadow, take } = setup()
    const span = document.createElement('span')
    span.textContent = 'new light'
    document.getElementById('card')!.append(span)
    expect(take()).toEqual([['card', DEEP]])
    document.getElementById('light')!.slot = 'extra'
    expect(take()).toEqual([['card', DEEP], ['light', DEEP]])
    shadow.append(document.createElement('hr'))
    expect(take()).toEqual([['card', DEEP]])
  })

  it('reads a host whole when it gets a shadow root, and watches that root from then on', () => {
    const { document, take } = setup()
    const late = document.getElementById('later')!.attachShadow({ mode: 'open' })
    late.innerHTML = '<h2 id="late">Late</h2>'
    expect(take()).toEqual([['later', DEEP]])
    late.getElementById('late')!.firstChild!.textContent = 'Late, changed'
    expect(take()).toEqual([['"Late, changed"', DEEP]])
  })

  it('sees what was hidden or shown inside a shadow root, and in a root inside it', () => {
    const { document, shadow, take } = setup()
    shadow.getElementById('open')!.setAttribute('hidden', '')
    // The attribute itself, and what checkVisibility says now: the element whole, its parent's children again.
    expect(take()).toEqual([['inside', SHALLOW], ['open', DEEP]])
    const deeper = document.getElementById('other')!.shadowRoot!.getElementById('deeper')!
    deeper.firstChild!.textContent = 'Deeper, changed'
    expect(take()).toEqual([['"Deeper, changed"', DEEP]])
  })

  it("reads whole when a shadow root came between the tree's read and its base", () => {
    const { document, track, take } = setup()
    expect(track('start')).toBe(true)
    document.getElementById('later')!.attachShadow({ mode: 'open' }).innerHTML = '<p>Late</p>'
    expect(track('base')).toBe(true)
    expect(take()).toBe('whole')
  })

  it("doesn't walk a page with no shadow roots for them before its tree is read", () => {
    const page = pageWith('<p id="plain">Plain</p>')
    let walked = 0
    const all = document.getElementsByTagName
    document.getElementsByTagName = function (this: Document, name: string) {
      walked++
      return all.call(this, name)
    } as typeof all
    try {
      expect(page.track('start')).toBe(true)
      expect(walked).toBe(0)
      expect(page.track('base')).toBe(true)
      expect(walked).toBe(1)
      document.getElementById('plain')!.firstChild!.textContent = 'Changed'
      expect(page.take()).toEqual([['"Changed"', DEEP]])
    } finally {
      document.getElementsByTagName = all
    }
  })
})
