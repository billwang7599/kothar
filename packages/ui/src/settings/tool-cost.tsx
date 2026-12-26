// What a chat's sessions get before its first message, with ≈tokens (the core's toolCost, tool-cost.ts): the tools an
// extension adds, on its Settings page. The core's answer is kept here, outside the app's state, as only these read it;
// it's asked again whenever a page showing it opens or the extensions change.
import { useEffect, useSyncExternalStore } from 'react'
import { formatTokens, type ClientMessage, type ExtensionInfo, type ToolCost, type ToolCostItem } from '@kothar/core/shared'
import { Hint } from '../controls.tsx'
import { PathText, Text, TextRow } from '../text-row.tsx'
import { useTokenCountsShown } from '../token-counts.ts'
import { subscribeToolCost, toolCostOf } from './tool-cost-store.ts'

export { receiveToolCost } from './tool-cost-store.ts'

/**
 * The latest count, for chatId or else the latest space, asked for again when connected, chatId, the extensions (on,
 * off, settings) or again (anything else it depends on, such as the chat's context items) change.
 */
export function useToolCost(send: (message: ClientMessage) => void, connected: boolean, extensions: readonly ExtensionInfo[], chatId?: string, again = '') {
  const known = useSyncExternalStore(subscribeToolCost, () => toolCostOf(chatId))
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

/** An instruction part made from a file is named for it ("Instructions file: /p/AGENTS.md"): what it is, and its path. */
export const filePart = (name: string) => {
  const [, what, path] = name.match(/^([^:]+): (\/.*)$/) ?? []
  return what && path ? { what, path } : undefined
}

// An instruction part (it has a source) has a name in words; a tool's name is what an agent types, so it's mono.
function ItemName({ item }: { item: ToolCostItem }) {
  const file = item.source && filePart(item.name)
  if (file)
    return (
      <>
        <Text kind="name" className="text-sm">{file.what}</Text>
        <PathText path={file.path} />
      </>
    )
  return item.source ? (
    <Text kind="name" className="text-sm">{item.name}</Text>
  ) : (
    <Text kind="mono" className="text-[length:calc(12.5px*var(--text-scale))]">{item.name}</Text>
  )
}

/** Tools, under their group's name (an MCP server's) when they have one, each with its first line and ≈tokens. */
export function ToolItems({ items, pending, uncounted }: { items: ToolCostItem[]; pending?: string[]; uncounted?: string }) {
  const groups = [...new Set(items.map((item) => item.group ?? ''))]
  return (
    <div className="flex flex-col">
      {groups.map((group) => (
        <div key={group} className="flex flex-col">
          {group && (
            <Text kind="name" as="p" className="pt-8 pb-2 text-xs font-medium text-muted">
              {group}
            </Text>
          )}
          <ul className="flex flex-col">
            {items
              .filter((item) => (item.group ?? '') === group)
              .map((item) => (
                <TextRow
                  as="li"
                  key={item.name}
                  className="min-h-30 py-4 not-first:border-t not-first:border-border/50"
                  after={
                    item.tokens === undefined ? (
                      uncounted && (
                        <Hint text={uncounted}>
                          <span tabIndex={0} className="shrink-0 text-xs text-faint">not counted</span>
                        </Hint>
                      )
                    ) : (
                      <Tokens tokens={item.tokens} />
                    )
                  }
                >
                  <ItemName item={item} />
                  {item.description && <Text kind="preview" className="text-xs text-muted">{item.description}</Text>}
                </TextRow>
              ))}
          </ul>
        </div>
      ))}
      {pending?.map((name) => (
        <TextRow
          as="p"
          key={name}
          className="min-h-30 py-4 text-xs text-muted"
          after={
            <Hint text="Counted after its first use">
              <span tabIndex={0} className="shrink-0 text-faint">not counted yet</span>
            </Hint>
          }
        >
          <Text kind="name">{name}</Text>
        </TextRow>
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
  // Its tools are known only once its code ran: until then an empty list says nothing about it.
  const unknown = !!extension.community && !extension.community.running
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
        <p className="text-sm text-faint">
          {!unknown ? 'Adds no tools.' : extension.enabled ? 'Its tools show here once it starts.' : 'Turn it on to see its tools.'}
        </p>
      )}
    </section>
  )
}
