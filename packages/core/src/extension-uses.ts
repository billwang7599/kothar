// What an extension's hooks and host calls need listed in its manifest's uses, and refusing the calls it didn't list. What
// its main.mjs would do, read before it runs, is main-scan.ts; what the user said yes to is extension-asks.ts.
import type { Extension, ExtensionHost, ExtensionUse } from '@kothar/extension-api'
import { allowedBy } from './extension-asks.ts'
import { EXTENSION_USES, sortUses } from './shared.ts'

// What each Extension field needs listed in a community extension's manifest. The out-of-process protocol's hook
// table (@kothar/extension-api/protocol) must agree; extension-protocol.test.ts checks it.
export const FIELD_USES: [keyof Extension, ExtensionUse][] = [
  ['tools', 'tools'],
  ['toolsFor', 'tools'],
  ['mcpServers', 'mcpServers'],
  ['instructions', 'instructions'],
  ['prompts', 'instructions'],
  ['onTurnSent', 'readChats'],
  ['onActivity', 'readChats'],
  ['onUsage', 'readChats'],
  ['onPermissionRequested', 'permissions'],
  ['turnOptions', 'permissions'],
  ['transformMessage', 'transforms'],
  ['transformOutput', 'transforms'],
  ['onEvent', 'events'],
  ['onTurnStarted', 'events'],
  ['onTurnCompleted', 'events'],
  ['onStatusChanged', 'events'],
  ['onSessionEnded', 'events'],
  ['onChatCreated', 'events'],
  ['onChatRemoved', 'events'],
  ['onChatArchived', 'events'],
  ['onMessagesRemoved', 'events'],
  ['onSpaceRemoved', 'events'],
  ['onLimitReached', 'events'],
  ['watchesLimits', 'events'],
  ['panels', 'panels'],
  ['fileOpener', 'panels'],
  ['commands', 'commands'],
  ['statusLine', 'commands'],
  ['messageActions', 'commands'],
  ['messageDetails', 'panels'],
  ['noteViews', 'panels'],
  ['marketplace', 'panels'],
  ['composerToggles', 'commands'],
  ['settings', 'settings'],
  ['spaceSettings', 'settings'],
  ['migrateSettings', 'settings'],
  ['upgrades', 'settings'],
  ['settingsView', 'settings'],
  ['onSettingsChanged', 'settings'],
  ['chats', 'chats'],
  ['setup', 'setup'],
  ['memory', 'memory'],
  ['importSetup', 'settings'],
  ['findSetup', 'settings'],
  ['onStart', 'events'],
  ['onDependencyChanged', 'events'],
  ['onStop', 'events'],
  ['onWaitAction', 'panels'],
  ['processes', 'panels'],
  ['onProcessAction', 'panels'],
  ['onProcessesChanged', 'panels'],
]

// Core features whose tools a community extension may run through host.callTool only when its manifest also lists a
// use of their own, by the feature's extension id. Browser acts as the user in their signed-in Chrome, so the install
// confirm names it as its own tag rather than hiding it under "Agent tools".
export const TOOL_USES: Readonly<Record<string, ExtensionUse>> = { browser: 'browser' }

