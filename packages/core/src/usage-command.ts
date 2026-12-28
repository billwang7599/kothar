// /usage: the user typed the usage command on its own, in a chat on any engine. Kothar runs the engine's own usage
// command straight on the chat's engine and account (Adapter.usage), with no turn, memory, instructions or MCP servers,
// and logs what it said as a usage.report entry, which the transcript draws as a card and memory leaves out. The limits
// it read update the account's (the top bar's meter). An engine with no usage command, or an account it has no limits
// for (an API key), gets a card that says so, with what the chat itself has used. It runs only when the user sends it:
// never on a timer or in the background.
import type { Chat } from './chat.ts'
import { accountName } from './shared.ts'
import type { Adapter, ChatEntry, CoreMessage, EngineAccounts, Machine, UsageTotals, UsageWindow } from './shared.ts'
import { messageOf } from './util.ts'

/** Whether a message is the usage command on its own: `/usage`, give or take spaces around it. */
const isUsageCommand = (text: unknown) => typeof text === 'string' && text.trim() === '/usage'

export type UsageCommandDeps = {
  machine: Machine
  adapterFor: (engine: string) => Adapter | undefined
  // The engine the chat's next message runs on.
  engineOf: (chat: Chat) => string
  accounts: {
    sessionFor: (engine: string) => { accountDir?: string; apiKey?: string }
    activeOf: (engine: string) => string | undefined
    list: () => EngineAccounts[]
    recordLimits: (engine: string, account: string | undefined, windows: readonly UsageWindow[], at: string, asked?: string) => void
  }
  makeWorkDir: (chat: Chat) => string
  // What the chat has used so far, as its engines reported it (usage.jsonl): for a card with no limits to show.
  usedIn: (chat: Chat) => UsageTotals | undefined
  append: (chat: Chat, entry: ChatEntry) => void
  broadcast: (message: CoreMessage) => void
  checkActive: (chat: Chat) => void
  now: () => Date
}

export function openUsageCommand(deps: UsageCommandDeps) {
  // The chats a /usage is being checked for, so typing it twice runs it once.
  const checking = new Set<string>()

  /**
   * Runs /usage for the chat when the message is that, and says so (true): the message then goes nowhere else, on
   * any engine. False sends it as any message.
   */
  const run = (chat: Chat, text: unknown, uploads: unknown): boolean => {
    if (!isUsageCommand(text) || (Array.isArray(uploads) && uploads.length)) return false
    const engine = deps.engineOf(chat)
    const adapter = deps.adapterFor(engine)
    deps.checkActive(chat)
    const chatId = chat.info.id
    if (checking.has(chatId)) return true
    checking.add(chatId)
    deps.broadcast({ type: 'chat.usageCheck', chatId, checking: true })
    const account = deps.accounts.activeOf(engine)
    const saved = deps.accounts.list().find((a) => a.engine === engine)?.accounts.find((a) => a.id === account)
    const who = { engine, ...(adapter?.name && { engineName: adapter.name }), ...(account && { account }), ...(saved && { accountName: accountName(saved) }) }
    const { accountDir, apiKey } = deps.accounts.sessionFor(engine)
    const usage = adapter?.usage?.bind(adapter)
    const said = Promise.resolve().then(() =>
      usage?.(deps.machine, { cwd: deps.makeWorkDir(chat), ...(accountDir && { accountDir }), ...(apiKey && { apiKey }) }),
    )
    const asked = deps.now().toISOString()
    void said
      .then(
        (report): ChatEntry => {
          const at = deps.now().toISOString()
          if (!report) {
            const totals = deps.usedIn(chat)
            const used = totals && (totals.turns || totals.calls || totals.costUsd) ? totals : undefined
            return { at, type: 'usage.report', ...who, noLimits: usage ? 'account' : 'engine', ...(used && { used }) }
          }
          const windows = report.limits.flatMap((limit) => (limit.window ? [limit.window] : []))
          if (windows.length) deps.accounts.recordLimits(engine, account, windows, at, asked)
          return { at, type: 'usage.report', ...who, report }
        },
        (error): ChatEntry => ({
          at: deps.now().toISOString(),
          type: 'usage.report',
          ...who,
          error: messageOf(error) || 'The engine said nothing',
        }),
      )
      .then((entry) => deps.append(chat, entry))
      .catch((error) => console.error('Kothar could not log /usage:', error))
      .finally(() => {
        checking.delete(chatId)
        deps.broadcast({ type: 'chat.usageCheck', chatId, checking: false })
      })
    return true
  }

  return { run, checking: (chatId: string) => checking.has(chatId) }
}
