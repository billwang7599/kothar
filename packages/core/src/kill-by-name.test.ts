import { describe, expect, it } from 'vitest'
import { killsByName } from './kill-by-name.ts'

const REFUSED = [
  'pkill node',
  'pkill -f "vite --port 4318"',
  'killall Electron',
  '/usr/bin/pkill -9 node',
  '\\pkill node',
  '"pkill" node',
  'sudo pkill node',
  'sudo -u root killall Finder',
  'cd /tmp && pkill -f server',
  'npm test; pkill node',
  'npm test || killall node',
  'true | xargs pkill',
  'echo node | xargs -n1 pkill',
  'echo $(pkill node)',
  'echo "done: $(pkill node)"',
  'echo `killall node`',
  '(pkill node)',
  '{ pkill node; }',
  'nohup pkill node',
  'env FOO=1 pkill node',
  'FOO=1 pkill node',
  'timeout 5 pkill node',
  'nice -n 10 pkill node',
  'if pkill node; then echo ok; fi',
  '! pkill node',
  'bash -c "pkill node"',
  "sh -lc 'npm stop; killall node'",
  "eval 'pkill node'",
  'npm run dev &\nsleep 2\npkill -f "npm run dev"',
]
const FOUND = [
  'kill $(pgrep node)',
  'kill -9 `pidof node`',
  'kill -TERM $(pgrep -f "vite")',
  'pgrep node | xargs kill',
  'pgrep -f vite | xargs -r kill -9',
  'pgrep -f vite | xargs sudo kill',
]
const ALLOWED = [
  'cat pkill-notes.md',
  'grep pkill src/',
  'grep -rn "pkill" .',
  "grep -E '(pkill|killall)' -r .",
  'rg "foo|pkill"',
  'git commit -m "Block pkill (and killall)"',
  'git commit -m "docs; pkill is refused"',
  'echo pkill',
  'man killall',
  'ls ./killall-test',
  'kill 12345',
  'kill -9 $PID',
  'kill $(cat server.pid)',
  'pgrep node',
  'pgrep -f vite | wc -l',
  'ps aux | grep node',
  'npm run skill',
  'vim mykillall.sh',
]

