// Stopping processes by name: `pkill node` or `killall Electron` from an agent matches far more than its own job, and
// once quit a user's Discord, Spotify, Raycast and Kothar's own window at a stroke. The core refuses these commands for
// every engine that asks before running one (permissions.ts), whatever the switches say, and every session's
// instructions say the same (PROCESS_RULES in instructions.ts), for engines that never ask.

export const KILL_BY_NAME_RULE = 'Kothar core: no stopping processes by name'
export const KILL_BY_NAME_MESSAGE =
  "Kothar refuses pkill, killall and kill with pgrep or pidof: a name or pattern can match the user's own apps and " +
  'quit them. Stop only processes you started yourself, by the PID you noted when you started them (kill <pid>), or ' +
  "with stop_process for ones started through start_process. If you don't know the PID, leave the process running " +
  'and say so.'

const NAMES = /^(?:\S*\/)?(?:pkill|killall|pgrep|pidof|kill)$/
// A quote whose text a shell runs as a command: `bash -c "…"`, `eval '…'`.
const SCRIPT_BEFORE = /(?:\b(?:ba|z|da|k|fi)?sh(?:\s+-\S+)*\s+-\w*c|\beval)\s*$/

// The command with quoted text hidden, so `grep 'a|pkill'` or `git commit -m "stop (pkill)"` hold no command. Kept:
// a quote a shell runs (`bash -c "pkill x"`), command substitutions in double quotes ("$(pkill x)"), and a quoted word
// that is itself one of these programs ("pkill" x), unquoted.
export const unquoted = (command: string): string => {
  let out = ''
  let i = 0
  // Each open "$(" inside double quotes, by the depth of parentheses it opened at.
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
        // Back inside the double quotes the substitution was in.
        const closed = quoted('"', i)
        out += closed.text
        i = closed.end
        continue
      }
    }
    if (c === "'" || c === '"') {
      if (SCRIPT_BEFORE.test(out)) {
        // Its text is a script: open it as a command, and close the quote as a separator.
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

  // Where the quote opened just before start closes (the end, unclosed).
  function closingOf(q: string, start: number) {
    let j = start
    while (j < command.length && command[j] !== q) j += q === '"' && command[j] === '\\' ? 2 : 1
    return Math.min(j, command.length)
  }
  // The quoted text from start, masked, up to its closing quote or a "$(" inside double quotes.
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

const mask = (text: string) => text.replace(/[^\s]/g, '_')

// Where a command word can start: the start, a separator, a group, or a substitution.
const START = String.raw`(?:^|[;&|(){}\n\`]|\$\()`
// Words that run the word after them as a command, with their options.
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
// kill with a substitution that finds processes by name: kill $(pgrep node), kill `pidof x`.
const KILL_FOUND = new RegExp(`${LEAD}kill${END}[^;&|\\n]*(?:\\$\\(|\`)\\s*(?:\\S*/)?(?:pgrep|pidof)${END}`)
// pgrep … | xargs kill.
const PIPED_KILL = new RegExp(`${LEAD}(?:pgrep|pidof)${END}[^;&\\n]*\\|\\s*xargs(?:\\s+-\\S+)*\\s+(?:sudo\\s+)?(?:\\S*/)?kill${END}`)

// Whether a shell command stops processes by name or pattern. A heuristic: a wrapper it doesn't know (say
// `parallel pkill`) gets through, but a file, argument or quoted text named like one (`cat pkill-notes.md`,
// `grep pkill`, `grep -E '(pkill|x)'`) never trips it.
export const killsByName = (command: string): boolean => {
  const plain = unquoted(command)
  return BY_NAME.test(plain) || KILL_FOUND.test(plain) || PIPED_KILL.test(plain)
}
