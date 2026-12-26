// The Activity for tools an extension calls through host.callTool (extension-host.ts). The user asked the agent for
// one thing ("read this page"), so the agent's call to an extension's tool reads as one step: every tool that call
// runs on the way (such as Browser's 5 or 6) folds under it as one event, emitted once the call ends, titled with what
// was asked and how many steps it took, a failure in the title too. A call made with no agent call of the extension's
// running (a hook, a timer) is its own event, as before. Inputs read as text: short fields one to a line, a long one
// (a page script) after them with its size, so a step's label never holds 18,000 characters.
import type { Extension } from '@kothar/extension-api'
import type { Activity } from './activity.ts'
import { messageOf } from './util.ts'

// A field longer than this, or on more than one line, goes after the short ones and shows only as its size in a label.
const SHORT_FIELD_CHARS = 120
const SUMMARY_CHARS = 80
// A step's own result, kept short: the call's whole result is the event's.
const STEP_RESULT_CHARS = 2_000

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
const chars = (n: number) => `${n.toLocaleString('en-US')} characters`
const textOf = (value: unknown) => (typeof value === 'string' ? value : (JSON.stringify(value) ?? String(value)))
const isLong = (text: string) => text.length > SHORT_FIELD_CHARS || text.includes('\n')
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

// The input in a line: short fields as key: value, long ones as their size, cut to max.
export function inputSummary(input: Record<string, unknown>, max = SUMMARY_CHARS): string {
  const parts = Object.entries(input).map(([key, value]) => {
    const text = textOf(value)
    return isLong(text) ? `${key} (${chars(text.length)})` : `${key}: ${text}`
  })
  return clip(parts.join(', '), max)
}

// The input whole, as text to read: short fields first, then each long one under its name and size, with its own line
// breaks (not JSON's \n), so a script reads as code.
export function readableInput(input: Record<string, unknown>): string {
  const short: string[] = []
  const long: string[] = []
  for (const [key, value] of Object.entries(input)) {
    const text = textOf(value)
    if (!isLong(text)) short.push(`${key}: ${text}`)
    else long.push(`${key} (${chars(text.length)}):\n${typeof value === 'object' && value !== null ? JSON.stringify(value, null, 2) : text}`)
  }
  return [...(short.length ? [short.join('\n')] : []), ...long].join('\n\n') || '(no input)'
}

type Step = { owner: string; name: string; input: Record<string, unknown>; result?: unknown; error?: string; done: boolean }
// The agent's calls to one extension's tools in one chat that run now, and the steps they took. Two at once (the agent
// ran two reads side by side) share one: which step was whose can't be told, so the event says it covers both.
// stop: tells the steps when nobody waits for any of its calls any more. over: the call has ended, or was stopped.
type Batch = { calls: { tool: string; input: Record<string, unknown>; result?: unknown; error?: string; over?: true }[]; open: number; steps: Step[]; stop: AbortController }

export function openToolSteps(activity: Activity) {
  const batches = new Map<string, Batch>()
  const keyOf = (extension: Extension, chatId: string) => `${extension.id}\0${chatId}`

  const emit = (extension: Extension, chatId: string, batch: Batch) => {
    if (!batch.steps.length) return
    activity.emit(chatId, () => {
      const [first] = batch.calls
      const owners = [...new Set(batch.steps.map((step) => step.owner))]
      const failed = batch.steps.filter((step) => step.error !== undefined)
      const asked = batch.calls.length === 1 ? `${first!.tool} · ${inputSummary(first!.input)}` : `${first!.tool} and ${plural(batch.calls.length - 1, 'other call')}`
      const took = `${plural(batch.steps.length, `${owners.join(' and ')} step`)}${failed.length ? `, ${failed.length} failed` : ''}`
      const results = batch.calls.filter((call) => call.result !== undefined)
      const errors = batch.calls.filter((call) => call.error !== undefined)
      return {
        kind: 'tool',
        by: extension,
        title: `${asked} · ${took}`,
        ...(failed.length && { detail: failed.map((step) => `Step ${batch.steps.indexOf(step) + 1}, ${step.name}, failed: ${step.error}`).join('\n') }),
        sections: batch.steps.map((step, i) => ({
          label: `${i + 1}. ${step.name} · ${inputSummary(step.input, 60) || 'no input'}${step.error !== undefined ? ' · failed' : step.done ? '' : ' · still running'}`,
          text: [
            readableInput(step.input),
            step.error !== undefined ? `Failed: ${step.error}` : step.done ? `Result:\n${clip(textOf(step.result ?? ''), STEP_RESULT_CHARS)}` : `It was still running when ${first!.tool} returned.`,
          ].join('\n\n'),
        })),
        ...(results.length && { result: results.map((call) => textOf(call.result)).join('\n\n') }),
        ...(errors.length && { error: errors.map((call) => call.error).join('\n') }),
      }
    })
  }

  return {
    // Runs the agent's call to one of the extension's own tools, gathering what it calls through host.callTool.
    // signal: the call's own (ExtensionTool.run); its steps stop with it.
    async run<T>(extension: Extension, chatId: string, tool: string, input: Record<string, unknown>, go: () => T | Promise<T>, signal?: AbortSignal): Promise<T> {
      const key = keyOf(extension, chatId)
      const batch = batches.get(key) ?? { calls: [], open: 0, steps: [], stop: new AbortController() }
      batches.set(key, batch)
      const call: Batch['calls'][number] = { tool, input }
      batch.calls.push(call)
      batch.open++
      // The calls before it were all stopped, but not this one: its steps run.
      if (batch.stop.signal.aborted) batch.stop = new AbortController()
      const stopped = () => {
        call.over = true
        if (batch.calls.every((one) => one.over)) batch.stop.abort(signal!.reason)
      }
      if (signal?.aborted) stopped()
      else signal?.addEventListener('abort', stopped, { once: true })
      try {
        const result = await go()
        call.result = result
        return result
      } catch (error) {
        call.error = messageOf(error)
        throw error
      } finally {
        call.over = true
        signal?.removeEventListener('abort', stopped)
        if (--batch.open === 0) {
          batches.delete(key)
          emit(extension, chatId, batch)
        }
      }
    },
    // A tool the extension calls through host.callTool: undefined when no agent call of its own runs in the chat, so
    // the caller records it alone. A step that ends after its batch went out changes nothing.
    step(extension: Extension, chatId: string, owner: Extension, name: string, input: Record<string, unknown>) {
      const batch = batches.get(keyOf(extension, chatId))
      if (!batch) return undefined
      const step: Step = { owner: owner.name, name, input, done: false }
      batch.steps.push(step)
      return {
        signal: batch.stop.signal,
        done(outcome: { result?: unknown; error?: unknown }) {
          step.done = true
          if ('error' in outcome) step.error = messageOf(outcome.error)
          else step.result = outcome.result
        },
      }
    },
  }
}
