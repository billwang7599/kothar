// Settings → Tools and context: everything a chat's sessions get before its first message, with ≈tokens each
// (estimateTokens in shared.ts, the one estimate every count uses). The core gathers the parts (the instructions as a
// turn would join them, the tools Kothar's MCP server would offer, the engine's tools that are on) and this only
// groups and counts them, so it can be tested alone.
//
// Counted: the instructions, item by item, and each tool's name, description and input schema. Not counted, and said
// so: the engine's own system prompt and built-in tools (its text, which Kothar never sees), tools of MCP servers not
// listed yet, and what changes each message (the conversation so far and the message itself).
import type { InstructionSection } from './instructions.ts'
import type { SentTool } from './sent.ts'
import { estimateTokens, toolTokens, type ToolCost, type ToolCostItem, type ToolCostSection } from './shared.ts'

export type ToolCostInput = {
  chat?: ToolCost['chat']
  instructions: InstructionSection[]
  // The tools Kothar's MCP server offers the chat (none for an engine that doesn't take it).
  tools: (SentTool & { group?: string })[]
  // Per extension: what it will add tools from once listed (Extension.toolsPending).
  pending: Record<string, string[]>
  // The engine's built-in tools that are on; undefined when the engine doesn't list them.
  engineTools?: string[]
  extensionName: (id: string) => string
  // Every extension, in load order, with the tools it declares (on or off).
  declared: { id: string; tools: SentTool[] }[]
}

const itemOf = (tool: SentTool & { group?: string }): ToolCostItem => ({
  name: tool.name,
  description: firstLine(tool.description),
  tokens: toolTokens(tool),
  ...(tool.group && { group: tool.group }),
})

const firstLine = (text: string) => text.trim().split('\n')[0]!.trim()

const sum = (items: ToolCostItem[]) => items.reduce((total, item) => total + (item.tokens ?? 0), 0)

export function toolCostOf(input: ToolCostInput): ToolCost {
  const { chat, instructions, tools, pending, engineTools, extensionName, declared } = input
  const sections: ToolCostSection[] = []
  const context = instructions.map(
    (section): ToolCostItem => ({
      name: section.extension ? `${extensionName(section.extension)}: ${section.label.toLowerCase()}` : section.label,
      tokens: estimateTokens(section.text),
      source: section.source,
      ...(section.block && { block: { ...section.block, from: extensionName(section.extension!) } }),
    }),
  )
  // The total is the instructions as sent (joined with a blank line between parts), so it can be a little more than
  // its items' sum.
  const joined = instructions.map((section) => section.text).join('\n\n')
  if (context.length) sections.push({ id: 'context', source: 'context', label: 'Instructions', tokens: estimateTokens(joined), items: context })
  const own = tools.filter((tool) => !tool.extension).map(itemOf)
  if (own.length) sections.push({ id: 'kothar', source: 'kothar', label: 'Kothar', tokens: sum(own), items: own })
  const ids = [...new Set([...declared.map((d) => d.id), ...tools.flatMap((t) => (t.extension ? [t.extension] : [])), ...Object.keys(pending)])]
  for (const id of ids) {
    const items = tools.filter((tool) => tool.extension === id).map(itemOf)
    const waiting = pending[id] ?? []
    if (!items.length && !waiting.length) continue
    sections.push({
      id: `extension:${id}`,
      source: 'extension',
      label: extensionName(id),
      extension: id,
      tokens: sum(items),
      items,
      ...(waiting.length && { pending: waiting }),
    })
  }
  if (engineTools?.length && chat) {
    sections.push({ id: 'engine', source: 'engine', label: chat.engineName, tokens: 0, items: engineTools.map((name) => ({ name })) })
  }
  return {
    ...(chat && { chat }),
    tokens: sections.reduce((total, section) => total + section.tokens, 0),
    sections,
    declared: Object.fromEntries(declared.map(({ id, tools }) => [id, tools.map(itemOf)])),
  }
}
