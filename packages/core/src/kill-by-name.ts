// Stopping processes by name: `pkill node` or `killall Electron` from an agent matches far more than its own job, and
// once quit a user's Discord, Spotify, Raycast and Kothar's own window at a stroke. The core refuses these commands for
// every engine that asks before running one (permissions.ts), whatever the switches say, and every session's
// instructions say the same (PROCESS_RULES in instructions.ts), for engines that never ask.
//
// This runs on the core's main thread for every shell command an agent sends, so it must finish in time linear in the
// command's length whatever the command holds. It used to be three regular expressions whose loops could split one word
// in exponentially many ways (`p=dict(a=1,b=2,…)` in a heredoc froze the whole app for minutes). The matcher below
// accepts exactly what they accepted, but walks the command once, left to right, remembering every position it has
// already reached instead of retrying it. kill-by-name.test.ts checks it against the old expressions.

export const KILL_BY_NAME_RULE = 'Kothar core: no stopping processes by name'
export const KILL_BY_NAME_MESSAGE =
  "Kothar refuses pkill, killall and kill with pgrep or pidof: a name or pattern can match the user's own apps and " +
  'quit them. Stop only processes you started yourself, by the PID you noted when you started them (kill <pid>), or ' +
  "with stop_process for ones started through start_process. If you don't know the PID, leave the process running " +
  'and say so.'

const NAMES = /^(?:\S*\/)?(?:pkill|killall|pgrep|pidof|kill)$/

// What JavaScript's \s matches, by UTF-16 code unit.
const isSpace = (c: number) =>
  (c >= 9 && c <= 13) ||
  c === 32 ||
  c === 0xa0 ||
  c === 0x1680 ||
  (c >= 0x2000 && c <= 0x200a) ||
  c === 0x2028 ||
  c === 0x2029 ||
  c === 0x202f ||
  c === 0x205f ||
  c === 0x3000 ||
  c === 0xfeff
// \w, and the letters a shell name starts with.
const isWord = (c: number) => (c >= 48 && c <= 57) || isNameStart(c)
const isNameStart = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95

// Whether the text before a quote ends in a shell that runs it: `bash -c `, `sh -lc `, `eval `. The same as
// /(?:\b(?:ba|z|da|k|fi)?sh(?:\s+-\S+)*\s+-\w*c|\beval)\s*$/ on that text, but the text is fed to it piece by piece as
// it is written, each character read once, and what it learns about a finished word is kept: no quote makes it read
// the text again, however long it is.
const scriptChecker = () => {
  const SHELLS = ['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']
  type Word = { shell: boolean; option: boolean; script: boolean; evaluates: boolean }
  // Finished words in order, and by index whether that word, or the run of -options it ends, follows a shell's name.
  const words: Word[] = []
  const shellBefore: boolean[] = []
  // The word being written: its length (0 between words), first character, whether the rest is all \w, and its last
  // few characters.
  let length = 0
  let first = ''
  let restIsWord = true
  let last = ''
  const endsIn = (name: string) =>
    last.endsWith(name) &&
    (length === name.length || !isWord(last.charCodeAt(last.length - name.length - 1)))
  const current = (): Word => ({
    // Ends in sh, bash… with a word boundary before it.
    shell: SHELLS.some(endsIn),
    // -\S+
    option: first === '-' && length >= 2,
    // -\w*c
    script: first === '-' && length >= 2 && restIsWord && last.endsWith('c'),
    // \beval
    evaluates: endsIn('eval'),
  })
  return {
    write(text: string) {
      for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i)
        if (isSpace(c)) {
          if (length) words.push(current())
          length = 0
          continue
        }
        if (length === 0) {
          first = text[i]!
          restIsWord = true
          last = ''
        } else restIsWord &&= isWord(c)
        length++
        last = (last + text[i]).slice(-6)
      }
    },
    scriptNext(): boolean {
      const word = length ? current() : words.at(-1)
      if (!word) return false
      if (word.evaluates) return true
      if (!word.script) return false
      // Back over -options to a shell's name.
      const pending: number[] = []
      let found = false
      for (let at = length ? words.length - 1 : words.length - 2; at >= 0; at--) {
        const known = shellBefore[at]
        if (known !== undefined) {
          found = known
          break
        }
        pending.push(at)
        if (words[at]!.shell) {
          found = true
          break
        }
        if (!words[at]!.option) break
      }
      for (const at of pending) shellBefore[at] = found
      return found
    },
  }
}

