// What every Settings page gets, and how the dialog lists its pages.
import type { ReactNode } from 'react'
import type {
  ClientMessage,
  ContextItem,
  EngineAccounts,
  EngineInfo,
  EngineToolsSettings,
  ExtensionInfo,
  MemorySettings,
  ModelLists,
  RestartState,
  PromptInfo,
  WorkersSettings,
  WorkFolder,
} from '@kothar/core/shared'
import type { Market } from '../market-rows.ts'
import type { MarketItem } from '../market-item.tsx'
import type { MutedUpdates, Pending } from '../market-updates.tsx'
import type { ChatView } from '../state.ts'

export type PageProps = {
  engines: EngineInfo[]
  accounts: EngineAccounts[]
  extensions: ExtensionInfo[]
  modelLists: ModelLists
  // Which model writes memory summaries; absent until the core's snapshot arrives.
  memory?: MemorySettings
  // Settings → Workers; absent until the core's snapshot arrives.
  workers?: WorkersSettings
  // Settings → Engines → Tools; absent until the core's snapshot arrives (or from an older core).
  engineTools?: EngineToolsSettings
  // Kothar's own prompts (Settings → Prompts); absent until the core's snapshot arrives.
  corePrompts?: PromptInfo[]
  workFolder: WorkFolder
  chooseWorkFolder: () => void
  // Closes Settings and reopens the setup screen (setup-screen.tsx) on Pick your AI.
  openSetup?: () => void
  connected: boolean
  send: (m: ClientMessage) => void
  // Installed themes and the marketplace's catalog.
  market?: Market
  // The updates sent from Settings and not yet answered: kept by the dialog, so leaving the page and coming back shows them.
  updating?: Pending
  // What's installed that has a newer version, from the last check, and the versions the user said Not now to.
  updates?: MarketItem[]
  mutedUpdates?: MutedUpdates
  // The desktop app's folder picker, for Install from folder.
  pickFolder?: (title?: string) => Promise<string | null>
  // The master switch for community extensions, what waits for a restart, and how many chats a restart would stop.
  communityExtensions?: boolean
  // The Marketplace's switch; absent, on.
  marketplace?: boolean
  restart?: RestartState
  running?: number
  // Every chat, for what turning an engine off would affect.
  chats?: ChatView[]
  // Opens the Marketplace window over Settings, on one kind's tab if given (such as Skills), else All.
  openMarketplace?: (kind?: 'tool' | 'skill') => void
  // The global AGENTS.md (About you and your rules), from Kothar's snapshot; absent until it's connected.
  aboutYou?: ContextItem
  // Instruction files linked from other apps by Import from your setup, every chat gets them; from the open chat's
  // context items.
  linked?: ContextItem[]
  /** Another Settings page, as in a kothar:settings/<page>#<anchor> link. */
  openPage?: (page: string) => void
}

export const NO_RESTART: RestartState = { changes: [], canRestart: false }

export type Page = {
  id: string
  title: string
  intro?: string
  body: (props: PageProps) => ReactNode
  /** An installed community extension's page: its row under Installed shows its icon, and is muted while it's off. */
  extension?: ExtensionInfo
  /** A part of Kothar's page of its own (OWN_PAGES), shown only while this Kothar has the part. */
  part?: boolean
}
