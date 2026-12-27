// Settings → Tools and context → In every message: what a space's every message starts with, in a few plain lines,
// from the core's count (ToolCost). Kothar's rules, the tools (an MCP server over HEAVY_TOOLS on its own line, in
// amber), About you, instruction files linked from other apps, the instruction files read from each of the space's
// folders (named, as agents read them silently), its attached files, and blocks an extension counts in its own panel
// (Learned). It took over from the Context tab's Also in every message.
import type { ReactNode } from 'react'
import type { ToolCost, ToolCostItem } from '@kothar/core/shared'
import { Hint } from '../controls.tsx'
import { folderName } from '../state.ts'
import { useTokenCountsShown } from '../token-counts.ts'
import { PathText, Text, TextRow } from '../text-row.tsx'
import { filePart, Tokens } from './tool-cost.tsx'

/** An MCP server whose tools add this much to every message gets a line of its own, in amber. */
export const HEAVY_TOOLS = 5000
export const TOOLS_HINT =
  'The descriptions of the tools agents can call: Kothar’s own, its extensions’ and MCP servers’. Not counted: the ' +
  'engine’s own built-in tools, whose text Kothar never sees.'
export const RULES_HINT = 'Kothar’s own instructions and its extensions’, sent with every message. Read-only.'
const HEAVY_HINT = 'An MCP server whose tools add a lot to every message. Turn it off in the space’s MCP tab if it doesn’t need it.'
export const ABOUT_YOU_LINE = 'About you'

// A user item's path, from its instruction part's name.
const pathOf = (item: ToolCostItem) => filePart(item.name)?.path
const sum = (list: { tokens?: number }[]) => list.reduce((total, item) => total + (item.tokens ?? 0), 0)

/**
 * The lines, each summed directly from the count, so they add up to its total. folders: the space's folders, to tell
 * their instruction files from your own. aboutYou: the global AGENTS.md's path, when known.
 */
export function messageParts(cost: ToolCost, folders: readonly string[], aboutYou?: string) {
  const context = cost.sections.find((s) => s.source === 'context')
  const items = context?.items ?? []
  // The blank lines joining the parts are Kothar's.
  const joins = Math.max(0, (context?.tokens ?? 0) - sum(items))
  const rules = sum(items.filter((item) => item.source === 'core' || (item.source === 'extension' && !item.block))) + joins
  const yours = items.filter((item) => item.source === 'context')
  // A folder's own instruction files (AGENTS.md, CLAUDE.md, .cursorrules…), read silently; a file attached from inside a
  // folder is an attached file, not one of these.
  const instructionFile = (item: ToolCostItem) => item.name.startsWith('Instructions file: ')
  const folderOf = (item: ToolCostItem) => {
    const path = pathOf(item)
    return path && instructionFile(item) ? folders.find((folder) => path.startsWith(`${folder}/`)) : undefined
  }
  const read = folders
    .map((folder) => {
      const files = yours.filter((item) => folderOf(item) === folder)
      return { folder, files: files.map((item) => folderName(pathOf(item)!)), tokens: sum(files) }
    })
    .filter((entry) => entry.files.length)
  const rest = yours.filter((item) => !folderOf(item))
  const attached = rest.filter((item) => item.name.startsWith('File: '))
  const own = rest.filter((item) => !item.name.startsWith('File: '))
  const about = own.find((item) => aboutYou !== undefined && pathOf(item) === aboutYou)
  const others = own.filter((item) => item !== about).map((item) => {
    const path = pathOf(item)
    return { name: path ?? item.name, ...(path && { path }), tokens: item.tokens ?? 0 }
  })
  const blocks = [...new Set(items.filter((i) => i.block).map((i) => i.block!.title))].map((title) => {
    const parts = items.filter((item) => item.block?.title === title)
    return { title, from: parts[0]!.block!.from, tokens: sum(parts) }
  })
  // Tools by server: an extension's tools under their group (an MCP server's name), else under the extension's name.
  const servers = new Map<string, number>()
  for (const section of cost.sections) {
    if (section.source !== 'extension') continue
    for (const item of section.items) servers.set(item.group ?? section.label, (servers.get(item.group ?? section.label) ?? 0) + (item.tokens ?? 0))
  }
  const heavy = [...servers].filter(([, tokens]) => tokens >= HEAVY_TOOLS).map(([name, tokens]) => ({ name, tokens }))
  const allTools = sum(cost.sections.filter((s) => s.source === 'kothar' || s.source === 'extension'))
  return {
    rules,
    tools: allTools - sum(heavy),
    heavy,
    aboutYou: about?.tokens,
    others,
    read,
    attached: attached.length ? { count: attached.length, tokens: sum(attached) } : undefined,
    blocks,
  }
}