// The command with quoted text hidden, so `grep 'a|pkill'` or `git commit -m "stop (pkill)"` hold no command. Kept:
// a quote a shell runs (`bash -c "pkill x"`), command substitutions in double quotes ("$(pkill x)"), and a quoted word
// that is itself one of these programs ("pkill" x), unquoted.
const unquoted = (command: string): string => {
  // Built as a list: reading back a string grown with += would copy it each time.
  const out: string[] = []
  const script = scriptChecker()
  const emit = (text: string) => {
    out.push(text)
    script.write(text)
  }
  let i = 0
  // Each open "$(" inside double quotes, by the depth of parentheses it opened at.
  const inner: number[] = []
  let depth = 0
  while (i < command.length) {
    const c = command[i]!
    if (c === '\\') {
      emit(command.slice(i, i + 2))
      i += 2
      continue
    }
    if (c === '(') depth++
    if (c === ')') {
      depth--
      if (inner.length && depth === inner.at(-1)) {
        inner.pop()
        emit(')')
        i++
        // Back inside the double quotes the substitution was in.
        const closed = quoted('"', i)
        emit(closed.text)
        i = closed.end
        continue
      }
    }
    if (c === "'" || c === '"') {
      if (script.scriptNext()) {
        // Its text is a script: open it as a command, and close the quote as a separator.
        const end = closingOf(c, i + 1)
        emit(` ; ${unquoted(command.slice(i + 1, end))} ; `)
        i = end + 1
        continue
      }
      const part = quoted(c, i + 1)
      emit(part.text)
      i = part.end
      continue
    }
    // Plain text up to the next character that needs a look, in one piece.
    let j = i + 1
    while (j < command.length && !SPECIAL.has(command[j]!)) j++
    emit(command.slice(i, j))
    i = j
  }
  return out.join('')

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
// What unquoted reads one by one; any other run of characters is copied whole.
const SPECIAL = new Set(['\\', '(', ')', "'", '"'])

// Where a command word can start: the start, or after one of these (`$(` ends in one).
const STARTS = new Set([';', '&', '|', '(', ')', '{', '}', '\n', '`'])
// What may follow a program's name.
const ENDS = new Set([';', '&', '|', '(', ')', '`'])
// Words that run the word after them as a command, and their options. A one-letter option in `takesValue` may take the
// next word as its value (`sudo -u root`); env also takes NAME=value words.
const OPTION_RUNNERS = [
  { name: 'sudo', takesValue: 'ugCDhpRrT', assignments: false },
  { name: 'doas', takesValue: 'u', assignments: false },
  { name: 'env', takesValue: 'u', assignments: true },
  { name: 'xargs', takesValue: 'IEeLlnPsd', assignments: false },
  { name: 'nice', takesValue: 'n', assignments: false },
]
const PLAIN_RUNNERS = [
  'nohup',
  'exec',
  'command',
  'builtin',
  'time',
  'caffeinate',
  'then',
  'do',
  'else',
  'if',
  'elif',
  'while',
  'until',
  '!',
]
const RUNNER_LETTERS = new Set(
  [...OPTION_RUNNERS.map(({ name }) => name), ...PLAIN_RUNNERS, 'timeout'].map((name) => name[0]!),
)

// Whether a shell command (quotes already hidden) runs pkill or killall, kill with $(pgrep …) or `pidof …`, or
// pgrep … | xargs kill as a command. A command word is found after a start, past any NAME=value words and runners
// (sudo, env, nohup…) with their options, then spaces, an optional backslash and an optional path ending in a slash.
// The same as these expressions, without their backtracking:
//   LEAD        (?:^|[;&|(){}\n`]|\$\()(?:\s*(?:NAME=\S*|RUNNER(?=\s)))*\s*\\?(?:\S*\/)?
//   END         (?=$|[\s;&|()`])
//   by name     LEAD(?:pkill|killall)END
//   found       LEADkillEND[^;&|\n]*(?:\$\(|`)\s*(?:\S*\/)?(?:pgrep|pidof)END
//   piped       LEAD(?:pgrep|pidof)END[^;&\n]*\|\s*xargs(?:\s+-\S+)*\s+(?:sudo\s+)?(?:\S*\/)?killEND
const runsKillByName = (s: string): boolean => {
  const n = s.length
  // Index n stands for the end: not a space, a word of its own length 0.
  const space = new Uint8Array(n + 1)
  for (let i = 0; i < n; i++) space[i] = isSpace(s.charCodeAt(i)) ? 1 : 0
  // The end of the run of non-spaces at i (i itself on a space); the first non-space from i; the end of the run of \w
  // from i.
  const wordEnd = new Int32Array(n + 1)
  const skip = new Int32Array(n + 1)
  const nameEnd = new Int32Array(n + 1)
  wordEnd[n] = skip[n] = nameEnd[n] = n
  for (let i = n - 1; i >= 0; i--) {
    wordEnd[i] = space[i] ? i : wordEnd[i + 1]!
    skip[i] = space[i] ? skip[i + 1]! : i
    nameEnd[i] = isWord(s.charCodeAt(i)) ? nameEnd[i + 1]! : i
  }
  const programAt = (names: readonly string[], i: number) =>
    names.some((name) => {
      if (!s.startsWith(name, i)) return false
      const after = i + name.length
      return after === n || space[after] === 1 || ENDS.has(s[after]!)
    })
  // For a test at a position: at each i, whether a slash at or after i in the same word is followed by a match, as
  // `(?:\S*\/)?` before the program's name allows.
  const afterSlash = (at: (i: number) => boolean) => {
    const found = new Uint8Array(n + 1)
    for (let i = n - 1; i >= 0; i--) {
      if (space[i]) continue
      found[i] = (s[i] === '/' && at(i + 1)) || found[i + 1] ? 1 : 0
    }
    return found
  }
  // The first i from each position where at(i) holds, or n.
  const nextWhere = (at: (i: number) => boolean) => {
    const next = new Int32Array(n + 1)
    next[n] = n
    for (let i = n - 1; i >= 0; i--) next[i] = at(i) ? i : next[i + 1]!
    return next
  }

  // kill … $(pgrep …): a substitution at y whose command is pgrep or pidof, reached before any of ; & | or a newline.
  const findsPgrep = (i: number) => programAt(['pgrep', 'pidof'], i)
  const pgrepAfterSlash = afterSlash(findsPgrep)
  const pgrepSubstitution = nextWhere((y) => {
    const z = s.startsWith('$(', y) ? y + 2 : s[y] === '`' ? y + 1 : -1
    if (z < 0) return false
    const word = skip[z]!
    return word < n && (findsPgrep(word) || pgrepAfterSlash[word] === 1)
  })
  const nextBreak = nextWhere((y) => s[y] === ';' || s[y] === '&' || s[y] === '|' || s[y] === '\n')
  const killFound = (i: number) => programAt(['kill'], i) && pgrepSubstitution[i + 4]! < nextBreak[i + 4]!

  // pgrep … | xargs [-options] [sudo] kill: from a word, whether it or a word after a run of -options is kill.
  const isKill = (i: number) => programAt(['kill'], i)
  const killAfterSlash = afterSlash(isKill)
  const killWord = (i: number) => i < n && (isKill(i) || killAfterSlash[i] === 1)
  const killInOptions = new Uint8Array(n + 1)
  for (let i = n - 1; i >= 0; i--) {
    if (space[i]) continue
    const end = wordEnd[i]!
    const sudoKill = s.startsWith('sudo', i) && space[i + 4] === 1 && killWord(skip[i + 4]!)
    const option = s[i] === '-' && end - i >= 2 && end < n && killInOptions[skip[end]!] === 1
    killInOptions[i] = killWord(i) || sudoKill || option ? 1 : 0
  }
  const xargsKill = nextWhere((y) => {
    if (s[y] !== '|') return false
    const word = skip[y + 1]!
    return s.startsWith('xargs', word) && space[word + 5] === 1 && killInOptions[skip[word + 5]!] === 1
  })
  const nextStop = nextWhere((y) => s[y] === ';' || s[y] === '&' || s[y] === '\n')
  const pgrepPiped = (i: number) => programAt(['pgrep', 'pidof'], i) && xargsKill[i + 5]! < nextStop[i + 5]!

  const byName = (i: number) => programAt(['pkill', 'killall'], i)
  const tests = [byName, killFound, pgrepPiped].map((at) => ({ at, afterSlash: afterSlash(at) }))
  // At a command word's first non-space: the program, after an optional backslash, or after a path.
  const programHere = (q: number) =>
    q < n &&
    tests.some(({ at, afterSlash }) => at(q) || (s[q] === '\\' && at(q + 1)) || afterSlash[q] === 1)

  // Every position a command word may start at, reached left to right; each is visited once.
  const reached = new Uint8Array(n + 1)
  reached[0] = 1
  for (let i = 0; i < n; i++) if (STARTS.has(s[i]!)) reached[i + 1] = 1
  // NAME=\S* ends anywhere in the rest of its word: from a start to an end, kept as the furthest end begun so far.
  const assignedTo = new Int32Array(n + 1).fill(-1)
  let assignedUntil = -1
  // Where each runner's options have already been walked from, so no run of options is walked twice.
  const optionsSeen = OPTION_RUNNERS.map(() => new Uint8Array(n + 1))
  const timeoutSeen = new Uint8Array(n + 1)

  for (let p = 0; p <= n; p++) {
    if (assignedTo[p]! > assignedUntil) assignedUntil = assignedTo[p]!
    if (!reached[p] && p > assignedUntil) continue
    const q = skip[p]!
    if (q === n) continue
    if (programHere(q)) return true
    // NAME=value
    if (isNameStart(s.charCodeAt(q)) && s[nameEnd[q]!] === '=') {
      const from = nameEnd[q]! + 1
      assignedTo[from] = Math.max(assignedTo[from]!, wordEnd[from]!)
    }
    // A runner followed by a space; the next command word may start after it or after any of its options.
    if (!RUNNER_LETTERS.has(s[q]!)) continue
    for (const runner of PLAIN_RUNNERS) {
      if (s.startsWith(runner, q) && space[q + runner.length]) reached[q + runner.length] = 1
    }
    OPTION_RUNNERS.forEach((runner, kind) => {
      const after = q + runner.name.length
      if (s.startsWith(runner.name, q) && space[after]) walkOptions(runner, optionsSeen[kind]!, after)
    })
    if (s.startsWith('timeout', q) && space[q + 7]) walkTimeout(q + 7)
  }
  return false

  // From the end of a runner or of one of its options (a space follows), on through its options.
  function walkOptions(runner: (typeof OPTION_RUNNERS)[number], seen: Uint8Array, from: number) {
    const todo = [from]
    for (let end = todo.pop(); end !== undefined; end = todo.pop()) {
      if (seen[end]) continue
      seen[end] = 1
      reached[end] = 1
      const word = skip[end]!
      if (word === n) continue
      const after = wordEnd[word]!
      // An option or NAME=value word is only of use with a space after it.
      if (after === n) continue
      const option = s[word] === '-' && after - word >= 2
      const assignment = runner.assignments && isNameStart(s.charCodeAt(word)) && s[nameEnd[word]!] === '='
      if (option || assignment) todo.push(after)
      if (after - word === 2 && s[word] === '-' && runner.takesValue.includes(s[word + 1]!)) {
        const value = skip[after]!
        if (value < n && wordEnd[value]! < n) todo.push(wordEnd[value]!)
      }
    }
  }
  // timeout [-options] DURATION: ends after any of its words up to the first that isn't an option.
  function walkTimeout(from: number) {
    for (let end = from; !timeoutSeen[end]; ) {
      timeoutSeen[end] = 1
      const word = skip[end]!
      if (word === n) return
      const after = wordEnd[word]!
      if (after === n) return
      reached[after] = 1
      if (s[word] !== '-' || after - word < 2) return
      end = after
    }
  }
}

// Whether a shell command stops processes by name or pattern. A heuristic: a wrapper it doesn't know (say
// `parallel pkill`) gets through, but a file, argument or quoted text named like one (`cat pkill-notes.md`,
// `grep pkill`, `grep -E '(pkill|x)'`) never trips it. Linear in the command's length.
export const killsByName = (command: string): boolean => runsKillByName(unquoted(command))
