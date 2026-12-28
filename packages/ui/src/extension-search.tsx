import { useId, useRef, useState, type KeyboardEvent } from 'react'
import type { ExtensionAction, ExtensionView } from '@kothar/extension-api'
import { AnimatePresence, m } from 'motion/react'
import { escapeClaimed, MOTION, useEscCancels } from './controls.tsx'
import { FAINT_COUNT } from './shared-classes.ts'
import { Text } from './text-row.tsx'

// How long typing pauses before a search box sends what's typed.
export const SEARCH_VIEW_MS = 150
// How many options a filter's list shows at once; typing more narrows it.
const MAX_SUGGESTED = 8

type SearchNode = Extract<ExtensionView, { type: 'search' }>
type Suggest = NonNullable<SearchNode['suggest']>[number]
type Option = Suggest['options'][number]
type Act = (action: ExtensionAction) => void

const lower = (s: string) => s.toLowerCase()

/** The filter a word is a whole one of (prefix + an option's value), with its option, or undefined. */
export function chipOf(word: string, suggest: Suggest[] = []): { prefix: string; option: Option } | undefined {
  for (const s of suggest) {
    if (!lower(word).startsWith(lower(s.prefix))) continue
    const rest = lower(word.slice(s.prefix.length))
    const option = s.options.find((o) => lower(o.value) === rest)
    if (option) return { prefix: s.prefix, option }
  }
  return undefined
}

/** A search's text as the box shows it: the whole filters as chips, in the order typed, and the rest as text. */
export function splitSearch(value: string, suggest: Suggest[] = []): { chips: string[]; text: string } {
  const chips: string[] = []
  const words: string[] = []
  for (const word of value.split(/\s+/).filter(Boolean)) {
    if (chipOf(word, suggest) && !chips.some((c) => lower(c) === lower(word))) chips.push(word)
    else words.push(word)
  }
  return { chips, text: words.join(' ') }
}

const joined = (chips: string[], text: string) => [...chips, text].filter(Boolean).join(' ')

/**
 * The word ending at the caret when it starts with a filter's prefix (the longest prefix wins, so in: beats i), with
 * the options that match what follows it: those starting with it first, then those holding it.
 */
export function suggestionsAt(text: string, caret: number, suggest: Suggest[] = []) {
  const word = /(\S+)$/.exec(text.slice(0, caret))?.[1]
  if (!word) return undefined
  const s = [...suggest].sort((a, b) => b.prefix.length - a.prefix.length).find((x) => lower(word).startsWith(lower(x.prefix)))
  if (!s) return undefined
  const typed = lower(word.slice(s.prefix.length))
  const name = (o: Option) => [lower(o.value), lower(o.label ?? '')]
  const starts = s.options.filter((o) => name(o).some((n) => n.startsWith(typed)))
  const holds = s.options.filter((o) => !starts.includes(o) && name(o).some((n) => n.includes(typed)))
  const options = [...starts, ...holds].slice(0, MAX_SUGGESTED)
  return options.length ? { word, prefix: s.prefix, options, at: caret - word.length } : undefined
}

// A chip's words: # tags read as typed ("#work"), a prefix ending in : names its option ("in: Kothar").
const chipLabel = (word: string, suggest?: Suggest[]) => {
  const chip = chipOf(word, suggest)
  if (!chip) return word
  const name = chip.option.label ?? chip.option.value
  return chip.prefix.endsWith(':') ? `${chip.prefix} ${name}` : `${chip.prefix}${name}`
}

/**
 * A search box. What's typed stays as the panel draws again (with what matches); a new key starts over at value. With
 * suggest, typing a filter's prefix (# or in:) opens a list of its options under the box, as Raycast's and Spotlight's
 * do: ↑/↓ move, Enter or Tab puts one in, and a whole filter sits in the box as a quiet chip. Esc closes the list, then
 * clears the box; a box already empty leaves Esc to the popup.
 */
