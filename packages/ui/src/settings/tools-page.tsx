// Settings → Tools and context: everything a space's sessions get before its first message, with ≈tokens (the core's
// toolCost): a total at the top, then the instructions and each source's tools as folded sections, biggest first,
// with a filter; then the engines' built-in tools with their switches (engine-tools.tsx), which the engine counts
// itself, so Kothar can't.
import { useState } from 'react'
import { formatTokens, type ToolCostSection } from '@kothar/core/shared'
import { Chevron, GROUP, Hint, Select } from '../controls.tsx'
import { EngineToolsMaster, EngineToolsSections } from './engine-tools.tsx'
import { Section } from './rows.tsx'
import { ANCHORS } from './search.ts'
import { ESTIMATE_HINT, ToolItems, Tokens, useToolCost } from './tool-cost.tsx'
import { EveryMessage } from './every-message.tsx'
import { useTokenCountsShown } from '../token-counts.ts'
import type { PageProps } from './types.ts'

export const TOOLS_PAGE_INTRO = 'What every message in a space starts with: Kothar’s instructions and the tools agents are offered.'

const SOURCE_HINTS: Record<ToolCostSection['source'], string> = {
  context:
    'Kothar’s instructions, part by part: where the agent may write, its memory, About you, your folders’ instruction files, and what extensions add. Change About you in Agents, and the rest on each extension’s page.',
  kothar: 'Kothar’s own tools: memory, chats and subagents. Some show only where they apply, such as subagent tools in a space.',
  extension: 'This extension’s tools. Turn it off on its page to drop them, or turn off an MCP server in the space’s MCP tab.',
  engine: '',
}

// The space with the newest activity (the core's pick when none is named).
const NEWEST = 'latest'

export function ToolsPage({ engines, engineTools, extensions, chats = [], aboutYou, openPage, connected, send }: PageProps) {
  const [chatId, setChatId] = useState(NEWEST)
  const [filter, setFilter] = useState('')
  const cost = useToolCost(send, connected, extensions, chatId === NEWEST ? undefined : chatId)
  const tokensShown = useTokenCountsShown()
  const spaces = chats.filter((c) => !c.parentId && !c.worker && !c.archived)
  const text = filter.trim().toLowerCase()
  const sections = [...(cost?.sections ?? [])]
    .filter((s) => s.source !== 'engine')
    .sort((a, b) => b.tokens - a.tokens)
    .map((s) => ({ ...s, items: text ? s.items.filter((i) => `${i.name} ${i.description ?? ''} ${i.group ?? ''}`.toLowerCase().includes(text)) : s.items }))
    .filter((s) => !text || s.items.length || s.label.toLowerCase().includes(text))
  const engineName = cost?.chat?.engineName ?? 'The engine'
  const shownSpace = cost?.chat && chats.find((c) => c.id === cost.chat!.id)
  return (
    <>
      <section id={ANCHORS.toolsSummary} aria-label="Total" className="flex scroll-mt-12 flex-col gap-8 pb-8">
        <div className="flex flex-wrap items-center gap-12">
          <p className="min-w-0 flex-1 text-ui" data-testid="tools-total">
            {cost?.chat && !tokensShown ? (
              <span className="text-muted">What a space’s sessions get before your first message.</span>
            ) : cost?.chat ? (
              <>
                <Hint text={ESTIMATE_HINT}>
                  <span tabIndex={0} className="text-lg font-semibold tabular-nums">
                    {formatTokens(cost.tokens)} tokens
                  </span>
                </Hint>{' '}
                <span className="text-muted">before your first message</span>
              </>
            ) : (
              <span className="text-muted">Make a space to see what its sessions get.</span>
            )}
          </p>
          {spaces.length > 0 && (
            <Select
              label="Space"
              value={chatId}
              onChange={setChatId}
              options={[
                { value: NEWEST, label: cost?.chat && chatId === NEWEST ? `${cost.chat.name} (latest)` : 'Latest space' },
                ...spaces.map((s) => ({ value: s.id, label: s.name })),
              ]}
              search={{ label: 'Find a space', empty: 'No space by that name' }}
            />
          )}
        </div>
        {cost?.chat && tokensShown && (
          <p className="text-sm text-faint">
            Not counted: {engineName}’s own prompt and built-in tools, and the conversation itself.
          </p>
        )}
      </section>
      <Section id={ANCHORS.toolsEvery} title="In every message" plain>
        {cost?.chat && (
          <EveryMessage
            cost={cost}
            folders={shownSpace?.folders ?? []}
            aboutYou={aboutYou?.path}
            editAboutYou={openPage && (() => openPage(`agents#${ANCHORS.aboutYou}`))}
          />
        )}
      </Section>
      <Section id={ANCHORS.toolsSections} title="By source" plain>
        {cost?.chat && (
          <>
          <input
            type="search"
            aria-label="Filter tools and instructions"
            placeholder="Filter tools and instructions"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            className="mb-12 h-26 text-sm"
          />
          {/* One card for the group, a hairline between folds: never a box per row. */}
          {sections.length ? (
            <div className={GROUP} data-testid="tools-sources">
              {sections.map((section) => (
                <CostSection key={section.id} section={section} open={!!text} />
              ))}
            </div>
          ) : (
            <p className="py-8 text-sm text-faint">Nothing matches “{filter.trim()}”.</p>
          )}
          </>
        )}
      </Section>
      {engineTools && (
        <Section
          id={ANCHORS.engineTools}
          title="Engine tools"
          hint={tokensShown && `${engineName} sends these itself, so they aren’t counted.`}
          plain
        >
          <EngineToolsMaster settings={engineTools} connected={connected} send={send} />
          <EngineToolsSections settings={engineTools} engines={engines} connected={connected} send={send} />
        </Section>
      )}
    </>
  )
}

// One source, folded: its name, how many items, its total; open, each item with its own count. A filter opens them all.
function CostSection({ section, open }: { section: ToolCostSection; open: boolean }) {
  const [shown, setShown] = useState(false)
  const tokensShown = useTokenCountsShown()
  const count = section.items.length
  const noun = section.source === 'context' ? (count === 1 ? 'part' : 'parts') : count === 1 ? 'tool' : 'tools'
  const hint = SOURCE_HINTS[section.source]
  return (
    <details
      id={`tools-${section.id.replace(/[^a-z0-9-]/gi, '-')}`}
      className="group scroll-mt-12 not-first:border-t"
      open={open || shown}
      onToggle={(e) => !open && setShown(e.currentTarget.open)}
    >
      <summary className="flex min-h-40 cursor-pointer list-none items-center gap-8">
        <Chevron />
        <span className="min-w-0 truncate text-ui font-medium">{section.label}</span>
        <span className="min-w-0 flex-1 truncate text-sm text-muted">
          {count} {noun}
          {tokensShown && section.pending?.length ? ` · ${section.pending.length} not counted yet` : ''}
        </span>
        <Tokens tokens={section.tokens} unit hint={hint ? `${hint} ${ESTIMATE_HINT}` : ESTIMATE_HINT} className="text-sm text-muted" />
      </summary>
      <div className="pb-8">
        <ToolItems items={section.items} {...(section.pending && { pending: section.pending })} />
      </div>
    </details>
  )
}
