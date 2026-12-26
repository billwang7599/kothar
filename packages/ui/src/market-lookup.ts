// What an extension asks for, looked up before the question that installs it from outside the Marketplace's window (the
// moved-out notice, setup's suggestions): those know only its name and repo. Asked for only on the user's click; the
// Marketplace's own answer (marketplace.catalog) serves whoever waits.
import { type Asks, asksOf } from '@kothar/core/extension-asks'
import type { ClientMessage, CoreMessage } from '@kothar/core/shared'
import { forgetSent } from './market-sent.ts'

type Listed = Extract<CoreMessage, { type: 'marketplace.catalog' }>

/** One extension as the Marketplace offers it now: where it's from and what it asks for, or why it can't be read. */
export type Offer = { id: string; repo: string; asks: Asks } | { id: string; error: string }

let waiting: ((answer: Pick<Listed, 'entries' | 'error'>) => void)[] = []

/** Reads what the Marketplace offers now, and gives each of these extensions' offers, in order. */
export async function lookUpOffers(send: (m: ClientMessage) => void, ids: readonly string[]): Promise<Offer[]> {
  const { entries, error } = await new Promise<Pick<Listed, 'entries' | 'error'>>((resolve) => {
    waiting.push(resolve)
    if (waiting.length === 1) send({ type: 'marketplace.list' })
  })
  return ids.map((id): Offer => {
    const entry = entries?.find((e) => e.kind === 'extension' && e.id === id)
    if (entry?.latest) return { id, repo: entry.repo, asks: asksOf({ uses: entry.latest.uses ?? [], background: entry.latest.background }) }
    return { id, error: error ?? entry?.problem ?? 'The Marketplace doesn’t list it right now.' }
  })
}

/** The Marketplace's list, as it arrives; one read from disk is an older check, so it answers nobody. */
export function catalogAnswered(answer: Listed) {
  if (!answer.saved) answerAll(answer)
}

/** The connection dropped: no answer will come, nor to an update sent. */
export const dropLookUps = () => {
  forgetSent()
  answerAll({ error: 'Not connected to Kothar' })
}

function answerAll(answer: Pick<Listed, 'entries' | 'error'>) {
  const asked = waiting
  waiting = []
  for (const resolve of asked) resolve(answer)
}