describe('killsByName', () => {
  it('finds pkill and killall wherever they run as a command', () => {
    for (const command of REFUSED) expect(killsByName(command), command).toBe(true)
  })

  it('finds kill with pgrep or pidof', () => {
    for (const command of FOUND) expect(killsByName(command), command).toBe(true)
  })

  it('leaves files, arguments, quoted text and kill by PID alone', () => {
    for (const command of ALLOWED) expect(killsByName(command), command).toBe(false)
  })

  it('finds a kill behind long runs of runners, options and NAME=value words', () => {
    for (const command of [
      `${'A=1 '.repeat(2000)}pkill node`,
      `${'A=1'.repeat(2000)} pkill node`,
      `sudo ${'-u root '.repeat(1000)}pkill node`,
      `env ${'-u X A=1 '.repeat(1000)}pkill node`,
      `echo x | xargs ${'-n1 -n 1 '.repeat(1000)}pkill`,
      `nice ${'-n 1 '.repeat(1000)}pkill node`,
      `timeout ${'-k '.repeat(1000)}5 pkill node`,
      `${' '.repeat(10_000)}pkill node`,
      `${'\n'.repeat(10_000)}pkill node`,
      `pgrep node | xargs ${'-r '.repeat(1000)}kill`,
      `kill ${'x '.repeat(5000)}$(pgrep node)`,
      `sh ${'-x '.repeat(1000)}-c 'pkill node'`,
      `${'a=a'.repeat(2000)}/pkill node`,
    ]) {
      expect(killsByName(command), command.slice(-60)).toBe(true)
    }
  })

  // Each of these made the old expressions backtrack exponentially (or close to it); the first froze Kothar's window for
  // minutes. A step count isn't available, so the bound is generous: the old code takes hours or longer on any of them,
  // the matcher a few milliseconds.
  it('answers hostile and long commands in linear time', () => {
    const heredoc =
      "cat > /tmp/run.py <<'EOF'\n" +
      'import koi\n' +
      'p=dict(koi=3,seed=42,length=20,loop=True,width=3840,height=2160,fps=30,brightness=1,koi_size=1,speed=1,' +
      'ripples=True,kaomoji=True)\n' +
      'koi.render(**p)\n' +
      'EOF\npython3 /tmp/run.py'
    const hostile: [string, boolean][] = [
      [heredoc, false],
      [`p=${'a=1,'.repeat(2500)}`, false],
      [`${'a='.repeat(5000)}`, false],
      [`${'a=b'.repeat(3400)};pkill node`, true],
      [`sudo ${'-u '.repeat(3400)}`, false],
      [`sudo ${'-u'.repeat(5000)}`, false],
      [`doas ${'-u '.repeat(3400)}`, false],
      [`env ${'A=1 '.repeat(2500)}`, false],
      [`env ${'A=A='.repeat(2500)}`, false],
      [`env ${'-u A=1 '.repeat(1500)}x`, false],
      [`xargs ${'-n1 '.repeat(2500)}`, false],
      [`xargs ${'-n '.repeat(3400)}`, false],
      [`nice ${'-n '.repeat(3400)}`, false],
      [`timeout ${'-k '.repeat(3400)}`, false],
      [`x${' '.repeat(10_000)}x`, false],
      [`x${'\n '.repeat(5000)}x`, false],
      [`${' sudo'.repeat(2000)}`, false],
      [`${'sudo -u '.repeat(1250)}`, false],
      [`${'kill '.repeat(2000)}${'$('.repeat(2000)}`, false],
      [`${'kill $(/'.repeat(1250)}`, false],
      [`${'pgrep | xargs -|xargs '.repeat(500)}`, false],
      [`pgrep ${'| xargs -'.repeat(1250)}`, false],
      [`${'/'.repeat(10_000)}`, false],
      [`${'a/'.repeat(5000)}`, false],
      [`sh ${'-x '.repeat(1000)}${"-c ''-c ".repeat(1000)}`, false],
      [`${"'' ".repeat(3400)}`, false],
      [`${'"$(x) '.repeat(2000)}`, false],
      [`${"a''".repeat(3400)}`, false],
      [`-${"ac''".repeat(2500)}`, false],
      [`sh -c ${"-ac''".repeat(2000)}`, false],
    ]
    for (const [command, refused] of hostile) {
      const started = performance.now()
      expect(killsByName(command), command.slice(0, 60)).toBe(refused)
      expect(performance.now() - started, command.slice(0, 60)).toBeLessThan(2000)
    }
  })

  it('answers a command of a megabyte without letting a kill through', () => {
    const big = `${'p=dict(a=1,b=2,c=3) '.repeat(50_000)}`
    expect(killsByName(big)).toBe(false)
    expect(killsByName(`${big}\npkill node`)).toBe(true)
    const quotes = "'' ".repeat(330_000)
    expect(killsByName(quotes)).toBe(false)
    expect(killsByName(`${quotes}bash -c 'pkill node'`)).toBe(true)
  })

  it('answers exactly as the old expressions did', () => {
    for (const command of [...REFUSED, ...FOUND, ...ALLOWED]) expect(killsByName(command), command).toBe(old(command))
    // Random short commands built from the words and characters the matcher cares about. Short enough that the old
    // expressions answer them quickly.
    const parts = [
      'pkill', 'killall', 'kill', 'pgrep', 'pidof', 'xargs', 'sudo', 'doas', 'env', 'nice', 'timeout', 'nohup', 'if',
      'do', 'done', '!', 'sh', 'bash', '/bin/sh', 'eval', 'ssh', '-c', '-lc', '-u', '-n', '-n1', '-r', '-x', '-', 'A=',
      'A=1', 'B_2=x', '=', '/', '\\', ' ', ' ', ' ', '  ', '\n', '\t', ';', '&', '|', '(', ')', '{', '}', '`', '$(',
      '"', "'", 'x', 'node', '5', 'root',
    ]
    let seed = 1234567
    const random = (below: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return seed % below
    }
    let refused = 0
    for (let run = 0; run < 30_000; run++) {
      let command = ''
      const length = 1 + random(12)
      for (let i = 0; i < length; i++) command += parts[random(parts.length)]
      const expected = old(command)
      if (expected) refused++
      expect(killsByName(command), JSON.stringify(command)).toBe(expected)
    }
    // The random commands cover both answers.
    expect(refused).toBeGreaterThan(1000)
    expect(refused).toBeLessThan(29_000)
  })
})