/** One quiet line: its name (words, or a path's PathText), then its ≈tokens at the end while Show token counts is on. */
function Line({ name, tokens, hint, amber, children }: { name: ReactNode; tokens: number; hint?: string; amber?: boolean; children?: ReactNode }) {
  const tokensShown = useTokenCountsShown()
  const label = typeof name === 'string' ? name : undefined
  return (
    <TextRow
      as="li"
      className={`min-h-24 text-sm ${amber ? 'text-amber' : 'text-muted'}`}
      data-every-line={label}
      after={
        tokensShown && (
          <span className="flex w-44 shrink-0 justify-end">
            <Tokens tokens={tokens} tone="muted" className={amber ? 'text-amber!' : ''} />
          </span>
        )
      }
    >
      {label === undefined ? (
        name
      ) : (
        <Text kind="name">
          <Hint text={hint} align="start">
            <span tabIndex={hint ? 0 : undefined}>{label}</span>
          </Hint>
          {children}
        </Text>
      )}
    </TextRow>
  )
}

/** What the list says when counts are off and nothing of the user's own goes with a message. */
export const ONLY_KOTHARS = 'Only Kothar’s rules and tools.'

/**
 * The list for the picked space. Kothar's rules and the tools are there for their counts, so they show only while Show
 * token counts is on; what's the user's (About you, files, a heavy MCP server) always does. editAboutYou opens Settings → Agents →
 * About you.
 */
export function EveryMessage({ cost, folders, aboutYou, editAboutYou }: {
  cost: ToolCost
  folders: readonly string[]
  aboutYou?: string
  editAboutYou?: () => void
}) {
  const tokensShown = useTokenCountsShown()
  const parts = messageParts(cost, folders, aboutYou)
  const yours = parts.heavy.length + parts.others.length + parts.read.length + parts.blocks.length > 0 || parts.aboutYou !== undefined || !!parts.attached
  if (!tokensShown && !yours) return <p className="text-sm text-muted">{ONLY_KOTHARS}</p>
  return (
    <ul className="flex flex-col" aria-label="In every message">
      {tokensShown && <Line name="Kothar’s rules" tokens={parts.rules} hint={RULES_HINT} />}
      {tokensShown && <Line name="Tools" tokens={parts.tools} hint={TOOLS_HINT} />}
      {parts.heavy.map((server) => (
        <Line key={server.name} name={server.name} tokens={server.tokens} hint={HEAVY_HINT} amber />
      ))}
      {parts.aboutYou !== undefined && (
        <Line name={ABOUT_YOU_LINE} tokens={parts.aboutYou}>
          {editAboutYou && (
            <>
              {' · '}
              {/* One unit that never splits: "Edit →" moves to the next line whole, if at all. */}
              <button type="button" className="text-accent hover:underline" aria-label="Edit About you" onClick={editAboutYou}>
                <Text kind="value">Edit →</Text>
              </button>
            </>
          )}
        </Line>
      )}
      {parts.others.map((other) => (
        <Line key={other.name} name={other.path ? <PathText path={other.path} /> : other.name} tokens={other.tokens} />
      ))}
      {parts.read.map((entry) => (
        // The project's own instruction files, read silently with every message: named here so you can see them.
        <Line key={entry.folder} name={`Read from ${folderName(entry.folder)}`} tokens={entry.tokens}>
          <span className="text-faint">
            {': '}
            <span className="font-mono text-xs">{entry.files.join(', ')}</span>
          </span>
        </Line>
      ))}
      {parts.attached && (
        <Line name={parts.attached.count === 1 ? 'An attached file' : `${parts.attached.count} attached files`} tokens={parts.attached.tokens} />
      )}
      {parts.blocks.map((block) => (
        <Line key={block.title} name={block.title} tokens={block.tokens}>
          <span className="text-faint"> · {block.from}</span>
        </Line>
      ))}
    </ul>
  )
}
