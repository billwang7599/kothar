import { describe, expect, it } from 'vitest'
import { trimTree } from './chrome-extension/agent.js'
import { AXCache, type AXNode, format, interactive, Refs, render, shortUrl } from './snapshot.ts'

// A tiny accessibility tree, as Accessibility.getFullAXTree gives one: [id, parent, role, name, props, backend id].
type Spec = [string, string | undefined, string, string?, Record<string, unknown>?, number?, { ignored?: boolean; value?: string }?]
const tree = (specs: Spec[]): AXNode[] =>
  specs.map(([nodeId, parentId, role, name, props, backend, more]) => ({
    nodeId,
    ...(parentId && { parentId }),
    role: { value: role },
    name: { value: name ?? '' },
    properties: Object.entries(props ?? {}).map(([n, value]) => ({ name: n, value: { value } })),
    childIds: specs.filter((s) => s[1] === nodeId).map((s) => s[0]),
    ...(backend !== undefined && { backendDOMNodeId: backend }),
    ...(more?.ignored && { ignored: true }),
    ...(more?.value !== undefined && { value: { value: more.value } }),
  }))

const page: Spec[] = [
  ['1', undefined, 'RootWebArea', 'Shop', { url: 'https://shop.test/cart' }, 1],
  ['2', '1', 'none', '', {}, 2, { ignored: true }],
  ['3', '2', 'navigation', 'Main', {}, 3],
  ['4', '3', 'list', '', {}, 4],
  ['5', '4', 'listitem', '', { level: 1 }, 5],
  ['6', '5', 'ListMarker', '• ', {}, 6],
  ['7', '5', 'link', 'Home', { focusable: true, url: 'https://shop.test/' }, 7],
  ['8', '7', 'StaticText', 'Home', {}, 8],
  ['9', '8', 'InlineTextBox', 'Home'],
  ['10', '2', 'main', '', {}, 10],
  ['11', '10', 'heading', 'Your cart', { level: 1 }, 11],
  ['12', '11', 'StaticText', 'Your cart', {}, 12],
  ['13', '10', 'generic', '', {}, 13],
  ['14', '13', 'LabelText', '', {}, 14],
  ['15', '14', 'StaticText', 'Coupon', {}, 15],
  ['16', '13', 'textbox', 'Coupon', { focusable: true, required: true }, 16, { value: 'SAVE10' }],
  ['17', '16', 'generic', '', {}, 17],
  ['18', '10', 'paragraph', '', {}, 18],
  ['19', '18', 'StaticText', 'Total is', {}, 19],
  ['20', '18', 'StaticText', '$12', {}, 20],
  ['21', '10', 'checkbox', 'Gift wrap', { focusable: true, checked: 'true' }, 21],
  ['22', '10', 'link', '3 comments', { focusable: true, url: 'https://elsewhere.test/c' }, 22],
  ['23', '22', 'StaticText', '3', {}, 23],
  ['24', '10', 'Iframe', 'Pay', {}, 24],
  ['25', '10', 'button', 'Expand', { focusable: true, expanded: false, disabled: true }, 25],
]