export function Search({ node, act }: { node: SearchNode; act: Act }) {
  const start = node.key ?? ''
  const [typed, setTyped] = useState(() => ({ start, ...splitSearch(node.value ?? '', node.suggest), caret: -1 }))
  const now = typed.start === start ? typed : { start, ...splitSearch(node.value ?? '', node.suggest), caret: -1 }
  const { chips, text } = now
  const caret = now.caret < 0 ? text.length : Math.min(now.caret, text.length)
  // The list shown and which row is picked, by the word it's for; Esc closes it until the word changes.
  const [pick, setPick] = useState<{ word?: string; index: number; closed?: string }>({ index: 0 })
  const found = suggestionsAt(text, caret, node.suggest)
  const list = found && pick.closed !== found.word ? found : undefined
  const open = !!list
  const index = list && pick.word === list.word ? Math.min(pick.index, list.options.length - 1) : 0
  const listId = useId()
  const input = useRef<HTMLInputElement | null>(null)

  const sent = useRef(joined(chips, text))
  const latest = useRef(act)
  // oxlint-disable-next-line react/refs -- the latest value, for callbacks after this render
  latest.current = act
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const send = (value: string) => {
    clearTimeout(timer.current)
    if (value === sent.current) return
    sent.current = value
    latest.current({ name: node.action, value })
  }
  // What's typed goes after a short pause; a chip put in or taken off goes at once.
  const change = (next: { chips: string[]; text: string; caret: number }, now = false) => {
    setTyped({ start, ...next })
    clearTimeout(timer.current)
    // A filter still being picked from its list isn't searched for yet ("#" alone would match every heading).
    const picking = suggestionsAt(next.text, next.caret, node.suggest)
    const typedText = picking ? `${next.text.slice(0, picking.at)}${next.text.slice(next.caret)}`.replace(/\s+/g, ' ').trim() : next.text
    const value = joined(next.chips, typedText)
    if (now) send(value)
    else timer.current = setTimeout(() => send(value), SEARCH_VIEW_MS)
  }

  const complete = (option: Option) => {
    if (!found) return
    const before = text.slice(0, found.at).trimEnd()
    const after = text.slice(caret).trimStart()
    const word = `${found.prefix}${option.value}`
    const rest = [before, after].filter(Boolean).join(' ')
    change({ chips: chips.some((c) => lower(c) === lower(word)) ? chips : [...chips, word], text: rest, caret: before.length ? before.length + 1 : 0 }, true)
    setPick({ index: 0 })
  }
  const unchip = (word: string) => {
    change({ chips: chips.filter((c) => c !== word), text, caret }, true)
    input.current?.focus()
  }

  // Esc: the list closes first, then the box clears; an empty box leaves it to the popup (which closes).
  const clearing = open || !!chips.length || !!text
  const escRef = useEscCancels<HTMLDivElement>(
    () => {
      if (list) setPick({ ...pick, closed: list.word })
      else change({ chips: [], text: '', caret: 0 }, true)
      // Focus stays in the box.
      setTimeout(() => input.current?.focus(), 0)
    },
    { active: clearing },
  )

  // One callback for the box's life (a new one each draw would run its cleanup each draw): a send still waiting when the
  // box goes is dropped with it.
  const [attach] = useState(() => (el: HTMLDivElement | null) => {
    escRef.current = el
    return () => clearTimeout(timer.current)
  })

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return
    if (list && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault()
      const n = list.options.length
      setPick({ word: list.word, index: (index + (e.key === 'ArrowDown' ? 1 : n - 1)) % n })
    } else if (list && (e.key === 'Enter' || (e.key === 'Tab' && !e.shiftKey))) {
      e.preventDefault()
      complete(list.options[index]!)
    } else if (e.key === 'Escape') {
      // Outside a dialog nothing else hears Esc for the box, so it claims the key itself.
      if (!e.defaultPrevented && escapeClaimed(e.nativeEvent)) e.stopPropagation()
    } else if (e.key === 'Backspace' && chips.length && e.currentTarget.selectionStart === 0 && e.currentTarget.selectionEnd === 0) {
      e.preventDefault()
      unchip(chips[chips.length - 1]!)
    } else if (e.key === 'Enter' && node.submit) {
      e.preventDefault()
      // What's typed goes first, so the panel searches the same text it's asked to act on.
      const value = joined(chips, text)
      send(value)
      latest.current({ name: node.submit, value })
    } else if (e.key === 'ArrowDown') {
      // To the first list row after the box, in the same column.
      const column = e.currentTarget.closest('[data-split-side]') ?? e.currentTarget.closest('[data-search]')?.parentElement
      const first = column?.querySelector<HTMLButtonElement>('ul li button[data-row]')
      if (first) {
        e.preventDefault()
        first.focus()
      }
    }
  }

  return (
    <div
      ref={attach}
      className="relative min-w-0 flex-1"
      data-search
    >
      {/* One control tall, and as many lines as its chips need: a long tag wraps whole rather than being cut, and the
          typing field takes a line of its own once under 80 px is left beside them. */}
      <div
        className="flex min-h-(--control) min-w-0 cursor-text flex-wrap items-center gap-x-4 rounded border bg-bg pl-4 shadow-sunken transition-colors duration-150 focus-within:border-accent"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) {
            e.preventDefault()
            input.current?.focus()
          }
        }}
      >
        <AnimatePresence initial={false}>
          {chips.map((word) => (
            <m.span
              key={lower(word)}
              layout
              {...MOTION.pop}
              transition={{ duration: 0.12 }}
              className="my-2 flex max-w-[calc(100%-4px)] items-center gap-2 rounded-sm bg-hover pl-6 text-xs text-muted"
              data-chip={word}
            >
              <Text kind="name">{chipLabel(word, node.suggest)}</Text>
              <button
                type="button"
                tabIndex={-1}
                className="flex h-18 w-16 shrink-0 items-center justify-center rounded-sm text-faint hover:text-text"
                aria-label={`Remove ${chipLabel(word, node.suggest)}`}
                onClick={() => unchip(word)}
              >
                <svg width="8" height="8" viewBox="0 0 8 8" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                  <path d="M1 1l6 6M7 1L1 7" />
                </svg>
              </button>
            </m.span>
          ))}
        </AnimatePresence>
        <input
          ref={input}
          type="search"
          role="combobox"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-autocomplete={node.suggest ? 'list' : undefined}
          aria-activedescendant={open ? `${listId}-${index}` : undefined}
          // The popup that draws it focuses it as it opens (extension-popups.tsx).
          data-autofocus={node.autofocus || undefined}
          className="h-[calc(var(--control)-2px)] min-w-80 flex-1 border-0 bg-transparent pl-4 text-sm shadow-none"
          aria-label={node.label ?? node.placeholder ?? 'Search'}
          placeholder={chips.length ? undefined : node.placeholder}
          spellCheck={false}
          autoComplete="off"
          value={text}
          onChange={(e) => {
            let next = e.target.value
            let nextChips = chips
            const at = e.target.selectionStart ?? next.length
            // A whole filter typed out and followed by a space becomes a chip, as one picked from the list does.
            const done = /(?:^|\s)(\S+)\s$/.exec(next.slice(0, at))
            if (done && chipOf(done[1]!, node.suggest) && at === next.length) {
              const word = done[1]!
              next = next.slice(0, at - word.length - 1).trimEnd()
              nextChips = chips.some((c) => lower(c) === lower(word)) ? chips : [...chips, word]
              change({ chips: nextChips, text: next, caret: next.length }, true)
              return
            }
            change({ chips: nextChips, text: next, caret: at })
          }}
          onSelect={(e) => {
            const at = e.currentTarget.selectionStart ?? text.length
            if (at !== caret) setTyped({ start, chips, text, caret: at })
          }}
          onKeyDown={onKeyDown}
          onBlur={() => setPick((p) => (found ? { ...p, closed: found.word } : p))}
          onFocus={() => setPick((p) => (p.closed ? { ...p, closed: undefined } : p))}
        />
      </div>
      <AnimatePresence>
        {list && (
          <m.ul
            key="suggest"
            id={listId}
            role="listbox"
            aria-label={list.prefix === '#' ? 'Tags' : `Filters for ${list.prefix}`}
            {...MOTION.menu}
            className="absolute inset-x-0 top-full z-30 mt-4 flex flex-col overflow-hidden rounded-lg border material p-4 shadow-floating"
            data-suggest
          >
            {list.options.map((option, i) => (
              <li
                key={option.value}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === index}
                className={`flex min-h-28 cursor-default items-center justify-between gap-8 rounded px-8 py-4 text-sm transition-colors duration-100 ${i === index ? 'bg-hover text-text' : 'text-muted'}`}
                onMouseMove={() => i !== index && setPick({ word: list.word, index: i })}
                // Keeps the box focused, so the click puts the option in rather than closing the list.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => complete(option)}
              >
                <Text kind="name">
                  {list.prefix === '#' ? '#' : ''}
                  {option.label ?? option.value}
                </Text>
                {option.count !== undefined && <span className={FAINT_COUNT}>{option.count.toLocaleString('en-US')}</span>}
              </li>
            ))}
          </m.ul>
        )}
      </AnimatePresence>
    </div>
  )
}
