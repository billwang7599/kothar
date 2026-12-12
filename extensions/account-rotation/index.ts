import type { Extension, ExtensionAccount, ExtensionHost } from '@kothar/extension-api'
import { adoptNames, engineName, readRotation, ringFor, rotationAction, rotationView } from './rotation.ts'

// Sent when the turn had already done some of the work, so the new account picks up instead of starting over.
export const CONTINUE_PROMPT =
  'Your previous turn stopped because the account hit its usage limit, and Kothar switched accounts. Check what ' +
  'you already finished (files, commands, replies above) and continue the task from where you left off. Don’t redo ' +
  'finished work.'

// Sent when the turn carries on on another engine, its own being used up.
export const MOVED_PROMPT =
  'Your previous turn stopped because its engine hit its usage limit, and Kothar moved this chat to another model. ' +
  'Check what you already finished (files, commands, replies above) and continue the task from where you left off. ' +
  'Don’t redo finished work.'

// One of this extension's prompts as the user left it in Settings (host.prompt), else its default, as with a host
// that has no prompts (a test's).
const promptOf = (host: { prompt?: (id: string) => string } | undefined, id: string, fallback: string) =>
  typeof host?.prompt === 'function' ? host.prompt(id) : fallback

// A switch's note shows in place of the limit's red line, outside the folded steps: the chat got past it. When nothing
// could switch, the limit's own line (with its reset time) stays, and the note beside it is a plain one.
const PAST_LIMIT = { replacesError: true }

// The setting that turns switching on: off, a limit stops the turn as it would without Kothar.
export const SWITCH = 'switch'

// How long an account counts as limited when its engine doesn't say when the limit resets.
export const UNKNOWN_RESET_MS = 60 * 60_000

// The provider in a model id of the form `provider/model`, when it's one a saved account signs in to. Engines whose ids
// don't have that form, or name a provider no account has, give none.
export function providerOf(model: string | undefined, accounts: ExtensionAccount[]) {
  const slash = model?.indexOf('/') ?? -1
  if (slash <= 0) return undefined
  const prefix = model!.slice(0, slash)
  return accounts.some((a) => a.provider === prefix) ? prefix : undefined
}

