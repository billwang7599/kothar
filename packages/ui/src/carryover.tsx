// Import from your setup → Bring what your old agent knows: a prompt to paste into the agent the user used before
// (CARRYOVER_PROMPT), and a box for its answer, which the core reads by its headings with no model call
// (carryover.parsed). About me and Rules lines come back ticked and go to the global AGENTS.md on Import; the folders it
// named that exist join the dialog's Projects; its permissions are only shown, never applied.
import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import {
  CARRYOVER_PROMPT,
  carryoverBlock,
  estimateTokens,
  formatTokens,
  type CarryOver,
  type CarryOverPick,
  type ClientMessage,
  type CoreMessage,
} from '@kothar/core/shared'
import { Button, Hint } from './controls.tsx'
import { ROW_HOVER } from './row-states.ts'
import { useTokenCountsShown } from './token-counts.ts'

let parsed: CarryOver | undefined
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Keeps what the core read from the pasted answer. */
export function receiveCarryover(message: Extract<CoreMessage, { type: 'carryover.parsed' }>) {
  parsed = message.carryover
  listeners.forEach((listener) => listener())
}

/** For tests and each opening of the dialog: forget the last answer read. */
export function resetCarryover() {
  parsed = undefined
  listeners.forEach((listener) => listener())
}

export const CARRYOVER_HINT =
  'Paste the prompt into the agent you used before. It writes out what it knows about you; paste its answer back here. Kothar reads it on this computer, with no model call: nothing leaves the machine'
export const CARRYOVER_PERMISSIONS_NOTE = 'Not applied: Kothar starts on Always ask.'
const CARRYOVER_PERMISSIONS_HINT =
  'Pasted text never grants permissions. Your old agent’s rules use its own tool names, which don’t map one to one onto Kothar’s, so you choose what to allow in Settings → Permissions'
const AGENTS_HINT =
  'Added at the end of your global AGENTS.md under “Imported from …”, which every session gets. Edit or remove lines there later from any space’s Context tab'
const SECRETS_HINT = 'Lines with something like an API key, token or password are left out, so they never land in a file agents read'

/** What the user ticked from the answer, and the folders it named that exist. */
export function useCarryOver(open: boolean) {
  const result = useSyncExternalStore(subscribe, () => parsed)
  const [unpicked, setUnpicked] = useState<Set<string>>(new Set())
  const [whole, setWhole] = useState(false)
  const [answer, setAnswer] = useState('')
  const seen = useRef<CarryOver | undefined>(undefined)
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setUnpicked(new Set())
      setWhole(false)
      setAnswer('')
    }
  }
  // Each new answer read starts with everything ticked (its folders join Projects in the dialog).
  useEffect(() => {
    if (!result || result === seen.current) return
    seen.current = result
    setUnpicked(new Set())
    setWhole(false)
  }, [result])
  const key = (kind: 'about' | 'rules', item: string) => `${kind}\u0000${item}`
  const toggle = (k: string) =>
    setUnpicked((was) => {
      const next = new Set(was)
      if (next.has(k)) next.delete(k)
      else next.add(k)
      return next
    })
  const pick: CarryOverPick | undefined = result
    ? {
        ...(result.from && { from: result.from }),
        about: result.about.filter((item) => !unpicked.has(key('about', item))),
        rules: result.rules.filter((item) => !unpicked.has(key('rules', item))),
        ...(whole && result.unparsed && { text: result.unparsed }),
      }
    : undefined
  const picked = pick && (pick.about.length || pick.rules.length || pick.text) ? pick : undefined
  return { result, answer, setAnswer, key, toggle, unpicked, whole, setWhole, picked, count: picked ? picked.about.length + picked.rules.length + (picked.text ? 1 : 0) : 0 }
}

type SectionProps = {
  carry: ReturnType<typeof useCarryOver>
  connected: boolean
  send: (m: ClientMessage) => void
  /** Settings → Permissions, to choose what to allow. */
  openPermissions?: () => void
  /** The section's heading, with its hint (the dialog's Group). */
  group: (children: ReactNode) => ReactNode
}

/** The two steps, then what was read: ticked lines bound for AGENTS.md, and permissions shown but not applied. */
export function CarryOverSection({ carry, connected, send, openPermissions, group }: SectionProps) {
  const answerId = useId()
  const [copied, setCopied] = useState<'copied' | 'failed'>()
  const copy = () =>
    navigator.clipboard.writeText(CARRYOVER_PROMPT).then(
      () => setCopied('copied'),
      () => setCopied('failed'),
    )
  const { result, picked } = carry
  const tokens = picked ? estimateTokens(carryoverBlock(picked)) : 0
  const read = () => send({ type: 'carryover.parse', text: carry.answer })

  return group(
    <div className="flex flex-col gap-10 text-sm">
      <div className="flex flex-col gap-6">
        <div className="flex flex-wrap items-center gap-8">
          <span className="min-w-0 flex-1">1. Paste this prompt into your old agent</span>
          {copied && <span className={`text-xs ${copied === 'copied' ? 'text-green' : 'text-red'}`}>{copied === 'copied' ? 'Copied' : 'Couldn’t copy'}</span>}
          <Button size="small" type="button" onClick={() => void copy()}>
            Copy prompt
          </Button>
        </div>
        <pre
          className="max-h-96 overflow-y-auto rounded border bg-bg px-8 py-6 font-mono text-xs leading-[1.5] whitespace-pre-wrap text-muted"
          aria-label="Prompt for your old agent"
          tabIndex={0}
        >
          {CARRYOVER_PROMPT}
        </pre>
      </div>
      <div className="flex flex-col gap-6">
        <label htmlFor={answerId}>2. Paste its answer</label>
        <textarea
          id={answerId}
          className="block w-full resize-y px-8 py-6 font-mono text-xs leading-[1.5] focus:border-accent"
          rows={4}
          spellCheck={false}
          placeholder="# From: …"
          value={carry.answer}
          onChange={(e) => carry.setAnswer(e.target.value)}
        />
        <div className="flex justify-end">
          <Button size="small" type="button" disabled={!connected || !carry.answer.trim()} onClick={read}>
            Read answer
          </Button>
        </div>
      </div>
      {result && <CarryOverResult carry={carry} tokens={tokens} openPermissions={openPermissions} />}
    </div>,
  )
}

