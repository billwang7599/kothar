// The apps a file link in a chat opens with. Code and text files open with the user's choice: the system's default
// app, an editor Kothar knows (opened at the line where it can be), a terminal at the file's folder, or a command of the
// user's own. Every other file (a PDF, a picture) opens with its row in Open files with (open-with.ts): the system's
// default app unless the user picked one. Only works out what to run and which files count as code or text;
// file-links.ts checks the path and runs it.
import { closeSync, existsSync, openSync, readSync } from 'node:fs'
import { basename, extname, join } from 'node:path'

// settings.json's editor, what code and text files open with: absent or 'system' for the system's default app,
// 'terminal' for the user's terminal at the file's folder, 'custom' for editorCommand, else an EDITORS id.
export const SYSTEM_EDITOR = 'system'
export const TERMINAL_EDITOR = 'terminal'
export const CUSTOM_EDITOR = 'custom'

// Files that open with the code-and-text choice, by extension (lowercase, with the dot). Anything else with an extension
// opens in the system's default app.
export const CODE_EXTENSIONS = new Set(
  [
    // Text, docs and data.
    'txt', 'text', 'md', 'markdown', 'mdx', 'rst', 'adoc', 'org', 'tex', 'log', 'csv', 'tsv',
    'json', 'jsonc', 'json5', 'jsonl', 'ndjson', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'config', 'properties',
    'env', 'xml', 'plist', 'graphql', 'gql', 'proto', 'sql', 'prisma', 'diff', 'patch', 'lock',
    // Web.
    'html', 'htm', 'css', 'scss', 'sass', 'less', 'js', 'mjs', 'cjs', 'jsx', 'ts', 'mts', 'cts', 'tsx', 'vue',
    'svelte', 'astro',
    // Languages.
    'py', 'pyi', 'rb', 'go', 'rs', 'java', 'kt', 'kts', 'scala', 'groovy', 'gradle', 'swift', 'm', 'mm', 'h', 'hh',
    'hpp', 'hxx', 'c', 'cc', 'cpp', 'cxx', 'cs', 'fs', 'fsx', 'vb', 'php', 'pl', 'pm', 'lua', 'r', 'jl', 'dart',
    'ex', 'exs', 'erl', 'hrl', 'hs', 'elm', 'clj', 'cljs', 'edn', 'lisp', 'el', 'scm', 'ml', 'mli', 'nim', 'zig', 'v',
    'sol', 'tf', 'tfvars', 'hcl', 'nix', 'cmake', 'mk', 'bzl', 'star',
    // Shells and scripts.
    'sh', 'bash', 'zsh', 'fish', 'ps1', 'bat', 'cmd', 'awk', 'sed',
  ].map((ext) => `.${ext}`),
)

// Files with no extension that are code or text by name, whatever they hold.
const CODE_NAMES = new Set(['makefile', 'dockerfile', 'containerfile', 'gemfile', 'rakefile', 'procfile', 'brewfile', 'justfile', 'vagrantfile', 'license', 'readme', 'changelog', 'codeowners'])

// How much of a file with no extension is read to tell text from binary.
const SNIFF_BYTES = 4096

