import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isUnread, readSavedJson } from './damaged-file.ts'
import { openLocalServer, type LocalServer } from './local-server.ts'
import { headlessMachine } from './machine.ts'
import { writeFileLater } from './safe-save.ts'
import { accountName } from './shared.ts'
import { isRecord, messageOf, readSaved, writeFileAtomic } from './util.ts'
import type { Account, AccountChoice, AccountStatus, AccountLimits, AccountWindow, UsageWindow, Adapter, CoreMessage, EngineAccounts, LocalModels, LoginFlow, Machine } from './shared.ts'

const DEFAULT_ID = 'default'
const LIMITS_FILE = 'usage.json'

const WINDOW_KINDS = new Set<UsageWindow['kind']>(['short', 'weekly', 'weeklyOpus', 'weeklySonnet', 'weeklyModel', 'spend'])

/**
 * A saved window whose percent may not be its own: 0.6.1 and before kept an old percent when the engine then said only
 * how close the limit was ("3%" beside a fresh "warning"). Those files don't date each window, and only a window that's
 * all used came with both a percent and a status.
 */
const isMixed = (w: AccountWindow) => !w.at && w.usedFraction !== undefined && w.status !== undefined && !(w.status === 'reached' && w.usedFraction >= 1)

/**
 * Saved windows, with only what still can be stood behind. One with its own time is kept as it is. In a file from before
 * windows had one, a mixed window keeps its status alone, and where a status came separately from the percents, a percent
 * with none beside it could be from any day, so it's left out: the engine says it again with its next reply.
 */
const trusted = (windows: AccountWindow[], at: string): AccountWindow[] => {
  const separately = windows.some((w) => !w.at && w.status !== undefined && (w.usedFraction === undefined || isMixed(w)))
  return windows.flatMap((w) => {
    if (w.at) return [w]
    if (separately && w.usedFraction !== undefined && w.status === undefined) return []
    const { usedFraction, ...said } = w
    return [{ ...said, ...(usedFraction !== undefined && !isMixed(w) && { usedFraction }), at }]
  })
}

// A saved usage.json, kept to what it should hold. A damaged one is moved aside without a word: the engine says where
// the limits stand again with its next reply.
const readLimits = (file: string): AccountLimits | undefined => {
  const saved = readSavedJson(file, (value) => (isRecord(value) && typeof value.at === 'string' && Array.isArray(value.windows) ? { at: value.at, windows: value.windows } : undefined))
  if (saved.is !== 'read') return undefined
  const windows = trusted(saved.value.windows.filter((w: any) => WINDOW_KINDS.has(w?.kind)), saved.value.at)
  return windows.length ? { windows, at: saved.value.at } : undefined
}

// Which window a report is about: its kind, and for a weekly cap on another model, which model (its label).
const windowKey = (w: UsageWindow) => (w.kind === 'weeklyModel' ? `${w.kind}:${w.label ?? ''}` : w.kind)

// The reported windows, one for a model the engine didn't name taken as the only named one there is: Claude Code's
// sessions report that limit without the model, and its /usage with it.
const named = (old: readonly AccountWindow[], fresh: readonly UsageWindow[]) => {
  const models = old.filter((w) => w.kind === 'weeklyModel' && w.label)
  const label = models.length === 1 ? models[0]!.label : undefined
  return label ? fresh.map((w) => (w.kind === 'weeklyModel' && !w.label ? { ...w, label } : w)) : fresh
}

/**
 * The windows an engine just reported (at), each in place of the one it's about; the others stay as they were, with
 * their own times. A report replaces the whole window, so its percent is never older than its status: one that says only
 * "close" leaves no percent, as the one from before may be what it contradicts (3% used, then a warning at 92%).
 *
 * Reports come in the order the engine makes them, whichever chat they're from, so the last one is the newest, except:
 * - one about a period that's already over never replaces one about a later period.
 * - an answer the user asked for (asked: when) never replaces a percent reported while it was being fetched.
 * A lower percent for the same period is taken: a limit reset or a bigger plan lowers it, and refusing it would leave
 * the old number up until the period ends.
 */
