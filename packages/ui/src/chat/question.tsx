// A question an agent asks, answered by picking options (or typing Other) and Submit.
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Button, Hint } from '../controls.tsx'
import type { Item } from '../state.ts'
import { jumpHint, unansweredWords, type PromptProps } from './permission.tsx'
import { useBindings } from '../shortcuts.ts'
import { CARD_CLASS, CARD_FOCUS, handOnFrom, takeHandOn, WAITING_CARD } from './waiting-card.ts'
import { cardAnswered } from './view-owner.ts'
import { MUTED_ROW } from '../shared-classes.ts'
import { Text } from '../text-row.tsx'
import { BY_FINGER } from '../layout.ts'

type QuestionItem = Extract<Item, { kind: 'question' }>

function ChoiceMark({ multi, on }: { multi: boolean; on: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`mt-2 grid size-14 shrink-0 place-items-center border transition-colors ${multi ? 'rounded-sm' : 'rounded-full'} ${on ? 'border-accent bg-accent text-on-accent' : 'border-muted bg-panel shadow-sunken'}`}
    >
      {on &&
        (multi ? (
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor">
            <path d="M2 5.2 4.2 7.4 8 3" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        ) : (
          <span className="size-6 rounded-full bg-current" />
        ))}
    </span>
  )
}

type Answers = { shown: number; picked: string[][]; typed: (string | undefined)[] }
/**
 * What the user picked and typed on a card but hasn't sent, so leaving its chat or the Inbox loses none of it. By the
 * question too: an engine may start its request ids again each session.
 */
const unsent = new Map<string, Answers>()

