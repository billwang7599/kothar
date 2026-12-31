// Settings → Tools and context: everything a space's sessions get before its first message, with ≈tokens (the core's
// toolCost): a total at the top, then the instructions and each source's tools as folded sections, biggest first,
// with a filter; then the engines' built-in tools with their switches (engine-tools.tsx), which the engine counts
// itself, so Kothar can't.
import { useState } from 'react'
import { formatTokens, type ToolCostSection } from '@kothar/core/shared'
import { Chevron, GROUP, Hint, Select } from '../controls.tsx'
import { EngineToolsMaster, EngineToolsSections } from './engine-tools.tsx'
import { FOLD_FOCUS, Section, useFoldGlide } from './rows.tsx'
import { ANCHORS } from './search.ts'
import { Text, TextRow } from '../text-row.tsx'
import { ESTIMATE_HINT, ToolItems, Tokens, useToolCost } from './tool-cost.tsx'
import { EveryMessage } from './every-message.tsx'
import { Steady } from '../steady.tsx'
import { useTokenCountsShown } from '../token-counts.ts'
import type { PageProps } from './types.ts'

export const TOOLS_PAGE_INTRO = 'What agents get with every message: Kothar’s instructions and their tools.'

const SOURCE_HINTS: Record<ToolCostSection['source'], string> = {
  context:
    'Kothar’s instructions, part by part: where the agent may write, its memory, About you, your folders’ instruction files, and what extensions add. Change About you in Agents, and the rest on each extension’s page.',
  kothar: 'Kothar’s own tools: memory, chats and subagents. Some show only where they apply, such as subagent tools in a space.',
  extension: 'This extension’s tools. Turn it off on its page to drop them, or turn off an MCP server in the space’s MCP tab.',
  engine: '',
}

// The space with the newest activity (the core's pick when none is named).
const NEWEST = 'latest'

const sendsItself = (engineName: string) => `${engineName} sends these itself, so they aren’t counted.`

