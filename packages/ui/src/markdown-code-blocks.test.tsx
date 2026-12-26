// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { domAnimation, LazyMotion } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, expect, test, vi } from 'vitest'
import { highlights, loadColours } from './code-colours.ts'
import { FOLD_LINES, Markdown } from './markdown.tsx'
import { stubResizeObserver } from './test-layout.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

// Code blocks in replies: syntax highlighting for the languages coding agents write most (shell and diff above all),
// a quiet language label, and a fold for very long blocks.

const roots: (() => void)[] = []
afterEach(() => roots.splice(0).forEach((done) => done()))
function draw(text: string, draft = false) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const render = (next: string) =>
    act(() =>
      root.render(
        <LazyMotion features={domAnimation} strict>
          <Tooltip.Provider delayDuration={0}>
            <Markdown className="assistant" text={next} draft={draft} />
          </Tooltip.Provider>
        </LazyMotion>,
      ),
    )
  render(text)
  roots.push(() => {
    act(() => root.unmount())
    host.remove()
  })
  return { host, render }
}
const fence = (language: string, code: string) => `\`\`\`${language}\n${code}\n\`\`\``
const tokens = (host: Element, className: string) => [...host.querySelectorAll(`.${className}`)].map((t) => t.textContent)

test('shell, diff, Rust, C++, Java, SQL, TOML, Markdown and Swift blocks get syntax highlighting (S-B1)', async () => {
  await act(() => loadColours())
  const cases: [string, string, string, string][] = [
    ['sh', '# build it\nexport A="x"', 'tok-comment', '# build it'],
    ['bash', 'echo "hi"', 'tok-string', '"hi"'],
    ['zsh', 'if true; then echo; fi', 'tok-keyword', 'if'],
    ['console', '$ npm test # all', 'tok-comment', '# all'],
    ['diff', '@@ -1 +1 @@\n-old\n+new', 'tok-inserted', '+new'],
    ['rust', 'fn main() { let s = "x"; }', 'tok-keyword', 'fn'],
    ['cpp', 'int main() { return 0; }', 'tok-keyword', 'return'],
    ['c', '/* hi */ int x;', 'tok-comment', '/* hi */'],
    ['java', 'class A { int b = 1; }', 'tok-keyword', 'class'],
    ['sql', 'SELECT a FROM t;', 'tok-keyword', 'SELECT'],
    ['toml', '[a]\nb = "c"', 'tok-string', '"c"'],
    ['markdown', '# Title\n*em*', 'tok-heading', ' Title'],
    ['swift', 'let x: Int = 3', 'tok-keyword', 'let'],
  ]
  for (const [language, code, className, text] of cases) {
    const { host } = draw(fence(language, code))
    expect(highlights(language)).toBe(true)
    expect(tokens(host, className), language).toContain(text)
  }
  // Highlighting never changes the code itself.
  const { host } = draw(fence('diff', '@@ -1 +1 @@\n-old\n+new'))
  expect(host.querySelector('pre')!.textContent).toBe('@@ -1 +1 @@\n-old\n+new\n')
})

test('a code block in a language Kothar knows names it in a quiet label; an unknown or missing one has none (N-B2)', () => {
  const { host } = draw([fence('ts', 'const a = 1\nconst b = 2'), fence('brainfuck', '++\n--'), fence('', 'plain\ntext')].join('\n\n'))
  const labels = [...host.querySelectorAll('.code-block')].map((b) => b.querySelector('[data-code-label]')?.textContent ?? null)
  expect(labels).toEqual(['ts', null, null])
  // Its corner buttons sit in the label's line rather than over the code (a one-line block is a row of its own, below).
  const [ts, unknown] = [...host.querySelectorAll('.code-block')]
  expect(ts!.querySelector('button[aria-label="Copy code"]')!.className).toContain('top-2')
  expect(unknown!.querySelector('button[aria-label="Copy code"]')!.className).toContain('top-6')
})

test('a block past FOLD_LINES lines folds to them over Show all N lines, which opens and closes it (N-A3)', () => {
  const code = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join('\n')
  const { host } = draw([fence('ts', code(FOLD_LINES)), fence('ts', code(FOLD_LINES + 10))].join('\n\n'))
  const [short, long] = [...host.querySelectorAll<HTMLElement>('.code-block')]
  expect(short!.querySelector('.code-fold')).toBeNull()
  expect(short!.querySelector('pre')!.style.maxHeight).toBe('')
  const toggle = long!.querySelector<HTMLButtonElement>('.code-fold')!
  expect(toggle.textContent).toBe(`Show all ${FOLD_LINES + 10} lines`)
  expect(long!.hasAttribute('data-folded')).toBe(true)
  expect(long!.querySelector('pre')!.style.maxHeight).toBe(`calc(${FOLD_LINES}lh + 16px)`)
  // Every line is still there to copy, find and read aloud: only the height folds.
  expect(long!.querySelector('pre')!.textContent).toContain(`line ${FOLD_LINES + 10}`)
  act(() => toggle.click())
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
  expect(toggle.textContent).toBe('Show less')
  expect(long!.hasAttribute('data-folded')).toBe(false)
  // Open, its height is still a number of lines, so opening and closing are one smooth change.
  expect(long!.querySelector('pre')!.style.maxHeight).toBe(`calc(${FOLD_LINES + 10}lh + 40px)`)
  act(() => toggle.click())
  expect(long!.hasAttribute('data-folded')).toBe(true)
})