export function mergeWindows(old: readonly AccountWindow[], reported: readonly UsageWindow[], at: string, asked = at): AccountWindow[] {
  const before = new Map(old.map((w) => [windowKey(w), w]))
  const fresh = named(old, reported).filter((w) => {
    const was = before.get(windowKey(w))
    if (!was) return true
    const over = !!w.resetsAt && !!was.resetsAt && Date.parse(w.resetsAt) <= Date.parse(at) && Date.parse(was.resetsAt) > Date.parse(w.resetsAt)
    const overtaken = was.usedFraction !== undefined && !!was.at && was.at > asked && was.at <= at
    return !over && !overtaken
  })
  const keys = new Set(fresh.map(windowKey))
  // Once a model's own limit is named, the unnamed one is that one.
  if (fresh.some((w) => w.kind === 'weeklyModel')) keys.add(windowKey({ kind: 'weeklyModel' }))
  return [...old.filter((w) => !keys.has(windowKey(w))), ...fresh.map((w) => ({ ...w, at }))]
}

// Engines repeat themselves within a turn; the same windows again this soon change nothing anyone sees.
const REPEAT_MS = 60_000

/** Whether a report only repeats what's known, from moments ago. */
function isRepeat(old: readonly AccountWindow[], next: readonly AccountWindow[]) {
  const before = new Map(old.map((w) => [windowKey(w), w]))
  return (
    old.length === next.length &&
    next.every((w) => {
      const was = before.get(windowKey(w))
      const since = Date.parse(w.at ?? '') - Date.parse(was?.at ?? '')
      const same = was?.usedFraction === w.usedFraction && was?.status === w.status && was?.resetsAt === w.resetsAt && was?.label === w.label
      return w === was || (same && since >= 0 && since < REPEAT_MS)
    })
  )
}

// What a saved account keeps in <engine>.json. Accounts once had names of their own (an alias such as "Work"); a name
// saved before is dropped on load and gone from the file the next time it's written, while the account, its folder and
// its login stay as they were.
const savedAccount = ({ id, kind, label, plan, provider }: Account): Account => ({
  id,
  kind,
  ...(label !== undefined && { label }),
  ...(plan !== undefined && { plan }),
  ...(provider !== undefined && { provider }),
})

type Engine = {
  adapter: Adapter & { accounts: NonNullable<Adapter['accounts']> }
  state: EngineAccounts
  // dir: the folder the sign-in writes to, removed if it fails; none when signing an account in again, as its folder
  // is kept whatever happens.
  login?: { flow?: LoginFlow; dir?: string }
  // The local model server added for it, on engines that run local models (Adapter.localModels).
  local?: LocalServer
}