export function createAccountRotation(now = () => Date.now()): Extension {
  // `${engine}\n${account}` → when its limit lifts, in ms.
  const limitedUntil = new Map<string, number>()
  const keyOf = (engine: string, account: string) => `${engine}\n${account}`
  // The old "Accounts to rotate through" box's names, read once as settings migrate, saved as the rotation once the
  // extension has its storage.
  let typedNames = ''
  const adopt = (host: ExtensionHost) => {
    if (typedNames && adoptNames(host, typedNames)) typedNames = ''
  }

  return {
    // The id stays from when it only rotated accounts, so saved settings keep working.
    id: 'account-rotation',
    name: 'Usage limits',
    summary: 'What happens at a usage limit',
    docs: 'https://kothar.sh/docs/extensions/usage-limits/',
    description:
      'What happens when a turn hits its usage limit. With Switch automatically on, it carries on: on the engine’s ' +
      'next saved account, then on the next model in the chat’s list that runs on another engine. What hit its limit ' +
      'is skipped until it resets.',
    enabledByDefault: true,
    // Part of Kothar: always on, with no switch. Switching on its own is the setting below, off by default.
    alwaysOn: true,
    settings: [
      {
        key: SWITCH,
        type: 'boolean',
        label: 'Switch automatically',
        description: 'At a usage limit, carry on on the next account you picked below. Off, a turn that hits a limit stops.',
        default: false,
      },
      {
        key: 'nextModel',
        under: SWITCH,
        type: 'boolean',
        label: 'Then move to the next model in the list',
        description: 'Once every account on an engine is used up, until its limit resets (Settings → Engines → Models).',
        default: true,
      },
    ],
    prompts: [
      { id: 'continue', label: 'Sent to carry on after switching accounts', text: CONTINUE_PROMPT, where: 'message' },
      { id: 'moved', label: 'Sent to carry on after moving to another engine', text: MOVED_PROMPT, where: 'message' },
    ],
    settingsVersion: 2,
    migrateSettings(saved, from) {
      if (typeof saved.accounts === 'string') typedNames = saved.accounts
      const { accounts: _typed, ...rest } = saved
      // 2: the extension's own switch became Switch automatically, so whoever had it on keeps switching.
      if (from < 2 && saved.enabled === true && rest[SWITCH] === undefined) rest[SWITCH] = true
      return rest
    },
    onStart({ host }) {
      adopt(host)
    },
    settingsView: {
      render: ({ host }) => (adopt(host), rotationView(host)),
      onAction: (action, { host }) => (adopt(host), rotationAction(host, action)),
    },
    // Off, a limit is left to the engine as it would be without Kothar: the turn isn't stopped for it.
    watchesLimits: ({ values }) => values[SWITCH] === true,
    onLimitReached({ account: limitedId, ...limit }, { host, values }) {
      adopt(host)
      if (values[SWITCH] !== true) return
      const at = now()
      const resets = limit.resetsAt ? Date.parse(limit.resetsAt) : NaN
      const resetAt = Number.isFinite(resets) ? resets : at + UNKNOWN_RESET_MS
      const chatId = limit.chat.id
      // Every account is used up (or the engine keeps none): carry on on another engine in the chat's model list, if
      // the switch is on and one can run. False leaves the chat as it is, so the limit shows.
      const moveOn = (until: number) => {
        if (values.nextModel === false || typeof host.skipEngine !== 'function') return false
        host.skipEngine(limit.engine, new Date(until).toISOString())
        const chat = host.chat(chatId)
        const on = chat && (chat.runEngine ?? chat.engine)
        if (!chat || on === limit.engine) return false
        const to = `${engineName(on!)}${chat.model ? ` · ${chat.model}` : ''}`
        const moved = `${engineName(limit.engine)} hit its usage limit, moved to ${to} until ${host.time.ahead(until, at)}`
        if (!limit.output) {
          host.note(chatId, moved, PAST_LIMIT)
          host.retry(chatId)
        } else {
          host.note(chatId, `${moved} and continued`, PAST_LIMIT)
          host.continue(chatId, promptOf(host, 'moved', MOVED_PROMPT))
        }
        return true
      }
      const saved = host.accounts(limit.engine)
      if (!saved || limitedId === undefined) return void moveOn(resetAt)
      // Narrowed for the closures below.
      const account = limitedId
      limitedUntil.set(keyOf(limit.engine, account), resetAt)
      const until = (account: ExtensionAccount) => limitedUntil.get(keyOf(limit.engine, account.id)) ?? 0
      const free = (account: ExtensionAccount) => until(account) <= at
      const nameOf = (id: string) => saved.accounts.find((a) => a.id === id)?.name ?? id
      // On engines with providers, only an account of the same provider can run the chat's model. One whose provider
      // isn't known (the engine's own login) may hold any, so it stays a fallback for every provider. From such an
      // account the provider comes from the model the turn ran on; when that can't tell it, the ring keeps only other
      // accounts without one rather than guess: on engines without providers that's every account.
      const model = limit.model ?? host.chat(limit.chat.id)?.model
      const provider = saved.accounts.find((a) => a.id === account)?.provider ?? providerOf(model, saved.accounts)
      const runs = (a: ExtensionAccount) => a.id === account || !a.provider || a.provider === provider
      const ring = ringFor(saved.accounts, readRotation(host)[limit.engine]).filter(runs)

      // Another chat may have switched already; then this one follows.
      const active = ring.find((a) => a.id === saved.active)
      const from = ring.findIndex((a) => a.id === account)
      const next =
        active && active.id !== account && free(active)
          ? active
          : ring.map((_, i) => ring[(from + 1 + i) % ring.length]!).find((a) => a.id !== account && free(a))
      if (!next) {
        const others = ring.filter((a) => a.id !== account)
        const first = Math.min(...[account, ...others.map((a) => a.id)].map((id) => until({ id, name: id })))
        if (moveOn(first)) return
        const limited = `${nameOf(account)} hit its usage limit`
        if (!others.length) return host.note(chatId, `${limited}, and there's no other account to switch to`)
        return host.note(
          chatId,
          `Every account in the rotation has hit its usage limit. The first resets ${host.time.reset(first, at)}.`,
        )
      }
      if (next.id !== saved.active) host.useAccount(limit.engine, next.id)
      const switched = `${nameOf(account)} hit its usage limit, switched to ${next.name}`
      if (!limit.output) {
        host.note(chatId, switched, PAST_LIMIT)
        return host.retry(chatId)
      }
      host.note(chatId, `${switched} and continued`, PAST_LIMIT)
      host.continue(chatId, promptOf(host, 'continue', CONTINUE_PROMPT))
    },
  }
}

export default createAccountRotation()