export function ToolsPage({ engines, engineTools, extensions, chats = [], aboutYou, openPage, connected, send }: PageProps) {
  const [chatId, setChatId] = useState(NEWEST)
  const [filter, setFilter] = useState('')
  const counted = useToolCost(send, connected, extensions, chatId === NEWEST ? undefined : chatId)
  // Until the core has counted the space just picked, the last one's page keeps its room, so nothing collapses and grows
  // back; but not seen, read out, searched, focused or clicked, as its figures belong to another space.
  const [last, setLast] = useState(counted)
  if (counted && counted !== last) setLast(counted)
  const cost = counted ?? last
  const shown = (className = '') => (counted ? { className } : { inert: true, className: `invisible ${className}` })
  const tokensShown = useTokenCountsShown()
  const spaces = chats.filter((c) => !c.parentId && !c.worker)
  const text = filter.trim().toLowerCase()
  const sections = [...(cost?.sections ?? [])]
    .filter((s) => s.source !== 'engine')
    .sort((a, b) => b.tokens - a.tokens)
    .map((s) => ({ ...s, items: text ? s.items.filter((i) => `${i.name} ${i.description ?? ''} ${i.group ?? ''}`.toLowerCase().includes(text)) : s.items }))
    .filter((s) => !text || s.items.length || s.label.toLowerCase().includes(text))
  const engineName = counted?.chat?.engineName ?? 'The engine'
  const shownSpace = cost?.chat && chats.find((c) => c.id === cost.chat!.id)
  return (
    <>
      <section id={ANCHORS.toolsSummary} aria-label="Total" className="flex scroll-mt-12 flex-col gap-8 pb-8">
        <div className="flex flex-wrap items-center gap-x-12 gap-y-8">
          <div className="grid flex-1 basis-240 items-center *:[grid-area:1/1]" data-testid="tools-total">
            {cost && (
              <Text kind="name" as="p" {...shown('text-ui')}>
                {!cost.chat ? (
                  <span className="text-muted">Make a space to see what its agents get.</span>
                ) : tokensShown ? (
                  <>
                    <Hint text={ESTIMATE_HINT}>
                      <span tabIndex={0} className="text-lg font-semibold tabular-nums">
                        {formatTokens(cost.tokens)} tokens
                      </span>
                    </Hint>{' '}
                    <span className="text-muted">before your first message</span>
                  </>
                ) : (
                  // An empty line, so “Counting…” has its room when another space is picked.
                  '\u00a0'
                )}
              </Text>
            )}
            {!counted && (
              <Text kind="name" as="p" className="text-ui text-muted" role="status">
                {connected ? 'Counting…' : 'Can’t be counted right now: Kothar isn’t connected.'}
              </Text>
            )}
          </div>
          {spaces.length > 0 && (
            <Select
              label="Space"
              className="max-w-[min(320px,100%)]"
              value={chatId}
              onChange={setChatId}
              options={[
                { value: NEWEST, label: counted?.chat && chatId === NEWEST ? `${counted.chat.name} (latest)` : 'Latest space' },
                ...spaces.map((s) => ({ value: s.id, label: s.name })),
              ]}
              search={{ label: 'Find a space', empty: 'No space by that name' }}
            />
          )}
        </div>
        {cost?.chat && tokensShown && (
          <p {...shown('text-sm text-faint')}>
            Not counted: {cost.chat.engineName}’s own instructions and tools, and the conversation.
          </p>
        )}
      </section>
      <Section id={ANCHORS.toolsEvery} title="In every message" plain>
        {cost?.chat && (
          <div {...shown()}>
            <EveryMessage
              cost={cost}
              folders={shownSpace?.folders ?? []}
              aboutYou={aboutYou?.path}
              editAboutYou={openPage && (() => openPage(`agents#${ANCHORS.aboutYou}`))}
            />
          </div>
        )}
      </Section>
      <Section id={ANCHORS.toolsSections} title="By source" plain>
        {cost?.chat && (
          <div {...shown('flex flex-col')}>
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
          </div>
        )}
      </Section>
      {engineTools && (
        <Section
          id={ANCHORS.engineTools}
          title="Engine tools"
          // While a space is being counted, its line keeps the room of the last one's, whose engine's name may be longer.
          hint={tokensShown && <Steady room={cost?.chat && sendsItself(cost.chat.engineName)}>{sendsItself(engineName)}</Steady>}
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
  const { closing, onClick } = useFoldGlide()
  const tokensShown = useTokenCountsShown()
  const count = section.items.length
  const noun = section.source === 'context' ? (count === 1 ? 'part' : 'parts') : count === 1 ? 'tool' : 'tools'
  const hint = SOURCE_HINTS[section.source]
  return (
    <details
      id={`tools-${section.id.replace(/[^a-z0-9-]/gi, '-')}`}
      className="group/fold scroll-mt-12 not-first:border-t"
      open={open || shown}
      onClick={onClick}
      onToggle={(e) => !open && setShown(e.currentTarget.open)}
    >
      <TextRow
        as="summary"
        data-open={((open || shown) && !closing) || undefined}
        className={`group -mx-12 min-h-40 cursor-pointer list-none px-12 py-6 ${FOLD_FOCUS}`}
        before={<Chevron />}
        after={<Tokens tokens={section.tokens} unit hint={hint ? `${hint} ${ESTIMATE_HINT}` : ESTIMATE_HINT} className="text-sm text-muted" />}
      >
        <Text kind="name" className="text-ui font-medium">{section.label}</Text>
        <Text kind="value" className="text-sm text-muted">
          {count} {noun}
          {tokensShown && section.pending?.length ? ` · ${section.pending.length} not counted yet` : ''}
        </Text>
      </TextRow>
      <div>
        <div className="pt-2 pb-8">
          <ToolItems items={section.items} {...(section.pending && { pending: section.pending })} />
        </div>
      </div>
    </details>
  )
}