// The first bytes of a file, or nothing when it can't be read.
const headOf = (file: string) => {
  let fd: number | undefined
  try {
    fd = openSync(file, 'r')
    const buffer = Buffer.alloc(SNIFF_BYTES)
    return buffer.subarray(0, readSync(fd, buffer, 0, SNIFF_BYTES, 0))
  } catch {
    return Buffer.alloc(0)
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

// Whether a file opens with the code-and-text choice: a known extension or name, an .env file (.env.local), or a file
// with no extension, dotfiles included (.gitignore, .zshrc, a script), whose start has no NUL byte.
export function isCodeFile(file: string, head: (file: string) => Uint8Array = headOf): boolean {
  const name = basename(file).toLowerCase()
  const ext = extname(name)
  if (CODE_EXTENSIONS.has(ext) || CODE_NAMES.has(name) || name.startsWith('.env')) return true
  if (ext) return false
  return !head(file).includes(0)
}

export type FileSpot = { file: string; line?: number; col?: number }
export type EditorLaunch = { command: string; args: string[] }

// A macOS editor: its app's name in /Applications (or ~/Applications), the command-line tool inside the app, and how
// that tool takes a file at a line. Running the tool inside the app works without it being on the PATH.
type Editor = { id: string; name: string; app: string; cli: string; args: (spot: FileSpot) => string[] }

// file:line:col, for the editors that read it that way.
const colonSpot = ({ file, line, col }: FileSpot) =>
  line === undefined ? file : col === undefined ? `${file}:${line}` : `${file}:${line}:${col}`
const goto = (spot: FileSpot) => (spot.line === undefined ? [spot.file] : ['-g', colonSpot(spot)])

export const EDITORS: Editor[] = [
  { id: 'vscode', name: 'Visual Studio Code', app: 'Visual Studio Code.app', cli: 'Contents/Resources/app/bin/code', args: goto },
  { id: 'cursor', name: 'Cursor', app: 'Cursor.app', cli: 'Contents/Resources/app/bin/cursor', args: goto },
  { id: 'windsurf', name: 'Windsurf', app: 'Windsurf.app', cli: 'Contents/Resources/app/bin/windsurf', args: goto },
  { id: 'zed', name: 'Zed', app: 'Zed.app', cli: 'Contents/MacOS/cli', args: (spot) => [colonSpot(spot)] },
  { id: 'sublime', name: 'Sublime Text', app: 'Sublime Text.app', cli: 'Contents/SharedSupport/bin/subl', args: (spot) => [colonSpot(spot)] },
]

const appFolders = (home: string) => ['/Applications', join(home, 'Applications')]

// Where an editor's command-line tool is, if its app is installed.
const editorCli = (editor: Editor, home: string, exists: (path: string) => boolean = existsSync) =>
  appFolders(home)
    .map((folder) => join(folder, editor.app, editor.cli))
    .find((cli) => exists(cli))

// The editors the user can pick: those installed, on macOS only.
export const installedEditors = (platform: NodeJS.Platform, home: string, exists: (path: string) => boolean = existsSync) =>
  platform === 'darwin'
    ? EDITORS.filter((editor) => editorCli(editor, home, exists)).map(({ id, name }) => ({ id, name }))
    : []

// A command line split into words the way a shell would for plain words and quotes, without running a shell: no
// variables, globs or pipes.
export function splitCommand(line: string): string[] {
  const words: string[] = []
  // undefined between words; '' for a word that's only quotes so far.
  let word: string | undefined
  let quote: '"' | "'" | undefined
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!
    if (quote) {
      if (c === quote) quote = undefined
      else if (c === '\\' && quote === '"' && i + 1 < line.length) word = (word ?? '') + line[++i]
      else word = (word ?? '') + c
    } else if (c === '"' || c === "'") {
      quote = c
      word ??= ''
    } else if (c === '\\' && i + 1 < line.length) word = (word ?? '') + line[++i]
    else if (/\s/.test(c)) {
      if (word !== undefined) words.push(word)
      word = undefined
    } else word = (word ?? '') + c
  }
  if (quote) throw new Error('The command has an unclosed quote')
  if (word !== undefined) words.push(word)
  return words
}

// The user's own command: {file}, {line} and {col} are filled in (line and col with 1 when unknown), and the file is
// added at the end if the command never says {file}.
export function customLaunch(command: string, { file, line, col }: FileSpot): EditorLaunch {
  const words = splitCommand(command)
  if (!words.length) throw new Error('Set a command for Code and text files in Settings → General')
  const fill = (word: string) =>
    word.replaceAll('{file}', file).replaceAll('{line}', String(line ?? 1)).replaceAll('{col}', String(col ?? 1))
  const args = words.slice(1).map(fill)
  return { command: fill(words[0]!), args: words.some((w) => w.includes('{file}')) ? args : [...args, file] }
}

// The system's default app for a file, which can't be told a line.
export function systemLaunch(file: string, platform: NodeJS.Platform): EditorLaunch {
  if (platform === 'darwin') return { command: 'open', args: [file] }
  if (platform === 'win32') return { command: 'cmd.exe', args: ['/c', 'start', '', file] }
  return { command: 'xdg-open', args: [file] }
}

// What to run to open spot in an app the user picked for its kind or type (open-with.ts): an editor Kothar knows, at
// its line through the tool inside that very app; any other app with open -a. Off macOS, the system's default app.
export function appLaunch(spot: FileSpot, app: string, { platform, exists = (path) => existsSync(path) }: { platform: NodeJS.Platform; exists?: (path: string) => boolean }): EditorLaunch {
  if (platform !== 'darwin') return systemLaunch(spot.file, platform)
  const editor = EDITORS.find((e) => basename(app).toLowerCase() === e.app.toLowerCase())
  const cli = editor && join(app, editor.cli)
  if (editor && cli && exists(cli)) return { command: cli, args: editor.args(spot) }
  if (!exists(app)) throw new Error(`Couldn't find ${basename(app).replace(/\.app$/i, '')}. Is it installed?`)
  return { command: 'open', args: ['-a', app, spot.file] }
}

// What to run to open spot with the user's choice ('terminal' is opened by file-links.ts, not run here).
export function editorLaunch(
  spot: FileSpot,
  { choice, command, platform, home, exists = (path) => existsSync(path) }: {
    choice?: string
    command?: string
    platform: NodeJS.Platform
    home: string
    exists?: (path: string) => boolean
  },
): EditorLaunch {
  if (choice === CUSTOM_EDITOR) return customLaunch(command ?? '', spot)
  const editor = EDITORS.find((e) => e.id === choice)
  if (!editor || platform !== 'darwin') return systemLaunch(spot.file, platform)
  const cli = editorCli(editor, home, exists)
  if (!cli) throw new Error(`Couldn't find ${editor.name}. Is it installed?`)
  return { command: cli, args: editor.args(spot) }
}