function CarryOverResult({ carry, tokens, openPermissions }: { carry: ReturnType<typeof useCarryOver>; tokens: number; openPermissions?: () => void }) {
  const tokensShown = useTokenCountsShown()
  const result = carry.result!
  const from = result.from ?? 'your old agent'
  const lines = (kind: 'about' | 'rules', label: string, items: string[]) =>
    items.length > 0 && (
      <section className="flex flex-col gap-2" aria-label={label}>
        <h4 className="flex items-baseline gap-6 text-xs font-semibold text-muted">
          {label} <span className="font-normal text-faint">to your global AGENTS.md</span>
        </h4>
        <ul className="-ml-4 flex flex-col gap-1 pl-4">
          {items.map((item) => (
            <li key={item}>
              <label className={`flex items-center gap-10 rounded px-4 py-4 ${ROW_HOVER}`}>
                <input
                  type="checkbox"
                 
                  checked={!carry.unpicked.has(carry.key(kind, item))}
                  onChange={() => carry.toggle(carry.key(kind, item))}
                  aria-label={item}
                />
                <span className="min-w-0 flex-1 wrap-break-word">{item}</span>
              </label>
            </li>
          ))}
        </ul>
      </section>
    )
  return (
    <div className="flex flex-col gap-10" aria-label="What your old agent knows">
      <p className="text-muted">{readText(result)}</p>
      {result.secrets > 0 && (
        <p className="text-xs text-amber">
          <Hint text={SECRETS_HINT} align="start">
            <span>
              Dropped {result.secrets === 1 ? '1 line' : `${result.secrets} lines`} that looked like a key or token.
            </span>
          </Hint>
        </p>
      )}
      {result.missing.length > 0 && (
        <p className="text-xs text-muted wrap-break-word">
          Not found, so not offered: <span className="font-mono">{result.missing.join(', ')}</span>
        </p>
      )}
      {result.unparsed !== undefined && (
        <label className={`flex items-center gap-10 rounded px-4 py-4 ${ROW_HOVER}`}>
          <input type="checkbox" checked={carry.whole} onChange={() => carry.setWhole(!carry.whole)} aria-label="Add the whole answer to your global AGENTS.md" />
          <span>Add the whole answer to your global AGENTS.md, to edit there</span>
        </label>
      )}
      {lines('about', 'About you', result.about)}
      {lines('rules', 'Rules', result.rules)}
      {(result.about.length > 0 || result.rules.length > 0 || result.unparsed !== undefined) && (
        <p className="text-xs text-muted">
          <Hint text={AGENTS_HINT} align="start">
            <span>{!tokens ? 'Nothing picked for AGENTS.md' : tokensShown ? `Adds ${formatTokens(tokens)} tokens to every message, under “Imported from ${from}”` : `Goes in every message, under “Imported from ${from}”`}</span>
          </Hint>
        </p>
      )}
      {result.permissions.length > 0 && (
        <section className="flex flex-col gap-2" aria-label="Permissions">
          <h4 className="text-xs font-semibold text-muted">Permissions</h4>
          <ul className="flex list-disc flex-col gap-2 pl-20 text-muted">
            {result.permissions.map((item) => (
              <li key={item} className="wrap-break-word">
                {item}
              </li>
            ))}
          </ul>
          <p className="flex flex-wrap items-center gap-x-8 text-xs text-muted">
            <Hint text={CARRYOVER_PERMISSIONS_HINT} align="start">
              <span>{CARRYOVER_PERMISSIONS_NOTE}</span>
            </Hint>
            {openPermissions && (
              <Button size="small" variant="ghost" type="button" onClick={openPermissions}>
                Settings → Permissions
              </Button>
            )}
          </p>
        </section>
      )}
    </div>
  )
}

/** "Read from Claude Code: 3 lines about you, 5 rules and 2 projects (added to Projects)." */
export function readText(result: CarryOver) {
  if (result.unparsed !== undefined) return 'Couldn’t find the headings from the prompt in this answer.'
  const count = (n: number, one: string, many: string) => (n ? [`${n} ${n === 1 ? one : many}`] : [])
  const parts = [
    ...count(result.about.length, 'line about you', 'lines about you'),
    ...count(result.rules.length, 'rule', 'rules'),
    ...count(result.permissions.length, 'permission', 'permissions'),
    ...count(result.projects.length, 'project, added to Projects', 'projects, added to Projects'),
  ]
  const from = result.from ? `Read from ${result.from}` : 'Read'
  if (!parts.length) return `${from}: nothing to bring over.`
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0]
  return `${from}: ${list}.`
}
