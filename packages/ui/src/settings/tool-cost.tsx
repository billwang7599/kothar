// What a chat's sessions get before its first message, with ≈tokens (the core's toolCost, tool-cost.ts): the tools an
// extension adds, on its Settings page. The core's answer is kept here, outside the app's state, as only these read it;
// it's asked again whenever a page showing it opens or the extensions change.
import { useEffect, useSyncExternalStore } from 'react'
import { formatTokens, type ClientMessage, type CoreMessage, type ExtensionInfo, type ToolCost, type ToolCostItem } from '@kothar/core/shared'
import { Hint } from '../controls.tsx'
import { useTokenCountsShown } from '../token-counts.ts'

// The latest space's (asked without a chat), and each chat's asked by id, such as Settings → Tools and context's picked space.
let latest: ToolCost | undefined
const byChat = new Map<string, ToolCost>()
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Keeps the core's latest count. */
export function receiveToolCost(message: Extract<CoreMessage, { type: 'toolCost' }>) {
  if (message.for === undefined) latest = message.cost
  else byChat.set(message.for, message.cost)
  listeners.forEach((listener) => listener())
}

/**
 * The latest count, for chatId or else the latest space, asked for again when connected, chatId, the extensions (on,
 * off, settings) or again (anything else it depends on, such as the chat's context items) change.
 */
export function useToolCost(send: (message: ClientMessage) => void, connected: boolean, extensions: readonly ExtensionInfo[], chatId?: string, again = '') {
  const known = useSyncExternalStore(subscribe, () => (chatId === undefined ? latest : byChat.get(chatId)))
  const changed = extensions.map((e) => `${e.id}:${e.enabled}:${JSON.stringify(e.values)}`).join('|')
  useEffect(() => {
    if (connected) send({ type: 'toolCost.get', ...(chatId && { chatId }) })
  }, [connected, send, chatId, changed, again])
  return known
}

export const ESTIMATE_HINT =
  'An estimate: characters ÷ 4, the same count everywhere in Kothar. A tool counts its name, description and input, as the model gets them. All of it is sent with every message.'

/** A count as a quiet value at the end of a row, such as ≈840 tokens; its explanation on hover. Nothing while Show token
 * counts is off. tone: muted for a count that's a row's main value (Settings → Tools and context's lines), faint otherwise. */
export function Tokens({ tokens, unit = false, hint = ESTIMATE_HINT, tone = 'faint', className = '' }: { tokens: number; unit?: boolean; hint?: string; tone?: 'faint' | 'muted'; className?: string }) {
  // Hidden unless Show token counts is on (token-counts.ts).
  if (!useTokenCountsShown()) return null
  return (
    <Hint text={hint}>
      <span tabIndex={0} data-tokens={tokens} className={`shrink-0 text-xs font-normal tabular-nums ${tone === 'muted' ? 'text-muted' : 'text-faint'} ${className}`}>
        {formatTokens(tokens)}
        {unit ? ' tokens' : ''}
      </span>
    </Hint>
  )
}

/** Tools, under their group's name (an MCP server's) when they have one, each with its first line and ≈tokens. */
export function ToolItems({ items, pending, uncounted }: { items: ToolCostItem[]; pending?: string[]; uncounted?: string }) {
  const groups = [...new Set(items.map((item) => item.group ?? ''))]
  return (
    <div className="flex flex-col">
      {groups.map((group) => (
        <div key={group} className="flex flex-col">
          {group && <p className="pt-8 pb-2 text-xs font-medium text-muted">{group}</p>}
          <ul className="flex flex-col">
            {items
              .filter((item) => (item.group ?? '') === group)
              .map((item) => (
                <li key={item.name} className="flex min-h-30 items-center gap-8 py-2 not-first:border-t not-first:border-border/50">
                  <span className="shrink-0 font-mono text-[length:calc(12.5px*var(--text-scale))]">{item.name}</span>
                  <span className="min-w-0 flex-1 truncate text-xs text-muted">{item.description}</span>
                  {item.tokens === undefined ? (
                    uncounted && (
                      <Hint text={uncounted}>
                        <span tabIndex={0} className="shrink-0 text-xs text-faint">not counted</span>
                      </Hint>
                    )
                  ) : (
                    <Tokens tokens={item.tokens} />
                  )}
                </li>
              ))}
          </ul>
        </div>
      ))}
      {pending?.map((name) => (
        <p key={name} className="flex min-h-30 items-center gap-8 py-2 text-xs text-muted">
          <span className="min-w-0 flex-1 truncate">{name}</span>
          <Hint text="Counted after its first use">
            <span tabIndex={0} className="shrink-0 text-faint">not counted yet</span>
          </Hint>
        </p>
      ))}
    </div>
  )
}

/** On an extension's Settings page: the tools it adds, with each one's ≈tokens and the total. */
export function ExtensionTools({ extension, cost }: { extension: ExtensionInfo; cost: ToolCost | undefined }) {
  if (!cost) return null
  const section = extension.enabled ? cost.sections.find((s) => s.extension === extension.id) : undefined
  const items = section?.items ?? cost.declared[extension.id] ?? []
  const total = items.reduce((sum, item) => sum + (item.tokens ?? 0), 0)
  const pending = section?.pending
  return (
    // A section of the page like any other (rows.tsx Section): 20 above, its heading the same mono kicker, as tall as a
    // button, 8 above what it heads.
    <section aria-label="Tools it adds" data-testid="extension-tools" className="flex flex-col pt-20">
      <div className="flex min-h-control items-center gap-8 pb-8">
        <h3 className="min-w-0 flex-1 label-k text-muted">Tools it adds</h3>
        {items.length > 0 && <Tokens tokens={total} unit hint={`${ESTIMATE_HINT}${extension.enabled ? '' : ' Counted as if it were on.'}`} />}
      </div>
      {items.length || pending?.length ? (
        <ToolItems items={items} {...(pending && { pending })} />
      ) : (
        <p className="text-sm text-faint">Adds no tools.</p>
      )}
    </section>
  )
}
