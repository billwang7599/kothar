// Settings → Engines → Models: the ordered list of models chats run. Under More, one per other role: subagents', each one an
// extension that's on declares (Extension.modelRoles), and the model that writes summaries.
import {
  levelsOf,
  summaryPick,
  THINKING_LABELS,
  type ClientMessage,
  type EngineInfo,
  type ExtensionInfo,
  type MemorySettings,
  type ModelLists,
  type ModelRow,
  type ThinkingLevel,
} from '@kothar/core/shared'
import type { ReactNode } from 'react'
import { Button, GROUP, Select } from '../controls.tsx'
import { Icon } from '../panel-icons.tsx'
import { engineName, MODEL_SEARCH, modelChoices, modelKey, fromModelKey, modelRolesOf } from '../state.ts'
import { SettingRow } from './rows.tsx'
import { settingAnchor } from './search.ts'

const engineProblem = (engine: EngineInfo) =>
  !engine.installed ? 'not installed' : !engine.signedIn ? 'not signed in' : undefined

type ModelListsProps = {
  engines: EngineInfo[]
  lists: ModelLists
  // For the roles extensions that are on declare.
  extensions?: ExtensionInfo[]
  connected: boolean
  send: (m: ClientMessage) => void
  /** Only these roles' lists, for a page that shows one role's beside what it's for. */
  roles?: string[]
  /** Rows after the lists, in the same card, such as the Summaries model. */
  after?: ReactNode
}

