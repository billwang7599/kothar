// Whether an extension's tool is offered to a chat (ExtensionTool.offered), asked safely: every chat's tools are listed
// together as its turn starts, so one faulty tool would otherwise take the whole turn down with it.
import type { ChatSummary, Extension, ExtensionTool } from '@kothar/extension-api'
import { ReplacedCopyError } from './extension-copy.ts'
import { messageOf } from './util.ts'

// The faulty tools already told of, by name. An updated extension is a new object, so it's told of again if still faulty.
const told = new WeakMap<Extension, Set<string>>()

/**
 * A tool whose offered throws, is missing or isn't a function is left out. failed hears of it once per tool: tools are
 * listed several times a turn, in every chat, and the fault is the same each time.
 */
export function isOffered(extension: Extension, tool: ExtensionTool, caller: ChatSummary, failed: (extension: Extension, error: unknown) => void): boolean {
  try {
    if (typeof tool.offered !== 'function') throw new Error('its "offered" must be a function')
    return Boolean(tool.offered(caller))
  } catch (error) {
    // Never shown (extension-copy.ts).
    if (error instanceof ReplacedCopyError) return false
    const names = told.get(extension) ?? new Set()
    told.set(extension, names)
    if (!names.has(tool.name)) {
      names.add(tool.name)
      failed(extension, new Error(`Its tool "${tool.name}" was left out: ${messageOf(error)}`, { cause: error }))
    }
    return false
  }
}
