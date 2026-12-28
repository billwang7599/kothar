import { useEffect, useRef, useSyncExternalStore } from 'react'
import type { EngineInfo, ExtensionInfo } from '@kothar/core/shared'
import { Text } from '../text-row.tsx'

/** name: what's typed after `/`; title: what the user knows it as, when that differs. */
export type SlashSkill = { name: string; title?: string; description?: string }

/** The skills `/` offers (those that are on, from extensions filling the Marketplace's Skills tab), and Browse skills…. */
export type SlashSkills = { skills: SlashSkill[]; browse?: () => void }

// What the app last provided (useProvideSlashSkills), for every composer.
let provided: SlashSkills = { skills: [] }
const listeners = new Set<() => void>()

/** Hands the composers the skills `/` offers and Browse skills…, whenever they change. */
export function useProvideSlashSkills(value: SlashSkills) {
  useEffect(() => {
    provided = value
    for (const listener of listeners) listener()
  }, [value])
}

export const useSlashSkills = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => provided,
  )

// The commands Kothar runs itself, never sent to the model: /usage (usage-command.ts in the core), on every engine. An
// engine that reports its plan's limits shows them; any other says it doesn't, with what the chat has used.
const USAGE: SlashSkill[] = [{ name: 'usage', description: "Your plan's usage limits" }]
const USED: SlashSkill[] = [{ name: 'usage', description: 'What this chat has used' }]
const NONE: SlashSkill[] = []

/** The commands `/` offers for a chat's engine, besides skills: one list per engine, so the box doesn't redraw. */
export const engineCommands = (engine: EngineInfo | undefined) => (!engine ? NONE : engine.usageCommand ? USAGE : USED)

/** The skills that are on, from the running extensions that fill the Skills tab; none while those are off. */
export const slashSkillsOf = (extensions: readonly ExtensionInfo[]): SlashSkill[] =>
  extensions
    .filter((info) => info.enabled && info.market?.kind === 'skill')
    .flatMap((info) => info.market?.items ?? [])
    .filter((item) => item.installed && !item.off && !item.error)
    .map((item) => ({
      name: item.id,
      ...(item.name !== item.id && { title: item.name }),
      ...(item.description && { description: item.description }),
    }))

/** What's typed after `/` while the caret is still in the box's first word, or undefined when `/` isn't picking. */
export function slashQuery(text: string, caret: number): string | undefined {
  const match = /^\/([a-z0-9-]*)/.exec(text)
  if (!match || caret > match[0].length || /^\S/.test(text.slice(match[0].length))) return undefined
  return match[1]
}

/** The skills whose names start with the query first, then those whose name or title contains it, each in name order. */
export function matchingSkills(skills: SlashSkill[], query: string) {
  const sorted = [...skills].sort((a, b) => a.name.localeCompare(b.name))
  const contains = (s: SlashSkill) => s.name.includes(query) || !!s.title?.toLowerCase().includes(query.toLowerCase())
  return [...sorted.filter((s) => s.name.startsWith(query)), ...sorted.filter((s) => !s.name.startsWith(query) && contains(s))]
}

/** The box's text with the picked skill as its first word, and where the caret goes. */
export function withSkill(text: string, name: string) {
  const rest = text.replace(/^\/[a-z0-9-]*\s?/, '')
  const value = `/${name} ${rest}`
  return { value, caret: name.length + 2 }
}

type PickerProps = {
  shown: SlashSkill[]
  active: number
  pick: (index: number) => void
  browse?: () => void
  setActive: (index: number) => void
  listId: string
}

/**
 * The tray `/` opens out of the message box's top edge: the matching skills that are on, then other agents' commands
 * (known-commands.ts), each with its one-line description, and Browse skills… last. The box keeps focus; the arrow keys move the highlighted row
 * (aria-activedescendant).
 *
 * It's part of the box, not a menu over the chat: the box's full width and radius, on the box's own solid lifted sheet
 * (never the see-through material, so the transcript can't show through), its bottom tucked 12 px behind the box's top
 * edge so the two read as one. It grows up out of that edge (styles.css `.slash-tray`); Reduce Motion only fades.
 */
export function SlashPicker({ shown, active, pick, browse, setActive, listId }: PickerProps) {
  const list = useRef<HTMLUListElement>(null)
  useEffect(() => {
    list.current?.querySelector(`#${listId}-${active}`)?.scrollIntoView?.({ block: 'nearest' })
  }, [active, listId])
  const rows = shown.length + (browse ? 1 : 0)
  return (
    <ul
      ref={list}
      id={listId}
      role="listbox"
      aria-label="Skills and commands"
      data-slash-tray
      // No room kept for a scrollbar while every skill fits, so a lit row ends as far from the right edge as from the left.
      style={{ scrollbarGutter: 'auto' }}
      className="slash-tray surface-over absolute inset-x-0 bottom-full z-0 -mb-12 max-h-[min(292px,40vh)] scroll-inset overflow-y-auto rounded-t-xl border border-b-0 bg-elevated px-4 pt-4 pb-16"
      onMouseDown={(e) => e.preventDefault()}
    >
      {shown.length === 0 && <li className="px-8 py-6 text-sm text-muted">No skill that's on matches.</li>}
      {shown.map((skill, i) => (
        <li
          key={skill.name}
          id={`${listId}-${i}`}
          role="option"
          aria-selected={i === active}
          className="flex min-h-24 cursor-default items-baseline gap-8 rounded-sm px-8 py-4 aria-selected:bg-raised"
          onMouseEnter={() => setActive(i)}
          onClick={() => pick(i)}
        >
          {/* The description gives way first; a name is cut only past most of the row, whole in its tooltip. */}
          <span className={`shrink-0 ${skill.title || skill.description ? 'max-w-[60%]' : 'max-w-full'}`}>
            <Text kind="preview" className="font-mono text-sm">{`/${skill.name}`}</Text>
          </span>
          {skill.title && (
            <span className="min-w-0 max-w-[40%]">
              <Text kind="preview" className="text-sm">{skill.title}</Text>
            </span>
          )}
          {skill.description && (
            <span className="min-w-0 flex-1 basis-0">
              <Text kind="preview" className="text-sm text-muted">{skill.description}</Text>
            </span>
          )}
        </li>
      ))}
      {browse && (
        <li
          id={`${listId}-${rows - 1}`}
          role="option"
          aria-selected={active === rows - 1}
          className="flex min-h-24 cursor-default items-center rounded-sm px-8 py-4 text-sm text-accent aria-selected:bg-raised"
          onMouseEnter={() => setActive(rows - 1)}
          onClick={browse}
        >
          Browse skills…
        </li>
      )}
    </ul>
  )
}