// The expressions killsByName used before it became a linear matcher, kept to check that it answers the same.
const old = (command: string): boolean => {
  const NAMES = /^(?:\S*\/)?(?:pkill|killall|pgrep|pidof|kill)$/
  const SCRIPT_BEFORE = /(?:\b(?:ba|z|da|k|fi)?sh(?:\s+-\S+)*\s+-\w*c|\beval)\s*$/
  const mask = (text: string) => text.replace(/[^\s]/g, '_')
  const unquoted = (command: string): string => {
    let out = ''
    let i = 0
    const inner: number[] = []
    let depth = 0
    while (i < command.length) {
      const c = command[i]!
      if (c === '\\') {
        out += command.slice(i, i + 2)
        i += 2
        continue
      }
      if (c === '(') depth++
      if (c === ')') {
        depth--
        if (inner.length && depth === inner.at(-1)) {
          inner.pop()
          out += ')'
          i++
          const closed = quoted('"', i)
          out += closed.text
          i = closed.end
          continue
        }
      }
      if (c === "'" || c === '"') {
        if (SCRIPT_BEFORE.test(out)) {
          const end = closingOf(c, i + 1)
          out += ` ; ${unquoted(command.slice(i + 1, end))} ; `
          i = end + 1
          continue
        }
        const part = quoted(c, i + 1)
        out += part.text
        i = part.end
        continue
      }
      out += c
      i++
    }
    return out
    function closingOf(q: string, start: number) {
      let j = start
      while (j < command.length && command[j] !== q) j += q === '"' && command[j] === '\\' ? 2 : 1
      return Math.min(j, command.length)
    }
    function quoted(q: string, start: number): { text: string; end: number } {
      let j = start
      let text = ''
      while (j < command.length && command[j] !== q) {
        if (q === '"' && command[j] === '\\') {
          text += '__'
          j += 2
          continue
        }
        if (q === '"' && command.startsWith('$(', j)) {
          inner.push(depth)
          depth++
          return { text: `${mask(text)}$(`, end: j + 2 }
        }
        text += command[j]
        j++
      }
      return { text: NAMES.test(text) ? text : mask(text), end: j + 1 }
    }
  }
  const START = String.raw`(?:^|[;&|(){}\n\`]|\$\()`
  const RUNNERS = [
    String.raw`sudo(?:\s+(?:-[ugCDhpRrT]\s+\S+|-\S+))*`,
    String.raw`doas(?:\s+(?:-u\s+\S+|-\S+))*`,
    String.raw`env(?:\s+(?:-u\s+\S+|-\S+|[A-Za-z_][A-Za-z0-9_]*=\S*))*`,
    String.raw`xargs(?:\s+(?:-[IEeLlnPsd]\s*\S+|-\S+))*`,
    String.raw`timeout(?:\s+-\S+)*\s+\S+`,
    String.raw`nice(?:\s+(?:-n\s+\S+|-\S+))*`,
    String.raw`(?:nohup|exec|command|builtin|time|caffeinate|then|do|else|if|elif|while|until|!)`,
  ]
  const ASSIGNMENT = String.raw`[A-Za-z_][A-Za-z0-9_]*=\S*`
  const LEAD = String.raw`${START}(?:\s*(?:${ASSIGNMENT}|(?:${RUNNERS.join('|')})(?=\s)))*\s*\\?(?:\S*/)?`
  const END = String.raw`(?=$|[\s;&|()\`])`
  const BY_NAME = new RegExp(`${LEAD}(?:pkill|killall)${END}`)
  const KILL_FOUND = new RegExp(`${LEAD}kill${END}[^;&|\\n]*(?:\\$\\(|\`)\\s*(?:\\S*/)?(?:pgrep|pidof)${END}`)
  const PIPED_KILL = new RegExp(
    `${LEAD}(?:pgrep|pidof)${END}[^;&\\n]*\\|\\s*xargs(?:\\s+-\\S+)*\\s+(?:sudo\\s+)?(?:\\S*/)?kill${END}`,
  )
  const plain = unquoted(command)
  return BY_NAME.test(plain) || KILL_FOUND.test(plain) || PIPED_KILL.test(plain)
}
