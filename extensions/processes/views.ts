// What the Processes tab and the output popup show.
import type { ExtensionHost, ExtensionListItem, ExtensionTone, ExtensionView } from '@kothar/extension-api'
import type { Cleared } from './cleared.ts'
import type { Lists } from './lists.ts'
import { tail } from './output.ts'
import { OUTPUT } from './panel-ids.ts'
import { duration, type Proc } from './proc.ts'

// How many lines of output the tab shows.
export const PANEL_LINES = 200

// What each chat looking at the tab has open and was last told.
export type Looking = {
  // Per chat looking at the tab, the process whose output it shows.
  selected: Map<string, string>
  // Per chat, why its last button failed (Open in Terminal, Restart, another extension's row), shown under that row's
  // buttons until the next action. proc: the process id, or extension:key for another extension's row.
  actionErrors: Map<string, { proc: string; error: string }>
}

export function openViews({ listOf }: Lists, { cleared }: Cleared, { selected, actionErrors }: Looking, now: () => number) {
  const ended = (proc: Proc): { text: string; tone: ExtensionTone; hint: string } | undefined => {
    if (proc.status === 'running' && (proc.stopping || proc.restarting)) {
      const text = proc.restarting ? 'restarting' : 'stopping'
      return { text, tone: 'faint', hint: 'Waiting for it to exit' }
    }
    if (proc.status === 'running') return undefined
    const ran = duration((proc.endedAt ?? now()) - proc.startedAt)
    if (proc.status === 'stopped' && proc.quit) {
      return { text: 'stopped when Kothar quit', tone: 'faint', hint: `Ran ${ran}` }
    }
    if (proc.status === 'stopped') return { text: 'stopped', tone: 'faint', hint: `Stopped after ${ran}` }
    if (typeof proc.code !== 'number') return { text: 'stopped', tone: 'faint', hint: `Something outside Kothar stopped it after ${ran}` }
    const failed = proc.code !== 0
    const text = failed ? `exit ${proc.code}` : 'done'
    return { text, tone: failed ? 'error' : 'faint', hint: `Ended after ${ran}` }
  }

  const rowOf = (proc: Proc, open: boolean): ExtensionListItem => {
    const end = ended(proc)
    return {
      key: proc.id,
      label: proc.name,
      dot: proc.status === 'running' && !end ? 'success' : (end?.tone ?? 'faint'),
      // The UI ticks it, so a quiet process's uptime stays current without the panel being sent again.
      ...(proc.status === 'running' && { since: proc.startedAt }),
      ...(end && { badges: [end] }),
      // Under the name, so every row's Stop or Run again ends the row; the popup links it.
      ...(proc.url && proc.status === 'running' && { description: `localhost:${proc.port}` }),
      selected: open,
      // The tab is a menu: the output opens in a popup, never under the row.
      action: { name: 'open', value: proc.id },
      popup: OUTPUT,
      hint: 'Open its output',
      ...(proc.status === 'running' && !proc.stopping && { button: { label: 'Stop', action: { name: 'stop', value: proc.id }, hint: 'Stop it and everything it started' } }),
      ...(proc.status === 'stopped' && proc.quit && !proc.restarting && { button: { label: 'Run again', action: { name: 'restart', value: proc.id }, hint: `Run ${proc.command} again` } }),
    }
  }

  // The line under the output popup's heading: its status as the row's badge says it, how long it has run or ran, and
  // its address while it runs.
  const statusOf = (proc: Proc): ExtensionView => {
    const end = ended(proc)
    const children: ExtensionView[] = [
      end ? { type: 'badge', ...end } : { type: 'badge', text: 'running', tone: 'success', hint: 'Still running' },
      proc.status === 'running'
        ? { type: 'elapsed', since: proc.startedAt, mono: true, small: true, tone: 'muted', hint: 'How long it has run' }
        : { type: 'text', text: `ran ${duration((proc.endedAt ?? now()) - proc.startedAt)}`, tone: 'muted', small: true },
      ...(proc.url && proc.status === 'running' ? [{ type: 'link', text: `localhost:${proc.port}`, url: proc.url } as const] : []),
    ]
    return { type: 'row', children }
  }

  const detailOf = (proc: Proc, chatId: string): ExtensionView => {
    const output = tail(proc, PANEL_LINES)
    const stopButton: ExtensionView = {
      type: 'button',
      label: 'Stop',
      action: { name: 'stop', value: proc.id },
      hint: 'Stop it and everything it started',
    }
    const buttons: ExtensionView[] = [
      ...(proc.status === 'running' && !proc.stopping ? [stopButton] : []),
      {
        type: 'button',
        label: proc.status === 'running' ? 'Restart' : 'Run again',
        action: { name: 'restart', value: proc.id },
        hint: proc.status === 'running' ? 'Stop it, then run the same command again' : 'Run the same command again',
      },
      {
        type: 'button',
        label: 'Open in Terminal',
        variant: 'ghost',
        action: { name: 'terminal', value: proc.id },
        hint: `Open your terminal app in ${proc.cwd}`,
      },
    ]
    const failed = actionErrors.get(chatId)
    return {
      type: 'stack',
      gap: 'tight',
      children: [
        {
          type: 'text',
          text: proc.command,
          mono: true,
          tone: 'muted',
          hint: `In ${proc.cwd}, started by ${proc.startedBy}`,
        },
        { type: 'row', children: buttons },
        ...(failed?.proc === proc.id ? [{ type: 'text', text: failed.error, tone: 'error', small: true } as const] : []),
        output.trim()
          ? { type: 'code', text: output, maxLines: PANEL_LINES, follow: true, fill: true }
          : { type: 'empty', text: 'No output yet' },
      ],
    }
  }

  // Other extensions' rows (host.processes), such as the Browser's: a list item and its buttons, which go back to that
  // extension.
  const extensionRowsOf = (host: ExtensionHost, spaceId: string, chatId: string): ExtensionView[] =>
    host.processes(spaceId).flatMap((row) => {
      const failed = actionErrors.get(chatId)
      const error = failed?.proc === `${row.extension}:${row.key}` ? failed.error : undefined
      return [
      {
        type: 'list',
        label: row.label,
        items: [
          {
            key: `${row.extension}:${row.key}`,
            label: row.label,
            ...(row.detail && { detail: row.detail }),
            ...(row.since !== undefined && { since: row.since }),
            ...(row.dot && { dot: row.dot }),
            ...(row.hint && { hint: row.hint }),
          },
        ],
      },
      ...(row.actions.length
        ? [
            {
              type: 'row',
              children: row.actions.map(
                (a): ExtensionView => ({
                  type: 'button',
                  label: a.label,
                  ...(a.primary && { variant: 'primary' as const }),
                  ...(a.hint && { hint: a.hint }),
                  action: { name: 'extension', value: { extension: row.extension, key: row.key, action: a.name } },
                }),
              ),
            } as const,
          ]
        : []),
      ...(error ? [{ type: 'text', text: error, tone: 'error', small: true } as const] : []),
    ]
    })

  const panelView = (spaceId: string, chatId: string, host: ExtensionHost): ExtensionView => {
    const list = listOf(spaceId)
    const extensionRows = extensionRowsOf(host, spaceId, chatId)
    const held = cleared.get(spaceId)
    const undoRow: ExtensionView[] = held
      ? [
          {
            type: 'row',
            justify: 'between',
            children: [
              {
                type: 'text',
                text: `Cleared ${held.procs.length} ended ${held.procs.length === 1 ? 'process' : 'processes'}`,
                tone: 'muted',
                small: true,
              },
              {
                type: 'button',
                label: 'Undo',
                action: { name: 'undo-clear' },
              },
            ],
          },
        ]
      : []
    if (!list.length && !extensionRows.length && !held)
      return { type: 'empty', title: 'No processes', text: 'Dev servers and watchers agents start show here, and keep running between messages.' }
    const open = selected.get(chatId)
    const failed = actionErrors.get(chatId)
    const missing: ExtensionView[] = failed?.proc === '' ? [{ type: 'text', text: failed.error, tone: 'muted', small: true }] : []
    const children: ExtensionView[] = [...missing, ...undoRow, ...extensionRows]
    if (list.some((p) => p.status !== 'running')) {
      const clearButton: ExtensionView = {
        type: 'button',
        label: 'Clear ended',
        variant: 'ghost',
        action: { name: 'clear' },
        hint: 'Their logs go too',
      }
      children.push({ type: 'row', justify: 'end', children: [clearButton] })
    }
    if (list.length) children.push({ type: 'list', label: 'Processes', items: list.map((proc) => rowOf(proc, proc.id === open)) })
    if (failed && list.some((p) => p.id === failed.proc)) children.push({ type: 'text', text: failed.error, tone: 'error', small: true })
    return { type: 'stack', gap: 'normal', children }
  }

  // The output popup: the process its row opened, with its command, buttons and log. Opened from ⌘P with none picked,
  // the last one started, a running one first.
  const outputView = (spaceId: string, chatId: string): ExtensionView => {
    const newest = listOf(spaceId).toSorted((a, b) => Number(b.status === 'running') - Number(a.status === 'running') || b.startedAt - a.startedAt)
    const proc = newest.find((p) => p.id === selected.get(chatId)) ?? newest[0]
    if (!proc) return { type: 'empty', title: 'No process open', text: 'A row in the Processes tab opens its output here.' }
    return { type: 'stack', gap: 'normal', children: [{ type: 'stack', gap: 'tight', children: [{ type: 'heading', text: proc.name }, statusOf(proc)] }, detailOf(proc, chatId)] }
  }

  return { panelView, outputView }
}