export function ModelListsSection({ engines, lists, extensions, connected, send, roles, after }: ModelListsProps) {
  const choices = modelChoices(engines)
  // Said once, beside the Chat list.
  const quiet = roles && !roles.includes('chat') ? [] : engines.filter((e) => e.enabled && !e.models?.length)
  const engineOf = (id: string) => engines.find((e) => e.id === id)
  return (
    <section className="flex flex-col" aria-label={roles && !roles.includes('chat') ? 'Models for other work' : 'Models'}>
      {quiet.map((e) => (
        <p key={e.id} className="pb-8 text-muted">
          {engineName(e)} lists no models{engineProblem(e) && ` (${engineProblem(e)})`}.
        </p>
      ))}
      <div className={GROUP}>
        {modelRolesOf(extensions).filter((r) => !roles || roles.includes(r.id)).map(({ id: role, label: name, description, extension }) => {
          const list = lists[role] ?? []

          const setList = (models: ModelRow[]) => send({ type: 'models.setList', role, models })
          const move = (from: number, to: number) => {
            const next = [...list]
            next.splice(to, 0, ...next.splice(from, 1))
            setList(next)
          }
          const items = list.map((row, i) => {
            const engine = engineOf(row.engine)
            const choice = choices.find((c) => c.engine === row.engine && c.model === row.model)
            const [model, on] = [choice?.name ?? row.model, engineName(engine) || row.engine]
            const label = `${model} · ${on}`
            const levels = choice ? levelsOf(engine, row.model) : []
            const setThinking = (level: string) =>
              setList(list.map((r, j) => (j === i ? { ...r, thinking: level as ThinkingLevel } : r)))
            // The Chat list always keeps one model, so what a chat runs is always on show.
            const removable = role !== 'chat' || list.length > 1
            return (
              // Too narrow for both, the controls go under the name, which wraps and is never cut.
              <li key={modelKey(row)} className="-mx-8 flex min-h-28 flex-wrap items-center gap-x-6 rounded px-8 hover:bg-raised" data-model-row>
                <span className="w-16 text-sm text-faint">{i + 1}</span>
                <span className={`min-w-[min(16ch,100%)] flex-1 wrap-break-word ${choice ? '' : 'text-muted'}`}>
                  {model} <span className="text-faint">· {on}</span>
                  {!choice && " (can't run, skipped)"}
                </span>
                <span className="ml-auto flex shrink-0 items-center gap-6">
                  {levels.length > 0 && (
                    <Select
                      variant="chip"
                      label={`Thinking for ${label} in ${name}`}
                      value={row.thinking && levels.includes(row.thinking) ? row.thinking : ''}
                      placeholder="Thinking"
                      disabled={!connected}
                      options={levels.map((level) => ({ value: level, label: THINKING_LABELS[level] }))}
                      onChange={setThinking}
                    />
                  )}
                  {/* One model has no order to change. */}
                  {list.length > 1 && (
                    <>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Move ${label} up`}
                        disabled={!connected || i === 0}
                        onClick={() => move(i, i - 1)}
                      >
                        <Icon icon="chevronUp" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Move ${label} down`}
                        disabled={!connected || i === list.length - 1}
                        onClick={() => move(i, i + 1)}
                      >
                        <Icon icon="chevronDown" />
                      </Button>
                    </>
                  )}
                  {removable && (
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Remove ${label}`}
                      disabled={!connected}
                      onClick={() => setList(list.filter((_, j) => j !== i))}
                    >
                      <Icon icon="close" />
                    </Button>
                  )}
                </span>
              </li>
            )
          })
          const addable = choices.filter((c) => !list.some((r) => r.engine === c.engine && r.model === c.model))
          // The core gives a new row the level it runs at.
          const add = (key: string) => setList([...list, fromModelKey(key)])
          return (
            <SettingRow
              key={role}
              id={settingAnchor('models', role)}
              name={name}
              hint={description || undefined}
              description={extension && `From ${extension}`}
              below={
                items.length > 0 ? (
                  <ol aria-label={`${name} models`}>{items}</ol>
                ) : (
                  role !== 'chat' && <p className="text-sm text-muted">Same as Chat</p>
                )
              }
            >
              <Select
                label={`Add a ${name} model`}
                value=""
                placeholder="Add model…"
                disabled={!connected || !addable.length}
                options={addable.map((c) => ({ value: modelKey(c), label: c.label, rowLabel: c.name, group: c.group }))}
                search={MODEL_SEARCH}
                onChange={add}
              />
            </SettingRow>
          )
        })}
        {after}
      </div>
    </section>
  )
}

type OtherModelsProps = Pick<ModelListsProps, 'engines' | 'lists' | 'extensions'> & { memory?: MemorySettings }

/** What runs on a model of its own instead of the Chat list's: each other list with models, by the first that can run, and a picked summary model. */
export function otherModels({ engines, lists, extensions, memory }: OtherModelsProps): { name: string; model: string }[] {
  const choices = modelChoices(engines)
  const others = modelRolesOf(extensions).flatMap(({ id, label }) => {
    const list = id === 'chat' ? [] : (lists[id] ?? [])
    const runs = list.map((row) => choices.find((c) => c.engine === row.engine && c.model === row.model)).find(Boolean)
    return list[0] ? [{ name: label, model: runs?.name ?? `${list[0].model} (can’t run now)` }] : []
  })
  const pick = summaryPick(engines, memory)
  if (memory?.model === undefined || pick.unavailable) return others
  return [...others, { name: 'Summaries', model: summaryModelName(engines, pick.engine, pick.model) ?? memory.model }]
}

// Named from any engine, on or off, so a pick that can't run still reads by its model's name.
const summaryModelName = (engines: EngineInfo[], engine?: string, model?: string) =>
  engines.find((e) => e.id === engine)?.models?.find((m) => m.id === model)?.label ?? model
/** What a summary model that was picked is called, with its engine. */
const savedSummaryName = (engines: EngineInfo[], { engine, model }: MemorySettings) =>
  engine === undefined ? undefined : `${summaryModelName(engines, engine, model) ?? 'Its usual model'} · ${engineName(engines.find((e) => e.id === engine)) || engine}`

/** Says a picked summary model can't run, and what does instead; nothing while it can. */
export function SummaryProblem({ engines, memory = {} }: { engines: EngineInfo[]; memory?: MemorySettings }) {
  const pick = summaryPick(engines, memory)
  if (!pick.unavailable) return null
  const cheapest = summaryModelName(engines, pick.cheapest.engine, pick.cheapest.model)
  return (
    <p role="status" className="text-sm text-amber">
      {savedSummaryName(engines, memory)} can&apos;t run now, so {cheapest ? `summaries use ${cheapest}` : 'no summaries are written until an engine that can is on'}.
    </p>
  )
}

const CHEAPEST = 'cheapest'
const SUMMARIES_HINT =
  'Writes the short summaries that let agents remember long chats, in the background on your own login. A few calls ' +
  'per long chat: the cheapest model costs least, often a tenth of a chat model or less.'

type SummaryModelProps = {
  engines: EngineInfo[]
  memory?: MemorySettings
  connected: boolean
  send: (m: ClientMessage) => void
}

/** Settings → Engines → More → Summaries: the one model that writes memory summaries, the cheapest unless picked. */
export function SummaryModelRow({ engines, memory = {}, connected, send }: SummaryModelProps) {
  const pick = summaryPick(engines, memory)
  // Only engines that can make one-shot calls can write summaries.
  const choices = modelChoices(engines).filter((c) => engines.some((e) => e.id === c.engine && e.completes))
  const cheapest = summaryModelName(engines, pick.cheapest.engine, pick.cheapest.model)
  const saved = memory.engine !== undefined && memory.model !== undefined ? modelKey({ engine: memory.engine, model: memory.model }) : undefined
  const savedName = savedSummaryName(engines, memory)
  const options = [
    { value: CHEAPEST, label: cheapest ? `Cheapest available (${cheapest})` : 'Cheapest available' },
    ...choices.map((c) => ({ value: modelKey(c), label: c.label, rowLabel: c.name, group: c.group })),
    // A saved pick that can't run stays on show, so the menu says what was picked.
    ...(saved && !choices.some((c) => modelKey(c) === saved) ? [{ value: saved, label: `${savedName} (can't run)`, disabled: true }] : []),
  ]
  const choose = (value: string) => send({ type: 'memory.set', ...(value !== CHEAPEST && fromModelKey(value)) })
  return (
    <SettingRow
      id={settingAnchor('models', 'summaries')}
      name="Summaries"
      description="Writes memory summaries"
      below={pick.unavailable && <SummaryProblem engines={engines} memory={memory} />}
    >
      <Select
        label="Model for summaries"
        value={saved ?? CHEAPEST}
        hint={SUMMARIES_HINT}
        disabled={!connected}
        options={options}
        search={MODEL_SEARCH}
        onChange={choose}
      />
    </SettingRow>
  )
}
