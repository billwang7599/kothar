import { useEffect, useRef } from 'react'
import type { ExtensionAction, ExtensionView } from '@kothar/extension-api'
import { Hint } from './controls.tsx'
import { isMac } from './shortcuts.ts'

type BreadcrumbNode = Extract<ExtensionView, { type: 'breadcrumb' }>
type Act = (action: ExtensionAction) => void

// Whether a key press lands in something that takes typing: a text field, a box, an editor or a select.
function inField(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true
  return target instanceof HTMLInputElement && !['button', 'checkbox', 'radio', 'range', 'submit', 'reset', 'file', 'color'].includes(target.type)
}

/** Backspace, or ⌘↑ (Ctrl+↑ off a Mac), with no other modifier: one level up, as in Finder. Never Esc: in a popup Esc
 * closes it, at any depth, as every other popup does (PATTERNS.md checklist). */
export function goesUp(e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>, mac = isMac()) {
  if (e.altKey || e.shiftKey) return false
  if (e.key === 'Backspace') return !e.metaKey && !e.ctrlKey
  return e.key === 'ArrowUp' && (mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey)
}

// A folder path, top first, the last item where the view is now. In a popup, Backspace or ⌘↑ go up while the keyboard
// isn't in a field; Esc is always left to the popup, which closes. The window hears it first (capture), so ⌘↑ goes up
// here instead of to the previous space.
export function Breadcrumb({ node, act }: { node: BreadcrumbNode; act: Act }) {
  const nav = useRef<HTMLElement>(null)
  const up = node.up
  useEffect(() => {
    if (!up) return
    const onKey = (e: KeyboardEvent) => {
      const popup = nav.current?.closest('[role="dialog"]')
      if (!popup || e.defaultPrevented || e.isComposing || !goesUp(e)) return
      if (!(e.target instanceof Node) || !popup.contains(e.target) || inField(e.target)) return
      e.preventDefault()
      e.stopPropagation()
      act(up)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [up, act])
  const last = node.items.length - 1
  return (
    <nav ref={nav} aria-label={node.label} className="flex min-w-0 items-center gap-2 text-sm" data-breadcrumb>
      {up && (
        <Hint text={`Up a level (${isMac() ? '⌘↑' : 'Ctrl+↑'} or Backspace)`}>
          <button
            type="button"
            aria-label="Up a level"
            className="grid size-24 shrink-0 place-items-center rounded-sm text-muted hover:bg-raised hover:text-text"
            onClick={() => act(up)}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <path d="M10 3.5 5.5 8l4.5 4.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </Hint>
      )}
      <ol className="flex min-w-0 items-center gap-2">
        {node.items.map((item, i) => {
          const current = i === last
          const label = current ? (
            <span aria-current="page" className="block min-w-0 truncate px-4 font-semibold text-text">
              {item.label}
            </span>
          ) : item.action ? (
            <button
              type="button"
              className="block h-24 min-w-0 truncate rounded-sm px-4 text-muted hover:bg-raised hover:text-text"
              onClick={() => act(item.action!)}
            >
              {item.label}
            </button>
          ) : (
            <span className="block min-w-0 truncate px-4 text-muted">{item.label}</span>
          )
          return (
            <li key={i} className={`flex items-center gap-2 ${current ? 'min-w-0' : 'shrink-0'}`}>
              {item.hint ? <Hint text={item.hint}>{label}</Hint> : label}
              {!current && (
                <span aria-hidden="true" className="text-faint">
                  ›
                </span>
              )}
            </li>
          )
        })}
      </ol>
    </nav>
  )
}