test('a block still streaming folds as it passes FOLD_LINES lines and keeps that height when the reply ends', () => {
  const lines = (n: number) => Array.from({ length: n }, (_, i) => `x${i}`).join('\n')
  const open = 'Here:\n\n```ts\n'
  const { host, render } = draw(`${open}${lines(FOLD_LINES)}`, true)
  expect(host.querySelector('.code-fold')).toBeNull()
  render(`${open}${lines(FOLD_LINES + 5)}`)
  expect(host.querySelector('.code-fold')!.textContent).toBe(`Show all ${FOLD_LINES + 5} lines`)
  const height = host.querySelector('pre')!.style.maxHeight
  render(`${open}${lines(FOLD_LINES + 5)}\n\`\`\`\n\nDone.`)
  expect(host.querySelector('pre')!.style.maxHeight).toBe(height)
})

test('a one-line block is one compact row, its language at the row’s end; a longer block keeps its label line', () => {
  const { host } = draw([fence('sh', 'npm run dev'), fence('ts', 'const a = 1\nconst b = 2'), fence('', 'plain')].join('\n\n'))
  const [one, two, plain] = [...host.querySelectorAll<HTMLElement>('.code-block')]
  expect(one!.hasAttribute('data-one-line')).toBe(true)
  expect(one!.querySelector('[data-code-label]')!.textContent).toBe('sh')
  // Its buttons are centred on the row, not in a label line above it.
  expect(one!.querySelector('button[aria-label="Copy code"]')!.className).toContain('top-3')
  expect(two!.hasAttribute('data-one-line')).toBe(false)
  expect(two!.querySelector('button[aria-label="Copy code"]')!.className).toContain('top-2')
  expect(plain!.hasAttribute('data-one-line')).toBe(true)
})

test('a one-line command too long for its row has no language over it, and scrolls clear of its buttons', async () => {
  const layout = stubResizeObserver()
  const wide = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.textContent!.length * 8
  })
  const room = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(400)
  const long = 'npx vitest run src/invoices/render-table.test.ts --coverage --reporter=verbose'
  const { host } = draw([fence('sh', 'npm test'), fence('sh', long)].join('\n\n'))
  await act(layout)
  const [short, cut] = [...host.querySelectorAll<HTMLElement>('.code-block')]
  expect(short!.querySelector('[data-code-label]')!.textContent).toBe('sh')
  expect(cut!.querySelector('[data-code-label]')).toBeNull()
  expect(cut!.querySelector('pre')!.textContent!.trim()).toBe(long)
  // Copy code and Wrap lines take the last 62 px.
  expect(parseInt(cut!.querySelector('pre')!.style.paddingInlineEnd)).toBeGreaterThanOrEqual(62)
  expect(cut!.querySelector('button[aria-label="Copy code"]')).not.toBeNull()
  wide.mockRestore()
  room.mockRestore()
  vi.unstubAllGlobals()
})

test('a code block streaming in takes its final shape once, with its language, and never changes it', () => {
  // Each character as it arrives: whenever the block shows, it has the label and the one-line or longer shape it
  // ends with. Before, it showed with no label while its language was half typed, and its closing ticks drew a line.
  for (const reply of ['Run it:\n\n```sh\nnpm run dev\n```\n\nDone.', 'Then:\n\n```ts\nconst a = 1\nconst b = 2\n```\n\nDone.']) {
    const { host: last } = draw(reply)
    const final = last.querySelector('.code-block')!
    const shape = (block: Element) => [block.querySelector('[data-code-label]')?.textContent, block.hasAttribute('data-one-line')]
    const { host, render } = draw('', true)
    for (let at = 1; at <= reply.length; at++) {
      render(reply.slice(0, at))
      const block = host.querySelector('.code-block')
      if (block) expect(shape(block), JSON.stringify(reply.slice(0, at))).toEqual(shape(final))
      const lines = block?.querySelector('pre')!.textContent!.replace(/\n$/, '').split('\n') ?? []
      expect(lines.some((line) => /^`+$/.test(line)), JSON.stringify(reply.slice(0, at))).toBe(false)
    }
  }
})
