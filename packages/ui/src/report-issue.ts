import type { EngineInfo } from '@kothar/core/shared'
import { engineName, type ChatView } from './state.ts'

/** Kothar's version, set at build time from packages/desktop/package.json (vite.config.ts); absent in tests. */
declare const __KOTHAR_VERSION__: string | undefined

export type IssueKind = 'bug' | 'feature'

/** What the issue form gets filled in with. Only these three, so nothing from the user's chats or Mac leaks. */
export type IssueFacts = { version?: string; macos?: string; engine?: string }

const NEW_ISSUE = 'https://github.com/billwang7599/kothar/issues/new'
const MAX_FIELD = 60

/** The GitHub issue form for a bug report or a feature request, with the facts in its fields of the same ids. */
export function issueUrl(kind: IssueKind, facts: IssueFacts) {
  const query = new URLSearchParams({ template: `${kind}.yml` })
  for (const field of ['version', 'macos', 'engine'] as const) {
    const value = facts[field]?.trim()
    if (value) query.set(field, value.slice(0, MAX_FIELD))
  }
  return `${NEW_ISSUE}?${query}`
}

/**
 * The engine to report: the chat's, else every engine that's on. An agent the user added is named only as "another
 * ACP agent", since its name is whatever they typed.
 */
export function reportedEngine(chat: ChatView | undefined, engines: EngineInfo[]) {
  const label = (engine: EngineInfo) => (engine.acp ? 'another ACP agent' : engineName(engine))
  const id = chat?.run?.engine ?? chat?.engine
  const own = engines.find((e) => e.id === id)
  if (own) return label(own)
  return [...new Set(engines.filter((e) => e.enabled).map(label))].join(', ') || undefined
}

type UaData = { getHighEntropyValues?: (hints: string[]) => Promise<{ platform?: string; platformVersion?: string }> }

/** The macOS version: the desktop app's, or in Chrome the one the browser reports; undefined off macOS or unknown. */
export async function macosVersion(): Promise<string | undefined> {
  if (window.kothar) return window.kothar.macosVersion
  const ua = (navigator as Navigator & { userAgentData?: UaData }).userAgentData
  const values = await ua?.getHighEntropyValues?.(['platformVersion']).catch(() => undefined)
  return values?.platform === 'macOS' ? values.platformVersion : undefined
}

export const kotharVersion = () => (typeof __KOTHAR_VERSION__ === 'string' ? __KOTHAR_VERSION__ : undefined)

/** Opens the issue form in the default browser (the desktop app hands new windows to it). */
export async function openIssue(kind: IssueKind, chat: ChatView | undefined, engines: EngineInfo[]) {
  const url = issueUrl(kind, { version: kotharVersion(), macos: await macosVersion(), engine: reportedEngine(chat, engines) })
  window.open(url, '_blank', 'noopener,noreferrer')
}
