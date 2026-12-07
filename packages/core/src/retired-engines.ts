import type { ChatEntry, ChatInfo, MemorySettings, ModelLists } from './shared.ts'

// Engines Kothar no longer offers, each with the engine its chats and settings move to and the names the note uses.
// One applies only while its engine isn't registered (main.ts ENGINES), so adding it back there brings it back.
// pi is hidden for now: see docs/decisions.md.
export const RETIRED_ENGINES: Readonly<Record<string, { to: string; name: string; toName: string }>> = {
  pi: { to: 'claude-code', name: 'pi', toName: 'Claude Code' },
}

/** The one quiet note a moved chat gets. */
export const retiredNote = (engine: string) => {
  const retired = RETIRED_ENGINES[engine]
  return retired && `${retired.name} is no longer available; this chat now uses ${retired.toName}.`
}

// A retired engine that can move: not registered itself, and the engine it moves to is.
const movable = (engine: string | undefined, registered: ReadonlySet<string>) => {
  const retired = engine === undefined ? undefined : RETIRED_ENGINES[engine]
  return retired && !registered.has(engine!) && registered.has(retired.to) ? retired : undefined
}

/**
 * Settings that name a retired engine, as they fall back: its rows leave the model lists (the rest of each list runs
 * as before) and a memory pick on it goes back to the cheapest model. Whether anything changed, so it's saved.
 */
export function retireSettings(
  settings: { models?: Partial<ModelLists>; memory?: MemorySettings },
  registered: ReadonlySet<string>,
): boolean {
  let changed = false
  const models = settings.models as Record<string, unknown> | undefined
  if (models) {
    for (const [role, rows] of Object.entries(models)) {
      if (!Array.isArray(rows)) continue
      const kept = rows.filter((row) => !movable((row as { engine?: string })?.engine, registered))
      if (kept.length === rows.length) continue
      models[role] = kept
      changed = true
    }
  }
  if (settings.memory && movable(settings.memory.engine, registered)) {
    delete settings.memory
    changed = true
  }
  return changed
}

/**
 * Moves a chat on a retired engine to the engine that replaces it, dropping its own model and thinking picks (they
 * belonged to the old engine), and logs one quiet note. Old log entries stay as they were. Whether it moved.
 */
export function retireChat(
  chat: { info: ChatInfo },
  registered: ReadonlySet<string>,
  deps: { update: (change: Partial<ChatInfo>) => void; append: (entry: ChatEntry) => void; at: string },
): boolean {
  const retired = movable(chat.info.engine, registered)
  if (!retired) return false
  const text = retiredNote(chat.info.engine)!
  deps.update({ engine: retired.to, model: undefined, thinking: undefined })
  deps.append({ at: deps.at, type: 'extension.note', text })
  return true
}
