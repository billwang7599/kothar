// The Processes tab and the output popup, and what their buttons do.
import type { ChatDetail, Extension, ExtensionAction, ExtensionContext, ExtensionHost } from '@kothar/extension-api'
import type { Cleared } from './cleared.ts'
import type { Lists } from './lists.ts'
import { OUTPUT, PANEL } from './panel-ids.ts'
import type { Changed, Runner } from './runner.ts'
import { type Looking, openViews } from './views.ts'

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

export function processPanels(lists: Lists, { stop, restart }: Runner, held: Cleared, looking: Looking, changed: Changed, now: () => number): Extension['panels'] {
  const { listOf, load } = lists
  const { cleared, clear, undoClear } = held
  const { selected, actionErrors } = looking
  const { panelView, outputView } = openViews(lists, held, looking, now)

  const spaceIdOf = (host: ExtensionHost, chatId: string) => {
    const id = host.space(chatId)?.id
    if (id !== undefined) load(host, id)
    return id
  }

  // What the tab and the output popup do: the same buttons in both.
  const onPanelAction = async (action: ExtensionAction, chat: ChatDetail, { host }: ExtensionContext) => {
    const spaceId = spaceIdOf(host, chat.id)
    if (spaceId === undefined) return
    actionErrors.delete(chat.id)
    if (action.name === 'extension') {
      const { extension, key, action: name } = (action.value ?? {}) as Record<string, string>
      return host.processAction(spaceId, String(extension), String(key), String(name)).catch((error: unknown) => {
        actionErrors.set(chat.id, { proc: `${extension}:${key}`, error: messageOf(error) })
      })
    }
    if (action.name === 'clear') {
      clear(host, spaceId)
      return changed(host, spaceId)
    }
    if (action.name === 'undo-clear') {
      undoClear(spaceId)
      return changed(host, spaceId)
    }
    const proc = listOf(spaceId).find((p) => p.id === action.value)
    if (!proc) {
      // A note's link to a process cleared since.
      if (action.name === 'open') actionErrors.set(chat.id, { proc: '', error: 'That process is no longer listed.' })
      return
    }
    if (action.name === 'terminal') {
      await host.openTerminal(proc.cwd).catch((error: unknown) => {
        actionErrors.set(chat.id, { proc: proc.id, error: messageOf(error) })
      })
    } else if (action.name === 'open') {
      // Its row: the output popup opens on it.
      selected.set(chat.id, proc.id)
    } else if (action.name === 'stop') {
      stop(proc)
    } else if (action.name === 'restart') {
      selected.set(chat.id, proc.id)
      await restart(host, proc).catch((error: unknown) => {
        actionErrors.set(chat.id, { proc: proc.id, error: messageOf(error) })
      })
    }
  }

  return [
    {
      id: PANEL,
      title: 'Processes',
      icon: 'terminal',
      // Only once the space has run something: the panel is crowded enough.
      shown(chat, { host }) {
        const spaceId = spaceIdOf(host, chat.id)
        return (
          chat.keepsContext && spaceId !== undefined && (listOf(spaceId).length > 0 || cleared.has(spaceId) || host.processes(spaceId).length > 0)
        )
      },
      render(chat, { host }) {
        const spaceId = spaceIdOf(host, chat.id)
        return spaceId === undefined ? { type: 'empty', text: 'No processes' } : panelView(spaceId, chat.id, host)
      },
      onAction: (action, chat, context) => onPanelAction(action, chat, context),
    },
    {
      id: OUTPUT,
      title: 'Process output',
      icon: 'terminal',
      placement: 'popup',
      // ⌘P lists it too, so only while there's output to show.
      shown(chat, { host }) {
        const spaceId = spaceIdOf(host, chat.id)
        return spaceId !== undefined && listOf(spaceId).length > 0
      },
      render(chat, { host }) {
        const spaceId = spaceIdOf(host, chat.id)
        return spaceId === undefined ? { type: 'empty', text: 'No processes' } : outputView(spaceId, chat.id)
      },
      onAction: (action, chat, context) => onPanelAction(action, chat, context),
    },
  ]
}