export function openAccounts(options: {
  garage: string
  adapters: Adapter[]
  machine: Machine
  broadcast: (message: CoreMessage) => void
  isBusy: (engine: string) => boolean
  // The engine's local models changed, so its model list did.
  localModelsChanged?: (engine: string) => void
}) {
  const { garage, machine, broadcast, isBusy } = options
  const root = join(garage, 'accounts')
  const savedFile = (engine: string) => join(root, `${engine}.json`)
  const dirOf = (engine: string, id: string) => join(root, engine, id)
  const keyFile = (dir: string) => join(dir, 'api-key')
  const engines = new Map<string, Engine>()

  for (const adapter of options.adapters) {
    if (!adapter.accounts) continue
    const file = savedFile(adapter.id)
    // One that won't parse stops the core with an error naming it, left as it is (readSaved): with defaults the next
    // save would write over the accounts the user added.
    const saved = existsSync(file) ? readSaved(file, `with only ${adapter.name ?? adapter.id}'s default account`) : { active: DEFAULT_ID, accounts: [] }
    const listed: Account[] = [{ id: DEFAULT_ID, kind: 'login' }, ...(Array.isArray(saved.accounts) ? (saved.accounts as Account[]) : []).map(savedAccount)]
    const expired = new Set<string>(Array.isArray(saved.expired) ? saved.expired : [])
    const accounts = listed.map((account) => {
      const limits = readLimits(join(dirOf(adapter.id, account.id), LIMITS_FILE))
      const signedOut = expired.has(account.id) && { expired: true as const, signedIn: false }
      // An account added in Kothar was signed in then, and an engine that's off isn't asked: it reads so until it is.
      const added = account.id !== DEFAULT_ID && { signedIn: true }
      return { ...account, ...added, ...(limits && { limits }), ...signedOut }
    })
    const active = accounts.some((a) => a.id === saved.active) ? saved.active : DEFAULT_ID
    const keysOnly = !adapter.accounts.login && { keysOnly: true as const }
    const localSignIn = adapter.accounts.localSignIn && { localSignIn: true as const }
    const state = { engine: adapter.id, active, apiKeys: adapter.accounts.apiKeys === true, ...keysOnly, ...localSignIn, accounts }
    const engine: Engine = { adapter: { ...adapter, accounts: adapter.accounts }, state }
    if (adapter.localModels) {
      const changed = (local: EngineAccounts['local'], models: boolean) => {
        update(engine, { local })
        if (models) options.localModelsChanged?.(adapter.id)
      }
      engine.local = openLocalServer({ dir: join(root, adapter.id), machine, changed })
      engine.state = { ...state, local: engine.local.state() }
    }
    engines.set(adapter.id, engine)
  }

  const update = (engine: Engine, change: Partial<EngineAccounts>, persist = false) => {
    engine.state = { ...engine.state, ...change }
    if (persist) {
      mkdirSync(root, { recursive: true })
      const accounts = engine.state.accounts.filter((a) => a.id !== DEFAULT_ID).map(savedAccount)
      const expired = engine.state.accounts.filter((a) => a.expired).map((a) => a.id)
      const saved = { active: engine.state.active, accounts, ...(expired.length && { expired }) }
      writeFileAtomic(savedFile(engine.state.engine), JSON.stringify(saved, null, 2) + '\n')
    }
    broadcast({ type: 'accounts.updated', accounts: engine.state })
  }

  // Loaded once; a failed load tries again on the next refresh.
  const providersOf = async (engine: Engine) => {
    const load = engine.adapter.accounts.providers
    if (!load || engine.state.providers?.length) return undefined
    return load(machine).catch(() => undefined)
  }

  const engineFor = (id: string) => {
    const engine = engines.get(id)
    if (!engine) throw new Error(`Engine "${id}" has no accounts`)
    return engine
  }

  const localServerOf = (id: string) => {
    const { local, adapter } = engineFor(id)
    if (!local) throw new Error(`${adapter.name ?? id} doesn't run local models`)
    return local
  }

  const accountFor = (engine: Engine, id: string) => {
    const account = engine.state.accounts.find((a) => a.id === id)
    if (!account) throw new Error(`Unknown account "${id}"`)
    return account
  }

  // On engines that offer providers, the provider and method the user picked, checked against what the engine offers.
  const choiceOf = (engine: Engine, kind: Account['kind'], provider?: string, method?: string) => {
    if (!engine.adapter.accounts.providers) return undefined
    const offered = engine.state.providers
    if (!offered) throw new Error(`${engine.adapter.name ?? engine.state.engine}'s providers are still loading`)
    const found = offered.find((p) => p.id === provider)
    if (!found) throw new Error('Pick a provider')
    const ways = found.methods.filter((m) => m.kind === kind)
    const picked = method ? ways.find((m) => m.id === method) : ways.length === 1 ? ways[0] : undefined
    if (!picked) throw new Error(`Pick how to add the ${found.name} account`)
    return { provider: found.id, method: picked.id } satisfies AccountChoice
  }

  // The engine keeps the key itself, in the account's folder, rather than the core's api-key file.
  const keepsKeys = (engine: Engine) => engine.adapter.accounts.addApiKey !== undefined

  const checkIdle = (engine: Engine) => {
    if (isBusy(engine.state.engine)) throw new Error('Wait for the running turn to end before switching accounts')
  }

  // A new account's folder: account, account-2, … (api-key, api-key-2, … for keys); never one in use or left on disk.
  const newAccountDir = (engine: Engine, kind: Account['kind']) => {
    const base = kind === 'apiKey' ? 'api-key' : 'account'
    const engineDir = join(root, engine.state.engine)
    mkdirSync(engineDir, { recursive: true })
    const ids = [...engine.state.accounts.map((a) => a.id), ...readdirSync(engineDir)]
    const taken = new Set(ids.map((id) => id.toLowerCase()))
    let id = base
    for (let n = 2; taken.has(id); n++) id = `${base}-${n}`
    const dir = dirOf(engine.state.engine, id)
    mkdirSync(dir, { mode: 0o700 })
    return { id, dir }
  }

  const canSignIn = (engine: Engine) => {
    const engineName = engine.adapter.name ?? engine.state.engine
    if (!engine.adapter.accounts.login) throw new Error(`Kothar can't sign in to ${engineName}: add an API key instead`)
    if (engine.login?.flow) throw new Error('A sign-in is already running for this engine')
  }

  const login = (engine: Engine, provider?: string, method?: string, away = false) => {
    canSignIn(engine)
    const choice = choiceOf(engine, 'login', provider, method)
    if (engine.login) cancelLogin(engine)
    const { id, dir } = newAccountDir(engine, 'login')
    runLogin(engine, {}, away, dir, choice, (status) => {
      const account: Account = { id, kind: 'login', ...whoOf(status), signedIn: true, ...providerOf(choice) }
      update(engine, { accounts: [...engine.state.accounts, account], login: undefined }, true)
    })
  }

  // The same sign-in, into an account already saved (its login expired, say): its folder, id, name, settings and usage
  // history stay; only the login inside is replaced. The Default account signs in where the engine keeps its own.
  const signInAgain = (engine: Engine, id: string, away = false) => {
    const account = accountFor(engine, id)
    if (account.kind !== 'login') throw new Error(`${accountName(account)} is an API key: remove it and add the new key`)
    canSignIn(engine)
    const choice = account.provider ? againChoice(engine, account.provider) : undefined
    if (engine.login) cancelLogin(engine)
    const dir = id === DEFAULT_ID ? undefined : dirOf(engine.state.engine, id)
    if (dir) mkdirSync(dir, { recursive: true, mode: 0o700 })
    runLogin(engine, { accountId: id }, away, undefined, choice, (status) => {
      const signedIn = (a: Account): Account => {
        const { expired: _, note: __, ...rest } = a
        return { ...rest, signedIn: true, ...whoOf(status) }
      }
      update(engine, { accounts: engine.state.accounts.map((a) => (a.id === id ? signedIn(a) : a)), login: undefined }, true)
    }, dir)
  }

  // An account on a provider signs in again the first browser way that provider offers.
  const againChoice = (engine: Engine, provider: string): AccountChoice | undefined => {
    const way = engine.state.providers?.find((p) => p.id === provider)?.methods.find((m) => m.kind === 'login')
    return way && { provider, method: way.id }
  }

  // Runs the engine's sign-in and shows it in the login slot. owned: a new account's folder, removed if it fails;
  // into: where the engine signs in, when that's a folder kept either way (signing in again). away: asked for from a
  // paired device, so no one is at this computer's browser, as on a server.
  const runLogin = (
    engine: Engine,
    account: { accountId?: string },
    away: boolean,
    owned: string | undefined,
    choice: AccountChoice | undefined,
    done: (status: AccountStatus) => void,
    into: string | undefined = owned,
  ) => {
    const attempt: NonNullable<Engine['login']> = owned ? { dir: owned } : {}
    const on = away && !machine.headless ? headlessMachine(machine) : machine
    const slot: EngineAccounts['login'] = { ...account, ...(on.headless && { away: true }) }
    const current = () => engine.login === attempt && attempt.flow !== undefined
    const fail = (error: string) => {
      attempt.flow = undefined
      if (owned) rmSync(owned, { recursive: true, force: true })
      update(engine, { login: { ...slot, error } })
    }
    engine.login = attempt
    update(engine, { login: slot })
    attempt.flow = engine.adapter.accounts.login!(on, into, (event) => {
      if (!current()) return
      // Each link replaces the last one whole, so an old code never stays beside a new link, nor any code after an error.
      if (event.type === 'url') {
        const noCode = event.noCode && { noCode: true }
        const instructions = event.instructions && { instructions: event.instructions }
        const userCode = event.userCode && { userCode: event.userCode }
        return update(engine, { login: { ...slot, url: event.url, ...noCode, ...userCode, ...instructions } })
      }
      if (event.type === 'failed') return fail(event.error)
      void engine.adapter.accounts
        .status(machine, into)
        .catch(() => ({ signedIn: false }) as AccountStatus)
        .then((status) => {
          if (!current()) return
          if (!status.signedIn) return fail('The sign-in finished, but the account is not signed in')
          engine.login = undefined
          done(status)
        })
    }, choice)
  }

  const providerOf = (choice?: AccountChoice) => choice && { provider: choice.provider }
  // Who a sign-in says it is: the email (label) and the plan, when the engine says.
  const whoOf = (status: AccountStatus) => ({
    ...(status.label && { label: status.label }),
    ...(status.plan && { plan: status.plan }),
  })

  const addApiKey = (engine: Engine, rawKey: string, provider?: string, method?: string) => {
    const choice = choiceOf(engine, 'apiKey', provider, method)
    if (!engine.state.apiKeys && !choice) throw new Error(`${engine.adapter.name ?? engine.state.engine} doesn't take API keys`)
    const key = rawKey.trim()
    if (!key) throw new Error('Paste the API key')
    if (/\s/.test(key)) throw new Error('An API key has no spaces or line breaks')
    if (keepsKeys(engine)) return saveKeyWithEngine(engine, key, choice)
    const { id, dir } = newAccountDir(engine, 'apiKey')
    writeFileSync(keyFile(dir), key, { mode: 0o600 })
    const account: Account = { id, kind: 'apiKey', label: `API key ••••${key.slice(-4)}`, signedIn: true }
    update(engine, { accounts: [...engine.state.accounts, account] }, true)
  }

  // The engine writes the key into the account's folder (it may take a moment); the login slot shows it meanwhile.
  const saveKeyWithEngine = (engine: Engine, key: string, choice?: AccountChoice) => {
    if (engine.login?.flow) throw new Error('A sign-in is already running for this engine')
    if (engine.login) cancelLogin(engine)
    const { id, dir } = newAccountDir(engine, 'apiKey')
    const attempt: NonNullable<Engine['login']> = { dir, flow: { submitCode: () => {}, cancel: () => {} } }
    const current = () => engine.login === attempt
    engine.login = attempt
    update(engine, { login: { adding: true } })
    void engine.adapter.accounts.addApiKey!(machine, dir, key, choice)
      .then(() => engine.adapter.accounts.status(machine, dir))
      .then((status) => {
        if (!current()) return
        if (!status.signedIn) throw new Error('The key was saved, but the engine does not see it')
        engine.login = undefined
        const label = { label: status.label ?? `API key ••••${key.slice(-4)}` }
        const account: Account = { id, kind: 'apiKey', ...label, signedIn: true, ...providerOf(choice) }
        update(engine, { accounts: [...engine.state.accounts, account], login: undefined }, true)
      })
      .catch((error) => {
        if (!current()) return
        attempt.flow = undefined
        rmSync(dir, { recursive: true, force: true })
        const message = messageOf(error)
        update(engine, { login: { error: `Could not add the key: ${message}` } })
      })
  }

  const cancelLogin = (engine: Engine) => {
    const attempt = engine.login
    if (!attempt) return
    engine.login = undefined
    attempt.flow?.cancel()
    if (attempt.dir) rmSync(attempt.dir, { recursive: true, force: true })
    update(engine, { login: undefined })
  }

  const remove = (engine: Engine, id: string, reply: (message: CoreMessage) => void) => {
    if (id === DEFAULT_ID) throw new Error("The default account is the engine's own login and can't be removed here")
    const account = accountFor(engine, id)
    if (engine.state.active === id) checkIdle(engine)
    const dir = dirOf(engine.state.engine, id)
    const logout =
      account.kind === 'apiKey' && !keepsKeys(engine) ? Promise.resolve() : engine.adapter.accounts.logout(machine, dir)
    void logout
      .catch((error) => reply({ type: 'error', message: `Could not sign out of "${id}": ${error}` }))
      .finally(() => {
        rmSync(dir, { recursive: true, force: true })
        const active = engine.state.active === id ? DEFAULT_ID : engine.state.active
        update(engine, { active, accounts: engine.state.accounts.filter((a) => a.id !== id) }, true)
      })
  }

  // The engine said where an account's limits stand (usage.updated, or its answer to /usage, asked for at `asked`): kept
  // in the account's folder, and sent on at once, mid-turn too.
  const recordLimits = (engineId: string, id: string | undefined, reported: readonly UsageWindow[], at: string, asked?: string) => {
    const engine = engines.get(engineId)
    const account = engine?.state.accounts.find((a) => a.id === (id ?? engine.state.active))
    if (!engine || !account || !reported.length) return
    const known = account.limits?.windows ?? []
    const windows = mergeWindows(known, reported, at, asked)
    if (isRepeat(known, windows)) return
    const limits: AccountLimits = { windows, at }
    const dir = dirOf(engineId, account.id)
    const file = join(dir, LIMITS_FILE)
    const failed = (error: unknown) => console.error('Kothar could not save usage limits:', error)
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      // Not waiting for the disk: engines report during turns, and a report lost in a crash comes again.
      if (!isUnread(file)) writeFileLater(file, JSON.stringify(limits, null, 2) + '\n', { failed })
    } catch (error) {
      failed(error)
    }
    update(engine, { accounts: engine.state.accounts.map((a) => (a.id === account.id ? { ...a, limits } : a)) })
  }

  // A turn on the account failed for its login (TurnErrorKind auth): it reads as signed out until it's signed in again,
  // whatever the engine's own status says, since an expired login can still look signed in there. Never switches to
  // another account by itself.
  const markExpired = (engineId: string, id: string | undefined) => {
    const engine = engines.get(engineId)
    const account = engine?.state.accounts.find((a) => a.id === (id ?? engine.state.active))
    if (!engine || !account || account.kind !== 'login' || account.expired) return
    const expired = (a: Account): Account => ({ ...a, expired: true, signedIn: false })
    update(engine, { accounts: engine.state.accounts.map((a) => (a.id === account.id ? expired(a) : a)) }, true)
  }

  const activeAccountOf = (engine: string): { accountDir?: string; apiKey?: string } => {
    const state = engines.get(engine)?.state
    const account = state?.accounts.find((a) => a.id === state.active)
    if (!account || account.id === DEFAULT_ID) return {}
    const accountDir = dirOf(engine, account.id)
    if (account.kind !== 'apiKey' || keepsKeys(engines.get(engine)!)) return { accountDir }
    return { accountDir, apiKey: readFileSync(keyFile(accountDir), 'utf8') }
  }

  const localModelsOf = (engine: string) => engines.get(engine)?.local?.session()
  // How many times each engine's accounts were read again (refresh).
  const refreshes = new Map<string, number>()

  return {
    list: () => [...engines.values()].map((engine) => engine.state),
    recordLimits,
    markExpired,
    activeOf: (engine: string) => engines.get(engine)?.state.active,
    // What a session or call on the engine takes from here: the account in use, and the local server whichever that is, so
    // a local model runs on any of them.
    sessionFor(engine: string): { accountDir?: string; apiKey?: string; localModels?: LocalModels } {
      const localModels = localModelsOf(engine)
      return { ...activeAccountOf(engine), ...(localModels && { localModels }) }
    },
    localModelsOf,
    saveLocalModels: (engine: string, url: string, apiKey?: string) => localServerOf(engine).save(url, apiKey),
    removeLocalModels: (engine: string) => localServerOf(engine).remove(),
    /** Reads the accounts again: every engine's, or only those `which` picks. */
    async refresh(which: (engine: string) => boolean = () => true) {
      await Promise.all(
        [...engines.values()].filter(({ state }) => which(state.engine)).map(async (engine) => {
          const id = engine.state.engine
          const round = (refreshes.get(id) ?? 0) + 1
          refreshes.set(id, round)
          const before = new Map(engine.state.accounts.map((a) => [a.id, a.signedIn]))
          const statuses = new Map(
            await Promise.all(
              engine.state.accounts.map(async (account) => {
                const dir = account.id === DEFAULT_ID ? undefined : dirOf(engine.state.engine, account.id)
                if (account.kind === 'apiKey' && !keepsKeys(engine))
                  return [account.id, { signedIn: existsSync(keyFile(dir!)) } as AccountStatus] as const
                const status: AccountStatus = await engine.adapter.accounts.status(machine, dir).catch(() => ({ signedIn: false }))
                return [account.id, status] as const
              }),
            ),
          )
          const providers = await providersOf(engine)
          // An expired login stays signed out until it's signed in again, though its status may still say otherwise. A
          // sign-in that went through while its status was being read stands: coming back from the browser asks for both.
          const fresh = (a: Account) => {
            if (a.signedIn && !before.get(a.id)) return a
            const { note: _, ...rest } = a
            const status = statuses.get(a.id)
            return { ...rest, ...status, ...(a.expired && { signedIn: false, ...(status?.label && { label: status.label }) }) }
          }
          // Asked again since: that answer is newer, whichever comes first.
          const accounts = round === refreshes.get(id) && { accounts: engine.state.accounts.map(fresh) }
          update(engine, { ...accounts, ...(providers && { providers }) })
        }),
      )
    },
    login: (engine: string, provider?: string, method?: string, away?: boolean) => login(engineFor(engine), provider, method, away),
    submitCode(engine: string, code: string) {
      const flow = engineFor(engine).login?.flow
      if (!flow) throw new Error('No sign-in is waiting for a code')
      if (!code.trim()) throw new Error('Paste the code from the sign-in page')
      flow.submitCode(code)
    },
    addApiKey: (engine: string, key: string, provider?: string, method?: string) =>
      addApiKey(engineFor(engine), key, provider, method),
    signInAgain: (engine: string, id: string, away?: boolean) => signInAgain(engineFor(engine), id, away),
    cancelLogin: (engine: string) => cancelLogin(engineFor(engine)),
    // Any time, even mid-turn: each session reads the account as it starts (sessionFor), so turns already running keep
    // the one they started on and the next message uses the new one. Refusing while busy left the header's account
    // button dead whenever any chat on the engine was replying.
    use(engineId: string, id: string) {
      const engine = engineFor(engineId)
      accountFor(engine, id)
      if (engine.state.active === id) return
      update(engine, { active: id }, true)
    },
    remove: (engine: string, id: string, reply: (message: CoreMessage) => void) => remove(engineFor(engine), id, reply),
  }
}