export function QuestionCard({ item, chat, connected, send, space, select, fromWorker }: { item: QuestionItem } & Omit<PromptProps, 'permission'>) {
  const { questions } = item
  const kept = JSON.stringify([chat.id, item.requestId, questions])
  // typed: undefined while Other isn't chosen; the text typed once it is.
  const [{ shown, picked, typed }, setAnswers] = useState<Answers>(
    () => unsent.get(kept) ?? { shown: 0, picked: questions.map(() => []), typed: questions.map(() => undefined) },
  )
  const change = (to: Partial<Answers>) => {
    const next = { shown, picked, typed, ...to }
    unsent.set(kept, next)
    setAnswers(next)
  }
  const setShown = (to: number) => change({ shown: to })
  const [sent, setSent] = useState(false)
  if (sent && !connected) setSent(false)
  const cardRef = useRef<HTMLDivElement>(null)
  // As a permission card (permission.tsx): set once this window answers, so focus goes on to the next card or the message
  // box as its buttons leave; and a question that comes just after such an answer takes it.
  const handsOn = useRef(false)
  const buttonsRow = useCallback((row: HTMLDivElement | null) => {
    const card = row?.closest<HTMLElement>('[data-request]')
    if (card) takeHandOn(card)
    return () => {
      if (card && handsOn.current) handOnFrom(card)
    }
  }, [])
  const waiting = chat.status === 'waiting'
  // A worker's question is answered in its space; its own view only points there, as its permission cards do.
  const asking = waiting && !space
  const live = asking && connected && !sent
  const question = questions[shown]!
  const otherAt = question.options.length
  const answerOf = (i: number) => {
    const other = typed[i]?.trim()
    const labels = questions[i]!.options.flatMap((o) => (picked[i]!.includes(o.label) ? [o.label] : []))
    return other ? [...labels, other] : labels
  }
  const firstOpen = questions.findIndex((_, i) => answerOf(i).length === 0)
  // Before the last question the main button is Next; on the last it's Submit.
  const last = shown === questions.length - 1
  const answered = answerOf(shown).length > 0
  const questionId = useId()
  const pickId = useId()
  const jump = jumpHint(useBindings().waitingCard)
  const canGoOn = live && answered

  const choose = (n: number) => {
    const mine = picked[shown]!
    if (n === otherAt) {
      return change({
        typed: typed.with(shown, typed[shown] === undefined ? '' : undefined),
        ...(!question.multiSelect && { picked: picked.with(shown, []) }),
      })
    }
    const { label } = question.options[n]!
    if (question.multiSelect) {
      return change({ picked: picked.with(shown, mine.includes(label) ? mine.filter((l) => l !== label) : [...mine, label]) })
    }
    change({
      picked: picked.with(shown, [label]),
      typed: typed.with(shown, undefined),
      ...(shown + 1 < questions.length && { shown: shown + 1 }),
    })
  }
  const next = () => {
    if (canGoOn && !last) setShown(shown + 1)
  }
  // Submit with an earlier question still open shows that question instead.
  const submit = () => {
    if (!canGoOn) return
    if (firstOpen >= 0) return setShown(firstOpen)
    respond(Object.fromEntries(questions.map((q, i) => [q.question, answerOf(i)])))
  }
  const respond = (answers?: Record<string, string[]>) => {
    handsOn.current = true
    cardAnswered(cardRef.current)
    setSent(true)
    unsent.delete(kept)
    send({ type: 'question.respond', chatId: chat.id, requestId: item.requestId, ...(answers && { answers }) })
  }

  useEffect(() => {
    if (!live) return
    // Keys count while nothing else has focus, so the card answers without being clicked first.
    const onKey = (e: KeyboardEvent) => {
      const card = cardRef.current
      const focus = document.activeElement
      if (!card || e.defaultPrevented || e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return
      if (focus && focus !== document.body && !card.contains(focus)) return
      const typing = e.target instanceof HTMLInputElement
      if (e.key === 'Enter') {
        if (!typing && e.target instanceof Element && e.target.closest('[data-action]')) return
        e.preventDefault()
        return last ? submit() : next()
      }
      if (typing) return
      const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0
      if (step && questions[shown + step]) {
        e.preventDefault()
        return setShown(shown + step)
      }
      if (!/^[1-9]$/.test(e.key) || Number(e.key) > otherAt + 1) return
      e.preventDefault()
      choose(Number(e.key) - 1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const choices = [...question.options, { label: 'Other…', description: '' }]
  return (
    <div
      ref={cardRef}
      role="group"
      aria-labelledby={questionId}
      tabIndex={-1}
      data-question
      data-chat={chat.id}
      data-request={item.requestId}
      {...(live && { [WAITING_CARD]: '' })}
      // A word longer than the card breaks at its edge; every other wraps whole.
      className={`wrap-break-word ${CARD_CLASS}`}
    >
      {questions.length > 1 && (
        <div role="tablist" aria-label="Questions" className="-mx-6 -mt-2 flex flex-wrap gap-2">
          {questions.map((q, i) => (
            <button
              key={i}
              type="button"
              role="tab"
              aria-selected={i === shown}
              aria-label={answerOf(i).length > 0 ? `${q.header} (answered)` : undefined}
              className="flex max-w-full min-h-24 items-center gap-4 rounded px-6 py-2 text-left text-sm font-semibold text-muted transition-[background-color,color] hover:bg-hover hover:text-text aria-selected:bg-hover aria-selected:text-text"
              onClick={() => setShown(i)}
            >
              {answerOf(i).length > 0 && (
                <span className="text-green" aria-hidden="true">
                  ✓
                </span>
              )}
              <Text kind="name">{q.header}</Text>
            </button>
          ))}
        </div>
      )}
      <div className="flex flex-col gap-2">
        <div id={questionId} className="text-body leading-[1.5]">
          {fromWorker && (
            <>
              Subagent <strong>{chat.name}</strong>:{' '}
            </>
          )}
          {question.question}
        </div>
        <div id={pickId} className="text-sm text-muted" data-pick>
          {question.multiSelect ? 'Pick one or more' : 'Pick one'}
        </div>
      </div>
      <div
        role={question.multiSelect ? 'group' : 'radiogroup'}
        aria-label={question.header}
        aria-describedby={pickId}
        className="flex flex-col overflow-hidden rounded border bg-bg"
      >
        {choices.map((choice, n) => {
          const other = n === otherAt
          const on = other ? typed[shown] !== undefined : picked[shown]!.includes(choice.label)
          return (
            <button
              key={n}
              type="button"
              role={question.multiSelect ? 'checkbox' : 'radio'}
              aria-checked={on}
              aria-keyshortcuts={String(n + 1)}
              data-label={other ? 'Other' : choice.label}
              disabled={!live}
              {...(n === 0 && live && !canGoOn && { [CARD_FOCUS]: '' })}
              className="flex w-full items-start gap-10 border-t px-10 py-8 text-left transition-colors first:border-t-0 focus-visible:-outline-offset-2 enabled:hover:bg-raised aria-checked:bg-accent/8 disabled:text-muted"
              onClick={() => choose(n)}
            >
              <ChoiceMark multi={question.multiSelect} on={on} />
              <span className="flex min-w-0 flex-1 flex-col gap-1 leading-[1.4]">
                <strong className={`font-semibold ${other && !on ? 'text-muted' : ''}`}>{choice.label}</strong>
                {choice.description && <span className="text-sm text-muted">{choice.description}</span>}
              </span>
              {/* Its number key; a touch screen has no keys to press, so none shows there. */}
              {!BY_FINGER && <kbd aria-hidden="true" className="mt-1 shrink-0 rounded-sm border px-4 font-mono text-xs leading-[1.5] text-faint">{n + 1}</kbd>}
            </button>
          )
        })}
        {typed[shown] !== undefined && (
          <div className="border-t px-10 py-8">
            <input
              key={shown}
              autoFocus
              aria-label="Other answer"
              placeholder="Your answer"
              className="w-full"
              value={typed[shown]}
              disabled={!live}
              onChange={(e) => change({ typed: typed.with(shown, e.target.value) })}
            />
          </div>
        )}
      </div>
      {asking ? (
        <div className="flex items-center gap-8" ref={buttonsRow}>
          {shown > 0 && (
            <Hint text="Previous question · ←">
              <Button variant="ghost" data-action disabled={!live} onClick={() => setShown(shown - 1)}>
                Back
              </Button>
            </Hint>
          )}
          <Hint
            text={`${last ? 'Enter to submit' : 'Enter for the next question'} · 1–${otherAt + 1} to pick${questions.length > 1 ? ' · ←→ switch questions' : ''}${jump ? ` · ${jump}` : ''}`}
          >
            <span className="flex">
              <Button
                variant="primary"
                data-action
                className="disabled:pointer-events-none"
                disabled={!canGoOn}
                {...(canGoOn && { [CARD_FOCUS]: '' })}
                onClick={last ? submit : next}
              >
                {last ? 'Submit' : 'Next'}
              </Button>
            </span>
          </Hint>
          <Button variant="ghost" data-action disabled={!connected || sent} onClick={() => respond()}>
            Skip
          </Button>
        </div>
      ) : space && waiting ? (
        <div className={MUTED_ROW} data-waiting-in={space.id}>
          <span className="flex-1">Waiting for an answer in {space.name}</span>
          {select && (
            <Button size="small" onClick={() => select(space.id)}>
              Go to {space.name}
            </Button>
          )}
        </div>
      ) : (
        <div className="text-sm text-muted">{unansweredWords(chat.status, 'an answer')}</div>
      )}
    </div>
  )
}