// What each host call needs listed. FREE_HOST_CALLS need nothing; any other call is refused. The out-of-process
// protocol's host table (@kothar/extension-api/protocol) must agree; extension-protocol.test.ts checks it.
export const HOST_USES: Partial<Record<keyof ExtensionHost, ExtensionUse>> = {
  chats: 'readChats',
  chat: 'readChats',
  read: 'readChats',
  space: 'readChats',
  reviewSubagent: 'reviewSubagents',
  messages: 'readChats',
  message: 'readChats',
  usage: 'readChats',
  spaceValues: 'settings',
  setSpaceValue: 'settings',
  reaches: 'readChats',
  reachable: 'readChats',
  chatStorage: 'chatFiles',
  everyChatStorage: 'chatFiles',
  home: 'files',
  complete: 'models',
  send: 'sendMessages',
  report: 'sendMessages',
  createChat: 'sendMessages',
  retry: 'sendMessages',
  continue: 'sendMessages',
  interrupt: 'sendMessages',
  accounts: 'accounts',
  useAccount: 'accounts',
  skipEngine: 'accounts',
  run: 'run',
  spawn: 'run',
  openTerminal: 'run',
  reveal: 'run',
  openInEditor: 'run',
  addContextFile: 'sendMessages',
  addInstruction: 'sendMessages',
  globalInstructions: 'memory',
  wait: 'panels',
  showPanel: 'panels',
  closePanel: 'panels',
  openChat: 'panels',
  endWait: 'panels',
  askUser: 'panels',
  processes: 'panels',
  processAction: 'panels',
  processesChanged: 'panels',
  callTool: 'tools',
  requestPermission: 'permissions',
  toggled: 'commands',
  setToggle: 'commands',
}

// Host calls any extension may make: its own storage, notes and errors in chats, notifications, redrawing its panels,
// the clock.
export const FREE_HOST_CALLS: readonly (keyof ExtensionHost)[] = [
  'note',
  'changed',
  'error',
  'notify',
  'storage',
  'refresh',
  'now',
  'whenOnline',
  'prompt',
  'activity',
  'extensionEnabled',
  'provide',
  'use',
  'estimateTokens',
  'time',
]

// The Extension fields an extension sets, as uses. Empty lists count as unset.
export function usesOf(extension: Extension): ExtensionUse[] {
  const set = (value: unknown) => value !== undefined && !(Array.isArray(value) && value.length === 0)
  return sortUses(FIELD_USES.filter(([field]) => set(extension[field])).map(([, use]) => use))
}

// What an extension does that it didn't ask for, in plain words ("reads your chats and makes model calls on your
// accounts"), for a message that names the extension and says it needs an update.
export const doesUnasked = (uses: readonly ExtensionUse[]) => {
  // Only the first letter lowered, so names keep theirs (MCP, Chrome).
  const said = uses.map((use) => EXTENSION_USES[use][0]!.toLowerCase() + EXTENSION_USES[use].slice(1))
  return said.length > 1 ? `${said.slice(0, -1).join(', ')} and ${said.at(-1)}` : said[0]
}

// Why a host call was refused, in plain words first; the part in brackets is for the extension's author.
export const refusalOf = (name: string, call: string, use: ExtensionUse | undefined) =>
  use
    ? `${name} needs an update: it ${doesUnasked([use])} without asking to. Update it in Settings (host.${call} needs "${use}" in its manifest's uses)`
    : `${name} needs an update: it uses something Kothar doesn't offer extensions from the Marketplace yet (host.${call})`

// A host that refuses calls the extension's manifest didn't list, and any call Kothar hasn't given a use: a host call
// added later is closed to community extensions until it's listed in HOST_USES or FREE_HOST_CALLS. The refusal says, in
// plain words first, that the extension needs an update, since that's what the user (or the agent telling them) can act
// on; the part in brackets is for its author.
export function guardHost(host: ExtensionHost, extension: { name: string }, uses: readonly ExtensionUse[]): ExtensionHost {
  const guarded = {} as Record<string, unknown>
  const listed = allowedBy(uses)
  for (const call of Object.keys(host) as (keyof ExtensionHost)[]) {
    const use = HOST_USES[call]
    if (use ? listed(use) : FREE_HOST_CALLS.includes(call)) {
      guarded[call] = host[call]
      continue
    }
    const refuse = () => {
      throw new Error(refusalOf(extension.name, call, use))
    }
    // A value (host.home) refuses when it's read; a call when it's made.
    if (typeof host[call] === 'function') guarded[call] = refuse
    else Object.defineProperty(guarded, call, { get: refuse, enumerable: true })
  }
  return guarded as ExtensionHost
}
