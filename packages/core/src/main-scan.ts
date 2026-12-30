// Reads a community extension's main.mjs as text, before any of it runs, for what it would do that needs listing.
import type { ExtensionHost, ExtensionUse } from '@kothar/extension-api'
import { HOST_USES } from './extension-uses.ts'
import { sortUses } from './shared.ts'

// What Node's own APIs in a community extension's main.mjs need listed, read from its text before it's imported. This
// catches an honest author who forgot to list a use; it isn't a sandbox (code can reach Node in ways no text check
// sees). Module names count only where they're loaded (import, from, require), and calls only outside strings and
// comments, so a method named fetch, a comment or a plain list of names isn't a use. The escape hatches that load Node
// modules by name need all three.
const MODULE = (names: string) => new RegExp(`(?:\\bimport\\s*\\(?|\\bfrom|\\brequire\\s*\\()\\s*['"\`](?:node:)?(?:${names})['"\`]`)
const NODE_MODULES: [RegExp, ExtensionUse[]][] = [
  [MODULE('child_process|worker_threads|cluster'), ['run']],
  [MODULE('https?|http2|net|tls|dgram|dns(?:/promises)?|undici'), ['network']],
  [MODULE('fs(?:/promises)?'), ['files']],
]
const NODE_CALLS: [RegExp, ExtensionUse[]][] = [
  [
    // Not a method of that name being defined (a parser's fetch() { … }, as KaTeX and Mermaid bundle).
    /(?:(?<![\w$.])|\b(?:globalThis|global|self|window)\s*\.\s*)(?:fetch|WebSocket|EventSource|XMLHttpRequest)\s*\((?![^()]*\)\s*\{)|\bnew\s+(?:WebSocket|EventSource|XMLHttpRequest)\b/,
    ['network'],
  ],
  [/\b(?:getBuiltinModule|createRequire)\s*\(|\bprocess\s*\.\s*(?:binding|_linkedBinding|dlopen)\b/, ['run', 'network', 'files']],
]

// The source without its comments (code), and without the text inside its strings and regex literals too (bare).
// Escapes are skipped, a / starts a regex where an expression can start (after an operator, an opening bracket or a
// keyword such as return; not after a name, number or closing parenthesis, where it divides), and a template's ${…}
// is read as code. A bundled library's regex holding a quote, such as /["&'<>]/, would otherwise open a string that
// hides the code after it.
// When the reading goes wrong, it errs toward flagging: a quoted string can't cross a line, so one that does (or text
// left open at the end) means a misread, and bare keeps the strings' text then, so no call can hide in them.
const REGEX_AFTER = new Set('(,=:[!&|?{};+-*%<>~^')
const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await'])
const regexCanStart = (code: string) => {
  let end = code.length
  while (end > 0 && /\s/.test(code[end - 1]!)) end--
  if (end === 0) return true
  const last = code[end - 1]!
  if (REGEX_AFTER.has(last)) return true
  if (!/[\w$]/.test(last)) return false
  let start = end
  while (start > 0 && /[\w$]/.test(code[start - 1]!)) start--
  return REGEX_AFTER_WORD.has(code.slice(start, end)) && code[start - 1] !== '.'
}
// Where the regex literal starting at i ends (just past its flags), or undefined if it isn't one: it runs to the first
// unescaped / outside a [class], on the same line.
const regexEnd = (source: string, i: number) => {
  let inClass = false
  for (let j = i + 1; j < source.length; j++) {
    const char = source[j]!
    if (char === '\n' || char === '\r') return undefined
    if (char === '\\') j++
    else if (char === '[') inClass = true
    else if (char === ']') inClass = false
    else if (char === '/' && !inClass) {
      let end = j + 1
      while (end < source.length && /[a-z]/i.test(source[end]!)) end++
      return end
    }
  }
  return undefined
}
function codeOf(source: string): { code: string; bare: string } {
  let code = ''
  let bare = ''
  let unblanked = ''
  let quote = ''
  let misread = false
  // The brace depth at each open template ${, so its closing } goes back into the template's text.
  const templates: number[] = []
  let depth = 0
  const keep = (text: string, blank = text) => {
    code += text
    bare += blank
    unblanked += text
  }
  for (let i = 0; i < source.length; i++) {
    const char = source[i]!
    const next = source[i + 1]
    if (quote) {
      if (char === '\\') {
        keep(source.slice(i, i + 2), '  ')
        i++
      } else if (char === quote) {
        quote = ''
        keep(char)
      } else if (quote === '`' && char === '$' && next === '{') {
        templates.push(depth++)
        quote = ''
        keep('${')
        i++
      } else if ((char === '\n' || char === '\r') && quote !== '`') {
        misread = true
        quote = ''
        keep(char)
      } else {
        keep(char, char === '\n' ? char : ' ')
      }
      continue
    }
    if (char === '/' && next === '/') {
      const end = source.indexOf('\n', i)
      i = (end < 0 ? source.length : end) - 1
      continue
    }
    if (char === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2)
      i = (end < 0 ? source.length : end + 2) - 1
      keep(' ')
      continue
    }
    if (char === '/' && regexCanStart(code)) {
      const end = regexEnd(source, i)
      if (end !== undefined) {
        const text = source.slice(i, end)
        keep(text, `/${' '.repeat(Math.max(0, text.lastIndexOf('/') - 1))}${text.slice(text.lastIndexOf('/'))}`)
        i = end - 1
        continue
      }
    }
    if (char === "'" || char === '"' || char === '`') quote = char
    else if (char === '{') depth++
    else if (char === '}') {
      depth--
      if (templates.length && depth === templates[templates.length - 1]) {
        templates.pop()
        quote = '`'
      }
    }
    const kept = char === '\\' ? source.slice(i, i + 2) : char
    if (char === '\\') i++
    keep(kept)
  }
  if (quote || templates.length) misread = true
  return { code, bare: misread ? unblanked : bare }
}

export const nodeUsesOf = (source: string): ExtensionUse[] => nodeUsesIn(codeOf(source))

function nodeUsesIn({ code, bare }: ReturnType<typeof codeOf>): ExtensionUse[] {
  return sortUses([
    ...NODE_MODULES.flatMap(([pattern, uses]) => (pattern.test(code) ? uses : [])),
    ...NODE_CALLS.flatMap(([pattern, uses]) => (pattern.test(bare) ? uses : [])),
  ])
}

// The host calls a community extension's main.mjs makes, read from its text before it's imported, like nodeUsesOf. A
// bundle rarely calls the host by that name alone: it keeps it as const h = context.host, passes it on as { host: h }
// or as an argument (spaceOf(context.host, id)), so those names count too, followed through function parameters until
// nothing new turns up. Only calls Kothar gives a use count. Like nodeUsesOf it's a check for an honest author who
// forgot a use, not a sandbox; guardHost still refuses whatever it misses.
const NAME = String.raw`[A-Za-z_$][\w$]*`
const escape = (name: string) => name.replace(/\$/g, '\\$')
const paramsOf = (list: string) => list.split(',').map((param) => param.trim().replace(/^\.\.\./, '').split(/[\s=:]/)[0]!)

export const hostCallsOf = (source: string): (keyof ExtensionHost)[] => hostCallsIn(codeOf(source).bare)

function hostCallsIn(bare: string): (keyof ExtensionHost)[] {
  const hosts = new Set(['host'])
  // The parameters of every function or method defined under a name. Kept, as finding them reads all of the source, and
  // a bundle passes its host to the same few functions many times over.
  const definitionsOf = remembered((fn) => {
    const f = escape(fn)
    const definitions = new RegExp(
      String.raw`(?:\b(?:const|let|var)\s+${f}\s*=\s*(?:async\s*)?(?:function\s*)?|\bfunction\s*\*?\s*${f}\s*|(?<![\w$.])${f}\s*:\s*(?:async\s*)?(?:function\s*)?|(?<![\w$.])${f}\s*(?=\([^()]*\)\s*\{))\(([^()]*)\)`,
      'g',
    )
    return [...bare.matchAll(definitions)].map((definition) => paramsOf(definition[1]!))
  })
  for (let grown = true; grown; ) {
    const size = hosts.size
    const names = [...hosts].map(escape).join('|')
    // An expression that is a host: a known name, or anything's .host, with nothing after it.
    const isHost = String.raw`(?:(?<![\w$.])(?:${names})|[\w$.?]*\.host)(?![\w$])(?!\s*(?:\??\.|\(|\[))`
    for (const m of bare.matchAll(new RegExp(String.raw`\b(?:const|let|var)\s+(${NAME})\s*=\s*${isHost}`, 'g'))) hosts.add(m[1]!)
    for (const m of bare.matchAll(new RegExp(String.raw`\bhost\s*:\s*(${NAME})(?![\w$])(?!\s*(?:\??\.|\(|\[))`, 'g'))) hosts.add(m[1]!)
    // Passed as an argument (to a function or a method): the parameter it lands in, wherever a function or method of that
    // name is defined. The arguments before it must be plain (no brackets), so the comma count is its place.
    for (const m of bare.matchAll(new RegExp(String.raw`(?<![\w$])(${NAME})\(((?:[^(){}\[\],]*,)*)\s*${isHost}\s*[,)]`, 'g'))) {
      const [, fn, before = ''] = m
      const at = before.split(',').length - 1
      for (const params of definitionsOf(fn!)) {
        const param = params[at]
        if (param && new RegExp(`^${NAME}$`).test(param)) hosts.add(param)
      }
    }
    grown = hosts.size > size
  }
  const names = [...hosts].map(escape).join('|')
  const calls = new Set<keyof ExtensionHost>()
  for (const m of bare.matchAll(new RegExp(String.raw`(?:(?<![\w$.])(?:${names})|\.host)\s*\??\.\s*(${NAME})`, 'g'))) {
    if (Object.hasOwn(HOST_USES, m[1]!)) calls.add(m[1] as keyof ExtensionHost)
  }
  return [...calls].sort()
}

const remembered = <T>(find: (key: string) => T) => {
  const found = new Map<string, T>()
  return (key: string): T => {
    if (!found.has(key)) found.set(key, find(key))
    return found.get(key)!
  }
}

/** The uses the host calls in an extension's main.mjs need. */
export const hostUsesOf = (source: string): ExtensionUse[] => usesOfCalls(hostCallsOf(source))
const usesOfCalls = (calls: (keyof ExtensionHost)[]) => sortUses(calls.map((call) => HOST_USES[call]!))

/** nodeUsesOf and hostUsesOf in one, reading the source once. */
export function mainUsesOf(source: string): { node: ExtensionUse[]; host: ExtensionUse[] } {
  const read = codeOf(source)
  return { node: nodeUsesIn(read), host: usesOfCalls(hostCallsIn(read.bare)) }
}