describe('render', () => {
  it('names a link or button with no text by its title, else its picture', () => {
    const nodes = tree([
      ['1', undefined, 'RootWebArea', 'HN', { url: 'https://news.test/' }, 1],
      ['2', '1', 'link', '', { focusable: true, url: 'https://news.test/vote?id=1' }, 2],
      ['3', '1', 'link', '', { focusable: true, url: 'https://news.test/' }, 3],
      ['4', '3', 'image', 'Home', {}, 4],
    ])
    nodes[1]!.description = { value: 'upvote' }
    expect(format(render({ session: '', nodes }, { refs: new Refs() }))).toEqual([
      '- link "upvote" [e1] /vote?id=1',
      '- link "Home" [e2] /',
    ])
  })

  it('says a container named by its contents once, by its lines, and leaves out text that only separates', () => {
    const refs = new Refs()
    const nodes = tree([
      ['1', undefined, 'RootWebArea', 'HN', { url: 'https://news.test/' }, 1],
      ['2', '1', 'table', '', {}, 2],
      ['3', '2', 'row', '', {}, 3],
      ['4', '3', 'cell', '1052 points by terramex 8 hours ago | 290 comments', {}, 4],
      ['5', '4', 'StaticText', '1052 points', {}, 5],
      ['6', '4', 'StaticText', ' by ', {}, 6],
      ['7', '4', 'link', 'terramex', { focusable: true, url: 'https://news.test/user?id=terramex' }, 7],
      ['8', '7', 'StaticText', 'terramex', {}, 8],
      ['9', '4', 'StaticText', ' 8 hours ago ', {}, 9],
      ['10', '4', 'StaticText', '|', {}, 10],
      ['11', '4', 'link', '290 comments', { focusable: true, url: 'https://news.test/item?id=1' }, 11],
      ['12', '11', 'StaticText', '290 comments', {}, 12],
      // A cell whose one text is its name keeps it on its own line.
      ['13', '3', 'cell', '42.', {}, 13],
      ['14', '13', 'StaticText', '42.', {}, 14],
      // A heading keeps its name, even made of its contents.
      ['15', '1', 'heading', 'Ask HN: what now', { level: 2 }, 15],
      ['16', '15', 'StaticText', 'Ask HN: ', {}, 16],
      ['17', '15', 'link', 'what now', { focusable: true, url: 'https://news.test/item?id=2' }, 17],
      ['18', '17', 'StaticText', 'what now', {}, 18],
      // A named region (its name its own, from aria-label) keeps it.
      ['19', '1', 'region', 'Footer', {}, 19],
      ['20', '19', 'StaticText', 'Made here', {}, 20],
    ])
    const lines = format(render({ session: '', nodes }, { refs }))
    expect(lines).toEqual([
      '- table',
      '  - row',
      '    - cell',
      '      - text "1052 points by"',
      '      - link "terramex" [e1] /user?id=terramex',
      '      - text "8 hours ago"',
      '      - link "290 comments" [e2] /item?id=1',
      '    - cell "42."',
      '- heading 2 "Ask HN: what now"',
      '  - link "what now" [e3] /item?id=2',
      '- region "Footer"',
      '  - text "Made here"',
    ])
  })

  it('keeps what a reader needs, one line each, with refs on controls', () => {
    const refs = new Refs()
    const frame: AXNode[] = tree([
      ['1', undefined, 'RootWebArea', 'Pay', { url: 'https://pay.test/' }, 1],
      ['2', '1', 'button', 'Pay now', { focusable: true }, 7],
    ])
    const lines = format(render({ session: '', nodes: tree(page), children: new Map([[24, { session: 'S2', nodes: frame }]]) }, { refs }))
    expect(lines).toEqual([
      '- navigation "Main"',
      '  - listitem: link "Home" [e1] /',
      '- main',
      '  - heading 1 "Your cart"',
      '  - textbox "Coupon" = "SAVE10" [required] [e2]',
      '  - text "Total is $12"',
      '  - checkbox "Gift wrap" [checked] [e3]',
      '  - link "3 comments" [e4] https://elsewhere.test/c',
      '  - iframe "Pay"',
      '    - button "Pay now" [e5]',
      '  - button "Expand" [collapsed] [disabled] [e6]',
    ])
    // The iframe's button is reached through its own session.
    expect(refs.get('e5')).toEqual({ session: 'S2', backendNodeId: 7 })
    expect(refs.get('[e2]')).toEqual({ session: '', backendNodeId: 16 })
  })

  it('says when an iframe has not loaded', () => {
    const lines = format(render({ session: '', nodes: tree(page) }, { refs: new Refs() }))
    expect(lines).toContain('  - iframe "Pay" (not loaded)')
  })

  it('gives an element the same ref in every snapshot, and new ones the next', () => {
    const refs = new Refs()
    render({ session: '', nodes: tree(page) }, { refs })
    const more = tree([...page, ['30', '10', 'button', 'Checkout', { focusable: true }, 30]])
    const lines = format(render({ session: '', nodes: more }, { refs }))
    expect(lines).toContain('  - checkbox "Gift wrap" [checked] [e3]')
    expect(lines).toContain('  - button "Checkout" [e6]')
    refs.clear()
    expect(refs.get('e3')).toBeUndefined()
  })

  it("forgets refs for elements gone from the last two reads, so a page that never navigates doesn't pile them up", () => {
    const refs = new Refs()
    const feed = (from: number) =>
      tree([
        ['1', undefined, 'RootWebArea', 'Feed', { url: 'https://feed.test/' }, 1],
        ...Array.from({ length: 50 }, (_, i): Spec => [`${from + i}`, '1', 'button', `Like ${from + i}`, { focusable: true }, from + i]),
      ])
    // A single-page app swaps its whole feed for new elements on every read.
    for (let read = 0; read < 40; read++) render({ session: '', nodes: feed(1000 + read * 50) }, { refs })
    expect(refs.size).toBeLessThanOrEqual(100)
    // The last read's refs still work, and the one before's.
    const last = format(render({ session: '', nodes: feed(1000 + 39 * 50) }, { refs }))
    const ref = last[0]!.match(/\[(e\d+)\]/)![1]!
    expect(refs.get(ref)).toEqual({ session: '', backendNodeId: 1000 + 39 * 50 })
    expect(refs.get('e1')).toBeUndefined()
    // Numbers are never given twice: an element back after being forgotten gets a new one.
    const again = format(render({ session: '', nodes: feed(1000) }, { refs }))
    expect(again[0]).not.toContain('[e1]')
  })

  it('cuts very long text', () => {
    const long = 'word '.repeat(200)
    const lines = render({ session: '', nodes: tree([['1', undefined, 'RootWebArea', ''], ['2', '1', 'StaticText', long]]) }, { refs: new Refs() })
    expect(lines[0]!.text.length).toBeLessThan(420)
    expect(lines[0]!.text).toMatch(/…"$/)
  })
})

describe('shortUrl', () => {
  it('shortens addresses on the same origin to their path', () => {
    expect(shortUrl('https://a.test/x?y=1#z', 'https://a.test/page')).toBe('/x?y=1#z')
    expect(shortUrl('https://b.test/x', 'https://a.test/page')).toBe('https://b.test/x')
    expect(shortUrl('not a url', 'https://a.test/')).toBe('not a url')
  })
})

describe('part of a page', () => {
  const frame = { session: 'S', nodes: tree(page) }

  it('reads one element and what is in it, and nothing when it is not on the page', () => {
    expect(format(render(frame, { refs: new Refs(), scope: { session: 'S', backendNodeId: 3 } }))).toEqual([
      '- navigation "Main"',
      '  - listitem: link "Home" [e1] /',
    ])
    expect(render(frame, { refs: new Refs(), scope: { session: 'S', backendNodeId: 999 } })).toEqual([])
    expect(render(frame, { refs: new Refs(), scope: { session: 'other', backendNodeId: 3 } })).toEqual([])
  })

  it('reads an element inside a frame of its own, by that frame\'s session', () => {
    const inner = { session: 'F', nodes: tree([['1', undefined, 'RootWebArea', 'Pay', {}, 1], ['2', '1', 'form', 'Card', {}, 2], ['3', '2', 'textbox', 'Number', { focusable: true }, 3]]) }
    const outer = { ...frame, children: new Map([[24, inner]]) }
    expect(format(render(outer, { refs: new Refs(), scope: { session: 'F', backendNodeId: 2 } }))).toEqual(['- form "Card"', '  - textbox "Number" [e1]'])
  })

  it("leaves out what's off screen with everything in it, and keeps what it can't place", () => {
    // The navigation and the coupon field are off screen; the rest has no box, so it stays.
    const off = new Set([3, 16])
    const lines = format(render(frame, { refs: new Refs(), inView: (session, id) => (session === 'S' && off.has(id) ? false : undefined) }))
    expect(lines.join('\n')).not.toContain('Home')
    expect(lines.join('\n')).not.toContain('Coupon')
    expect(lines).toContain('  - heading 1 "Your cart"')
    expect(lines).toContain('  - checkbox "Gift wrap" [checked] [e1]')
  })

  it("a partial read doesn't forget refs it didn't give out", () => {
    const refs = new Refs()
    render(frame, { refs })
    const home = refs.get('e1')
    // Two reads of only the main part: the navigation's link would be swept by two whole reads that missed it.
    render(frame, { refs, scope: { session: 'S', backendNodeId: 10 } })
    render(frame, { refs, scope: { session: 'S', backendNodeId: 10 } })
    expect(refs.get('e1')).toEqual(home)
  })

  it('keeps only what can be acted on, under its headings and landmarks', () => {
    const lines = render(frame, { refs: new Refs() })
    expect(format(interactive(lines))).toEqual([
      '- navigation "Main"',
      '  - listitem: link "Home" [e1] /',
      '- main',
      '  - heading 1 "Your cart"',
      '  - textbox "Coupon" = "SAVE10" [required] [e2]',
      '  - checkbox "Gift wrap" [checked] [e3]',
      '  - link "3 comments" [e4] https://elsewhere.test/c',
      '  - button "Expand" [collapsed] [disabled] [e5]',
    ])
    // A landmark with nothing to act on in it goes; a heading stays, as a signpost.
    expect(format(interactive([{ depth: 0, text: 'navigation "Empty"' }, { depth: 1, text: 'text "Hi"' }, { depth: 0, text: 'heading 2 "Alone"' }]))).toEqual(['- heading 2 "Alone"'])
  })
})

describe('AXCache: a kept tree with only what changed read again', () => {
  // A node named by its contents, as Chrome says so; and one named by a <label> (element 30).
  const byContents = (node: AXNode): AXNode => ({ ...node, name: { ...node.name, sources: [{ type: 'contents', value: node.name?.value }] } as AXNode['name'] })
  const byLabel = (node: AXNode, label: number): AXNode => ({ ...node, name: { ...node.name, sources: [{ type: 'relatedElement', value: node.name?.value, nativeSourceValue: { relatedNodes: [{ backendDOMNodeId: label }] } }] } as AXNode['name'] })
  const kept = () => {
    const nodes = tree([
      ['1', undefined, 'RootWebArea', 'Shop', {}, 1],
      ['2', '1', 'main', '', {}, 2],
      ['3', '2', 'link', 'Cart (1)', { focusable: true }, 3],
      ['4', '3', 'generic', '', {}, 4],
      ['5', '4', 'StaticText', 'Cart (1)', {}, 5],
      ['30', '2', 'LabelText', '', {}, 30],
      ['31', '30', 'StaticText', 'Email', {}, 31],
      ['32', '2', 'textbox', 'Email', { focusable: true }, 32],
      ['40', '2', 'list', '', {}, 40],
      ['41', '40', 'listitem', '', {}, 41],
      ['42', '41', 'StaticText', 'Socks', {}, 42],
    ])
    return new AXCache(nodes.map((n) => (n.nodeId === '3' ? byContents(n) : n.nodeId === '32' ? byLabel(n, 30) : n)))
  }

  it("reads again what's around a change that its name comes from: the link named by its text, the field its label names", () => {
    const cache = kept()
    expect(cache.plan({ deep: ['5'], shallow: [], own: [] })).toEqual({ deep: ['5'], shallow: [], own: ['3'] })
    expect(cache.plan({ deep: ['31'], shallow: [], own: [] })).toEqual({ deep: ['31'], shallow: [], own: ['32'] })
    // Inside a part read whole: not read again on its own.
    expect(cache.plan({ deep: ['3', '5'], shallow: ['4'], own: ['5'] })).toEqual({ deep: ['3'], shallow: [], own: [] })
  })

  it("finds an element's node in a tree just kept, before anything else has used it (it's indexed on first use)", () => {
    expect(kept().idOf(41)).toBe('41')
    expect(kept().idOf(999)).toBeUndefined()
  })

  it('reads the whole tree instead for the root, a node it never had, or most of the page', () => {
    const cache = kept()
    expect(cache.plan({ deep: ['1'], shallow: [], own: [] })).toBeUndefined()
    expect(cache.plan({ deep: [], shallow: ['99'], own: [] })).toBeUndefined()
    expect(cache.plan({ deep: ['2'], shallow: [], own: [] })).toBeUndefined()
    expect(cache.plan({ deep: [], shallow: ['1'], own: [] })).toEqual({ deep: [], shallow: ['1'], own: [] })
  })

  it('puts in what was read again, drops what no longer hangs from the root, and gives a moved node its new parent', () => {
    const cache = kept()
    const [list, item] = cache.list().filter((n) => n.nodeId === '40' || n.nodeId === '41')
    // The list lost Socks and got Hats; the link's text moved into the list.
    const fresh: AXNode[] = [
      { ...list!, childIds: ['43', '5'] },
      { nodeId: '43', parentId: '40', role: { value: 'listitem' }, childIds: ['44'], backendDOMNodeId: 43 },
      { nodeId: '44', parentId: '43', role: { value: 'StaticText' }, name: { value: 'Hats' }, childIds: [], backendDOMNodeId: 44 },
      { ...cache.node('4')!, childIds: [] },
    ]
    expect(item!.nodeId).toBe('41')
    expect(cache.apply(fresh)).toBe(true)
    expect(cache.node('41')).toBeUndefined()
    expect(cache.node('42')).toBeUndefined()
    expect(cache.node('5')!.parentId).toBe('40')
    expect(cache.idOf(44)).toBe('44')
    expect(format(render({ session: '', nodes: cache.list() }, { refs: new Refs() }))).toEqual([
      '- main',
      '  - link "Cart (1)" [e1]',
      '  - textbox "Email" [e2]',
      '  - listitem: text "Hats"',
      '  - text "Cart (1)"',
    ])
  })

  it("keeps only what reads need: the same page and the same plans, without Chrome's extras", () => {
    const full = (): AXNode[] => {
      const nodes = tree([
        ['1', undefined, 'RootWebArea', 'Shop', {}, 1],
        ['2', '1', 'main', '', {}, 2],
        ['3', '2', 'link', 'Cart (1)', { focusable: true }, 3],
        ['5', '3', 'StaticText', 'Cart (1)', {}, 5],
        ['30', '2', 'generic', '', {}, 30],
        ['31', '30', 'StaticText', 'Email', {}, 31],
        ['32', '2', 'textbox', 'Email', { focusable: true }, 32],
        ['33', '2', 'generic', '', {}, 33],
      ])
      return nodes.map((n) => {
        const extra = { chromeRole: { type: 'internalRole', value: 7 }, ...(n.nodeId === '33' && { ignored: true, ignoredReasons: [{ name: 'uninteresting', value: { type: 'boolean', value: true } }] }) }
        const sources =
          n.nodeId === '3'
            ? [{ type: 'attribute', attribute: 'aria-label', superseded: true, attributeValue: { relatedNodes: [{ backendDOMNodeId: 99 }] } }, { type: 'contents', value: { type: 'computedString', value: 'Cart (1)' } }, { type: 'attribute', attribute: 'title' }]
            : n.nodeId === '32'
              ? [{ type: 'relatedElement', attribute: 'aria-labelledby', attributeValue: { type: 'idrefList', value: 'e', relatedNodes: [{ idref: 'e', text: 'Email', backendDOMNodeId: 30 }] } }, { type: 'placeholder', attribute: 'placeholder' }]
              : undefined
        return { ...n, ...extra, ...(sources && { name: { ...n.name, sources } }) } as AXNode
      })
    }
    const cache = new AXCache(full())
    cache.lean()
    const plans = (c: AXCache) => [c.plan({ deep: ['5'], shallow: [], own: [] }), c.plan({ deep: ['31'], shallow: [], own: [] }), c.plan({ deep: [], shallow: [], own: ['30'] })]
    expect(plans(cache)).toEqual([{ deep: ['5'], shallow: [], own: ['3'] }, { deep: ['31'], shallow: [], own: ['32'] }, { deep: [], shallow: [], own: ['30', '32'] }])
    expect(format(render({ session: '', nodes: cache.list() }, { refs: new Refs() }))).toEqual(format(render({ session: '', nodes: full() }, { refs: new Refs() })))
    for (const node of cache.list()) expect(node).not.toHaveProperty('chromeRole', expect.anything())
    expect(cache.node('33')).toMatchObject({ ignored: true, ignoredReasons: undefined })
    expect((cache.node('3')!.name as { sources?: unknown }).sources).toEqual([{ type: 'contents', value: true }])
    expect((cache.node('32')!.name as { sources?: unknown }).sources).toEqual([{ nativeSourceValue: { relatedNodes: [{ backendDOMNodeId: 30 }] } }])
    // Nodes read again are kept as lean, and the same role is one object.
    expect(cache.apply([{ ...full()[2]!, name: { value: 'Cart (2)', sources: [{ type: 'contents', value: { value: 'Cart (2)' } }] } as AXNode['name'] }])).toBe(true)
    expect((cache.node('3')!.name as { sources?: unknown }).sources).toEqual([{ type: 'contents', value: true }])
    expect(cache.node('5')!.role).toBe(cache.node('31')!.role)
  })

  it("drops a text's text boxes from a kept tree, and a tree the Chrome extension trimmed reads and plans the same", () => {
    // The page above as Chrome gives it: its extras, the sources of each name, and a text box under each text.
    const full = (): AXNode[] => {
      const nodes = tree(page)
      const texts = nodes.filter((n) => n.role?.value === 'StaticText')
      const boxes = texts.map((t, i): AXNode => ({ nodeId: String(-1000 - i), parentId: t.nodeId, role: { type: 'internalRole', value: 'InlineTextBox' }, name: { value: t.name?.value }, properties: [], childIds: [] } as AXNode))
      return [
        ...nodes.map((n) => {
          const box = boxes.find((b) => b.parentId === n.nodeId)
          const sources =
            n.nodeId === '7'
              ? [{ type: 'relatedElement', attribute: 'aria-labelledby' }, { type: 'contents', value: { type: 'computedString', value: 'Home' } }, { type: 'attribute', attribute: 'title', superseded: true }]
              : n.nodeId === '16'
                ? [{ type: 'relatedElement', nativeSource: 'label', nativeSourceValue: { type: 'nodeList', relatedNodes: [{ text: 'Coupon', backendDOMNodeId: 14 }] } }]
                : []
          return {
            ...n,
            ignored: n.ignored ?? false,
            chromeRole: { type: 'internalRole', value: 7 },
            role: { type: 'role', ...n.role },
            name: { type: 'computedString', ...n.name, sources },
            properties: n.properties!.map((p) => ({ name: p.name, value: { type: 'booleanOrUndefined', ...p.value } })),
            ...(box && { childIds: [box.nodeId] }),
          } as AXNode
        }),
        ...boxes,
      ]
    }
    const text = (nodes: AXNode[]) => format(render({ session: '', nodes }, { refs: new Refs() }))
    const kept = new AXCache(full())
    kept.lean()
    expect(kept.list().filter((n) => n.role?.value === 'InlineTextBox')).toEqual([])
    expect(kept.node('8')!.childIds).toBeUndefined()
    expect(text(kept.list())).toEqual(text(full()))
    // Trimmed in the extension (agent.js trimTree): no text boxes, and none of Chrome's extras.
    const trimmed = trimTree({ nodes: full() }).nodes
    expect(trimmed).toHaveLength(full().length - 7)
    expect(JSON.stringify(trimmed)).not.toMatch(/chromeRole|InlineTextBox|superseded|computedString|"ignored":false/)
    expect(text(trimmed)).toEqual(text(full()))
    const cache = new AXCache(trimmed)
    const plans = (c: AXCache) => [c.plan({ deep: ['8'], shallow: [], own: [] }), c.plan({ deep: ['15'], shallow: [], own: [] }), c.plan({ deep: [], shallow: ['13'], own: [] })]
    expect(plans(cache)).toEqual(plans(new AXCache(full())))
    expect(plans(cache)[0]).toEqual({ deep: ['8'], shallow: [], own: ['7'] })
    expect(plans(cache)[1]).toEqual({ deep: ['15'], shallow: [], own: ['16'] })
  })

  it("won't put in a node that's still somewhere else, so the page is read whole", () => {
    const cache = kept()
    // The list says it has the link's text, but the link wasn't read again and still has it.
    expect(cache.apply([{ ...cache.node('40')!, childIds: ['41', '5'] }])).toBe(false)
  })
})
