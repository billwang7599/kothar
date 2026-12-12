// Fails when a test sleeps for a fixed time: `await new Promise((r) => setTimeout(r, 50))`, a `sleep(ms)` built the
// same way, or `setTimeout` from node:timers/promises. A fixed sleep is a guess about how fast the machine is, and
// most of our flaky tests came from guesses that were wrong on a busy machine. Instead:
// - wait for the thing itself: an awaited event, a "ready" line from a child process, `until()` from
//   `@kothar/core/test-wait` in the core and extensions, `vi.waitFor()` in the UI;
// - or own the clock: `vi.useFakeTimers()` and `vi.advanceTimersByTime()`.
// A tick (`setTimeout(r)` or `setTimeout(r, 0)`) is fine: it waits for queued work, not for the clock.
//
// When a test really needs the clock (a real child process's kill grace, a real timeout, "nothing happens for a
// while"), say why on that line or the line above, and the check lets it through:
//   // real-time: <why, in a few words>
//
// Sleeps written before this check are counted per file in GRANDFATHERED, so they can only go down. Removed one?
// Lower its number; at 0, drop the file.
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const DIRS = ['packages', 'extensions', 'scripts', 'bench']

// Mostly a `settle()` or `frames()` helper in a file, called many times: each call needs its own signal.
const GRANDFATHERED = {
  'extensions/bookmarks/index.test.ts': 1,
  'extensions/marketplace-off.test.ts': 1,
  'extensions/reconnect/index.test.ts': 1,
  'packages/core/src/community.test.ts': 1,
  'packages/core/src/file-opener.test.ts': 1,
  'packages/core/src/market-kinds.test.ts': 1,
  'packages/core/src/marketplace.test.ts': 1,
  'packages/core/src/terminal.test.ts': 1,
  'packages/ui/src/chat.test.tsx': 5,
  'packages/ui/src/composer-focus.test.tsx': 1,
  'packages/ui/src/engine-tools.test.tsx': 1,
  'packages/ui/src/extension-dock.test.tsx': 1,
  'packages/ui/src/extension-popups.test.tsx': 1,
  'packages/ui/src/fewer-tooltips.test.tsx': 1,
  'packages/ui/src/frame-links.test.tsx': 1,
  'packages/ui/src/inbox-popup.test.tsx': 1,
  'packages/ui/src/keyboard-chrome.test.tsx': 1,
  'packages/ui/src/menu.test.tsx': 1,
  'packages/ui/src/meter.test.tsx': 1,
  'packages/ui/src/model-search.test.tsx': 4,
  'packages/ui/src/narrow-sheets.test.tsx': 1,
  'packages/ui/src/p14d.test.tsx': 2,
  'packages/ui/src/page-style.test.tsx': 1,
  'packages/ui/src/panel-tabs.test.tsx': 1,
  'packages/ui/src/r13.test.tsx': 1,
  'packages/ui/src/settings-extension-tabs.test.tsx': 1,
  'packages/ui/src/settings-nav.test.tsx': 1,
  'packages/ui/src/settings-search.test.tsx': 1,
  'packages/ui/src/settings-words.test.tsx': 1,
  'packages/ui/src/settings/usage.test.tsx': 2,
  'packages/ui/src/setup-screen.test.tsx': 1,
  'packages/ui/src/shortcuts.test.tsx': 1,
  'packages/ui/src/sidebar-fold.test.tsx': 1,
  'packages/ui/src/sidebar-groups.test.tsx': 2,
  'packages/ui/src/sidebar-order.test.tsx': 2,
  'packages/ui/src/summary-model.test.tsx': 1,
  'packages/ui/src/tooltip-switch.test.tsx': 1,
  'packages/ui/src/transcript-keys.test.tsx': 1,
  'packages/ui/src/unread.test.tsx': 1,
  'packages/ui/src/usage-command.test.tsx': 1,
}

const OPT_OUT = /\/\/\s*real-time:\s*(\S+(?:\s+\S+){2,})/

const testFiles = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) return []
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return testFiles(path)
    return /\.test\.[cm]?[jt]sx?$/.test(entry.name) ? [relative(root, path)] : []
  })

/** The code with comments and plain strings blanked out (same length, same lines), so text inside a child process's
 * source or a comment can't match. Template strings stay: their `${…}` holds code. */
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g, (m) =>
    m.startsWith('/') || m.length < 2 ? m.replace(/[^\n]/g, ' ') : m[0] + ' '.repeat(m.length - 2) + m[0],
  )

// `new Promise((r) => setTimeout(r, N))`, with or without braces, and `setTimeout(() => r(), N)`.
const PROMISE_SLEEP =
  /new\s+Promise\s*(?:<[^>()]*>)?\(\s*(?:async\s*)?\(?\s*(\w+)[^)]*\)?\s*=>\s*\{?\s*(?:void\s+)?setTimeout\(\s*(?:\1|\(\)\s*=>\s*\{?\s*\1\([^)]*\)\s*\}?)\s*(?:,\s*([^)]*?))?\s*\)/g
const TIMERS_PROMISES = /from\s+['"](?:node:)?timers\/promises['"]|\bscheduler\.wait\(/g

const lineAt = (source, index) => source.slice(0, index).split('\n').length

function findingsIn(file) {
  const source = readFileSync(join(root, file), 'utf8')
  const code = codeOf(source)
  const lines = source.split('\n')
  const hits = []
  for (const m of code.matchAll(PROMISE_SLEEP)) {
    const delay = (m[2] ?? '').trim()
    if (delay === '' || delay === '0') continue
    hits.push({ line: lineAt(code, m.index), what: `sleeps ${/^\d+$/.test(delay) ? `${delay} ms` : `for ${delay}`}` })
  }
  // The module's name is a string, so this reads the source itself.
  for (const m of source.matchAll(TIMERS_PROMISES)) hits.push({ line: lineAt(source, m.index), what: 'uses timers/promises' })
  const optedOut = (line) => OPT_OUT.test(lines[line - 1] ?? '') || OPT_OUT.test(lines[line - 2] ?? '')
  return hits.filter((hit) => !optedOut(hit.line))
}

const files = DIRS.flatMap((dir) => testFiles(join(root, dir))).sort()
const counts = {}
const report = []
for (const file of files) {
  const hits = findingsIn(file)
  if (!hits.length) continue
  counts[file] = hits.length
  if (hits.length > (GRANDFATHERED[file] ?? 0)) report.push(...hits.map((hit) => `  ${file}:${hit.line} ${hit.what}`))
}

const problems = []
if (report.length) {
  problems.push(
    'Tests sleep for a fixed time. Wait for a real signal (an event, a "ready" line, until() from',
    '@kothar/core/test-wait, vi.waitFor()) or use fake timers. If the test truly needs the clock, add',
    '`// real-time: <why>` on that line or the line above.',
    ...report,
  )
}
const stale = Object.entries(GRANDFATHERED).filter(([file, n]) => (counts[file] ?? 0) < n)
if (stale.length) {
  problems.push(
    'Fewer grandfathered sleeps than counted. Lower these in GRANDFATHERED (scripts/check-test-waits.mjs):',
    ...stale.map(([file, n]) => `  ${file}: ${n} → ${counts[file] ?? 0}`),
  )
}
if (problems.length) {
  console.error(problems.join('\n'))
  process.exit(1)
}
const left = Object.values(GRANDFATHERED).reduce((a, b) => a + b, 0)
console.log(`No new fixed sleeps in ${files.length} test files${left ? ` (${left} older ones still to replace)` : ''}.`)
