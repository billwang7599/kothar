// An engine's accounts in Settings, picked like a Wi-Fi network: every account is one row, its email over a grey line
// saying what it is ("Claude Max · your terminal login"). Clicking a row uses it, and a check marks the one in use.
// Remove sits out of sight in the row's ⋯ (on hover or keyboard focus) and on right-click. One "Add account…" row at
// the bottom signs in or takes an API key, with no name to type first: accounts are called by their email.
import { useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react'
import { ContextMenu, DropdownMenu } from 'radix-ui'
import { m } from 'motion/react'
import { Check, Plus } from 'lucide-react'
import type { Account, ClientMessage, EngineAccounts } from '@kothar/core/shared'
import { Button, confirm, ErrorText, Hint, MOTION, Select, useEscCancels } from '../controls.tsx'
import { GLIDE_ROW, HoverGlide } from '../hover-glide.tsx'
import { ROW_GLIDE } from '../row-states.ts'
import { accountDetail, accountName, listedAccounts } from '../accounts.ts'
import { needsSignIn, SignInAgain } from '../sign-in-again.tsx'

type EngineAccountsProps = { accounts: EngineAccounts; connected: boolean; send: (m: ClientMessage) => void }

// Whose sign-in a new account goes through, in the maker's words: "Sign in with Claude". Others say the engine's name.
const SIGN_IN_WITH: Record<string, string> = { 'claude-code': 'Claude', codex: 'ChatGPT' }

const LIST = 'relative isolate flex flex-col rounded-lg border bg-panel p-4 shadow-raised'
// A row's own box: rows touch, the list's one wash glides between them (DESIGN.md, one ink highlight per list).
const ROW = `group/account relative flex min-w-0 items-center gap-8 rounded-md pr-6 ${ROW_GLIDE}`
const PICK =
  'flex min-w-0 flex-1 items-center gap-10 rounded-md py-8 pl-10 text-left outline-offset-0 disabled:cursor-default'
// The ⋯ keeps its place at rest so nothing in the row moves when the pointer comes in (as the sidebar's rows).
const ROW_ACTION =
  'transition-opacity duration-120 ease-out motion-reduce:transition-none pointer-events-none opacity-0 ' +
  'group-hover/account:pointer-events-auto group-hover/account:opacity-100 ' +
  'group-has-[:focus-visible]/account:pointer-events-auto group-has-[:focus-visible]/account:opacity-100 ' +
  'has-data-[state=open]:pointer-events-auto has-data-[state=open]:opacity-100'
const MENU_PANEL = 'z-50 flex min-w-160 flex-col rounded-lg border bg-panel p-4 shadow-floating outline-none'
const MENU_ITEM = 'flex h-26 items-center gap-8 rounded-sm px-12 text-sm whitespace-nowrap outline-none data-highlighted:bg-raised'
const DANGER_ITEM = 'flex h-26 items-center rounded-sm px-12 text-sm whitespace-nowrap text-red outline-none data-highlighted:bg-red/10'

/** One engine's accounts; `engineName` is how the UI names the engine, its id when not given. */
export function EngineAccountsSection({ accounts, engineName = accounts.engine, connected, send }: EngineAccountsProps & { engineName?: string }) {
  const id = accounts.engine
  const listed = listedAccounts(accounts)
  const providerName = (a: Account) => accounts.providers?.find((p) => p.id === a.provider)?.name ?? a.provider

  const use = (a: Account) => {
    if (a.id !== listed.active) send({ type: 'account.use', engine: id, accountId: a.id })
  }
  const remove = async (a: Account) => {
    const name = accountName(a)
    const question =
      a.kind === 'apiKey'
        ? { text: `Remove ${name} and delete the saved key?`, ok: 'Remove' }
        : { text: `Sign out of ${name} and remove it from Kothar?`, ok: 'Sign out' }
    if (!(await confirm({ ...question, danger: true }))) return
    send({ type: 'account.remove', engine: id, accountId: a.id })
  }
  // Up and down move between the rows' buttons, Home and End to the ends; Enter or Space picks (they're buttons).
  const moveFocus = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key]
    const end = e.key === 'Home' ? 'first' : e.key === 'End' ? 'last' : undefined
    if (!step && !end) return
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-account-pick], [data-account-add]')]
    const at = rows.indexOf(document.activeElement as HTMLElement)
    if (at < 0) return
    e.preventDefault()
    const next = end === 'first' ? 0 : end === 'last' ? rows.length - 1 : Math.min(rows.length - 1, Math.max(0, at + step!))
    rows[next]?.focus()
  }

  return (
    <section id={`accounts-${id}`} className="flex flex-col not-first:pt-24" aria-label={`${engineName} accounts`}>
      <h3 className="pb-8 font-semibold">{engineName}</h3>
      <div className={LIST} role="group" aria-label={`${engineName} accounts`} onKeyDown={moveFocus} data-account-list>
        <HoverGlide />
        {listed.accounts.map((a) => (
          <AccountRow
            key={a.id}
            account={a}
            inUse={a.id === listed.active}
            detail={accountDetail(a, providerName(a))}
            connected={connected}
            use={() => use(a)}
            remove={a.id !== 'default' ? () => void remove(a) : undefined}
          >
            {needsSignIn(accounts, a) && (a.expired || a.id !== 'default') && (
              <SignInAgain accounts={accounts} account={a} connected={connected} send={send} />
            )}
          </AccountRow>
        ))}
        <div className="mx-6 my-4 h-px bg-border" aria-hidden />
        <AddAccount accounts={accounts} engineName={engineName} connected={connected} send={send} />
      </div>
    </section>
  )
}

type RowProps = {
  account: Account
  inUse: boolean
  detail: string
  connected: boolean
  use: () => void
  remove?: () => void
  children?: ReactNode
}

/** An account: a check if it's in use, its email over what it is, then Sign in again when it needs it, and ⋯. */
function AccountRow({ account, inUse, detail, connected, use, remove, children }: RowProps) {
  const name = accountName(account)
  const row = (
    <div className={ROW} {...GLIDE_ROW} data-account={account.id}>
      <button
        type="button"
        className={PICK}
        aria-pressed={inUse}
        aria-label={`${name}, ${detail}`}
        disabled={!connected}
        onClick={use}
        data-account-pick
      >
        <span className="grid w-14 shrink-0 place-items-center text-accent" aria-hidden>
          {inUse && <Check size={14} strokeWidth={2.25} data-account-check />}
        </span>
        {/* Both lines keep to one line each: the email cuts off with an ellipsis (its whole text on hover), and the grey
            line under it gives way first, never breaking mid-word. */}
        <span className="flex min-w-0 flex-1 flex-col">
          <Hint text={name} whenCut>
            <span className="truncate font-medium" data-account-name>
              {name}
            </span>
          </Hint>
          <span className="truncate text-sm text-muted" data-account-detail>
            {detail}
          </span>
        </span>
      </button>
      {children && <span className="flex shrink-0 items-center">{children}</span>}
      {remove ? (
        <DropdownMenu.Root modal={false}>
          <div className={`shrink-0 ${ROW_ACTION}`} data-row-action>
            <DropdownMenu.Trigger asChild disabled={!connected}>
              <Button variant="ghost" size="icon" aria-label={`More for ${name}`}>
                ⋯
              </Button>
            </DropdownMenu.Trigger>
          </div>
          <DropdownMenu.Portal>
            <DropdownMenu.Content asChild align="end" sideOffset={4}>
              <m.div className={MENU_PANEL} initial={MOTION.menu.initial} animate={MOTION.menu.animate} transition={MOTION.menu.transition}>
                <DropdownMenu.Item className={DANGER_ITEM} onSelect={remove} data-account-remove>
                  Remove…
                </DropdownMenu.Item>
              </m.div>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      ) : (
        // The terminal login can't be removed here; its place stays so every row's text lines up.
        <span className="size-26 shrink-0" aria-hidden />
      )}
    </div>
  )
  if (!remove) return row
  return (
    <ContextMenu.Root modal={false}>
      <ContextMenu.Trigger asChild disabled={!connected}>
        {row}
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content asChild>
          <m.div className={MENU_PANEL} initial={MOTION.menu.initial} animate={MOTION.menu.animate} transition={MOTION.menu.transition}>
            <ContextMenu.Item className={DANGER_ITEM} onSelect={remove}>
              Remove…
            </ContextMenu.Item>
          </m.div>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  )
}

const ADD_ROW = 'flex min-h-36 min-w-0 items-center gap-10 rounded-md py-6 pl-10 pr-6'

/**
 * The last row: "Add account…", which offers a sign-in and an API key (or goes straight to the only one there is), then
 * the sign-in's progress or the key's field in its place.
 */
function AddAccount({ accounts, engineName, connected, send }: EngineAccountsProps & { engineName: string }) {
  const id = accounts.engine
  // A new account's sign-in; one signing in again shows on its own row.
  const login = accounts.login?.accountId ? undefined : accounts.login
  const [adding, setAdding] = useState<'key' | 'provider'>()
  const canSignIn = !accounts.keysOnly
  const canKey = accounts.apiKeys
  const cancelLogin = (
    <Button size="small" disabled={!connected} onClick={() => send({ type: 'account.cancelLogin', engine: id })}>
      Cancel
    </Button>
  )
  const signIn = () => send({ type: 'account.login', engine: id })

  if (login) return <LoginProgress accounts={accounts} login={login} connected={connected} send={send} cancel={cancelLogin} />
  if (adding === 'key') return <KeyField engine={id} connected={connected} send={send} done={() => setAdding(undefined)} />
  if (adding === 'provider')
    return <ProviderAccountForm accounts={accounts} connected={connected} send={send} done={() => setAdding(undefined)} />
  if (!accounts.providers && !canSignIn && !canKey) return null

  const face = (
    <>
      <span className="grid w-14 shrink-0 place-items-center text-muted" aria-hidden>
        <Plus size={14} strokeWidth={2} />
      </span>
      <span className="min-w-0 flex-1 truncate">Add account…</span>
    </>
  )
  const plain = (run: () => void) => (
    <button type="button" className={`${ADD_ROW} text-left disabled:text-faint`} disabled={!connected} onClick={run} {...GLIDE_ROW} data-account-add>
      {face}
    </button>
  )
  if (accounts.providers) return plain(() => setAdding('provider'))
  if (!canKey) return plain(signIn)
  if (!canSignIn) return plain(() => setAdding('key'))
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild disabled={!connected}>
        <button type="button" className={`${ADD_ROW} text-left disabled:text-faint`} {...GLIDE_ROW} data-account-add>
          {face}
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content asChild align="start" sideOffset={4}>
          <m.div className={MENU_PANEL} initial={MOTION.menu.initial} animate={MOTION.menu.animate} transition={MOTION.menu.transition}>
            <DropdownMenu.Item className={MENU_ITEM} onSelect={signIn} data-add-sign-in>
              Sign in with {SIGN_IN_WITH[id] ?? engineName}
            </DropdownMenu.Item>
            <DropdownMenu.Item className={MENU_ITEM} onSelect={() => setAdding('key')} data-add-key>
              Use an API key
            </DropdownMenu.Item>
          </m.div>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

/** Pasting a new API key in the Add account row: Add saves it, Cancel or Esc puts the row back. */
function KeyField({ engine, connected, send, done }: { engine: string; connected: boolean; send: (m: ClientMessage) => void; done: () => void }) {
  const [key, setKey] = useState('')
  const ref = useEscCancels<HTMLFormElement>(done, { dirty: key.trim() !== '', ask: 'Discard this API key?' })
  const add = (e: FormEvent) => {
    e.preventDefault()
    if (!key.trim()) return
    send({ type: 'account.addApiKey', engine, key })
    done()
  }
  return (
    <form ref={ref} className={`${ADD_ROW} flex-wrap`} onSubmit={add} data-account-key>
      <span className="w-14 shrink-0" aria-hidden />
      <input
        className="min-w-[min(200px,100%)] flex-1"
        type="password"
        value={key}
        placeholder="Paste an API key"
        aria-label="API key"
        autoComplete="off"
        spellCheck={false}
        autoFocus
        onChange={(e) => setKey(e.target.value)}
      />
      <Button size="small" type="button" onClick={done}>
        Cancel
      </Button>
      <Button size="small" variant="primary" disabled={!connected || !key.trim()}>
        Add
      </Button>
    </form>
  )
}

type Login = NonNullable<EngineAccounts['login']>

/** A new account's sign-in as it runs: where to finish it, a code to paste when the engine wants one, and Cancel. */
function LoginProgress({ accounts, login, connected, send, cancel }: EngineAccountsProps & { login: Login; cancel: ReactNode }) {
  const id = accounts.engine
  const [code, setCode] = useState('')
  const codeRef = useEscCancels<HTMLFormElement>(() => setCode(''), { active: code !== '', dirty: code.trim() !== '' })
  const submitCode = (e: FormEvent) => {
    e.preventDefault()
    if (!code.trim()) return
    send({ type: 'account.code', engine: id, code: code.trim() })
    setCode('')
  }
  const link = (text: string) =>
    login.url && (
      <a className="text-accent underline" href={login.url} target="_blank" rel="noreferrer">
        {text}
      </a>
    )
  const step = (title: ReactNode, detail?: ReactNode, actions?: ReactNode) => (
    <div className={`${ADD_ROW} flex-wrap`} role={login.error ? 'alert' : 'status'} data-account-login>
      <span className="w-14 shrink-0" aria-hidden />
      <span className="flex min-w-[min(180px,100%)] flex-1 flex-col">
        <span>{title}</span>
        {detail && <span className="text-sm text-muted">{detail}</span>}
      </span>
      {actions && <span className="flex shrink-0 flex-wrap items-center gap-6">{actions}</span>}
    </div>
  )
  if (login.error)
    return step(
      <ErrorText>{login.error}</ErrorText>,
      undefined,
      <Button size="small" onClick={() => send({ type: 'account.cancelLogin', engine: id })}>
        Dismiss
      </Button>,
    )
  if (login.adding) return step('Adding the API key…', undefined, cancel)
  if (accounts.providers)
    return step(
      'Signing in…',
      login.url && (
        <>
          Open {link('the sign-in page')}
          {login.instructions ? ` and ${login.instructions.replace(/^Enter/, 'enter')}` : ''}
        </>
      ),
      cancel,
    )
  if (!login.url) return step('Signing in…', 'Finish in the browser window that opened.', cancel)
  if (login.noCode) return step('Signing in…', <>Finish in the browser window that opened. No window? {link('Open the sign-in link')}</>, cancel)
  return step(
    'Signing in…',
    <>
      Finish in the browser, then paste the code it shows. No window, or the wrong account? Open {link('this sign-in link')} in
      a private window.
    </>,
    <form ref={codeRef} className="flex min-w-0 gap-6" onSubmit={submitCode}>
      <input
        className="w-120"
        value={code}
        placeholder="Code"
        aria-label="Sign-in code"
        spellCheck={false}
        onChange={(e) => setCode(e.target.value)}
      />
      <Button size="small" variant="primary" disabled={!connected || !code.trim()}>
        Submit code
      </Button>
      {cancel}
    </form>,
  )
}

// For engines that sign in to many providers: the provider, how (when it offers more than one way), then a key or a
// browser sign-in. No name: the account is called by what it signs in as.
function ProviderAccountForm({ accounts, connected, send, done }: EngineAccountsProps & { done: () => void }) {
  const id = accounts.engine
  const providers = accounts.providers ?? []
  const [providerId, setProviderId] = useState('')
  const [methodId, setMethodId] = useState('')
  const [key, setKey] = useState('')
  const provider = providers.find((p) => p.id === providerId)
  const methods = provider?.methods ?? []
  const method = methods.length === 1 ? methods[0] : methods.find((m) => m.id === methodId)
  const pickProvider = (value: string) => {
    setProviderId(value)
    setMethodId('')
  }
  const ready = connected && provider !== undefined && method !== undefined
  const formRef = useEscCancels<HTMLFormElement>(done, { dirty: key.trim() !== '', ask: 'Discard this account?' })
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!ready) return
    const choice = { engine: id, provider: provider.id, method: method.id }
    if (method.kind === 'apiKey') {
      if (!key.trim()) return
      send({ type: 'account.addApiKey', ...choice, key })
    } else send({ type: 'account.login', ...choice })
    done()
  }
  return (
    <form ref={formRef} className={`${ADD_ROW} flex-wrap`} onSubmit={submit} data-account-provider>
      <span className="w-14 shrink-0" aria-hidden />
      <Select
        label="Provider"
        value={providerId}
        placeholder="Provider…"
        hint="The model provider this account signs in to"
        disabled={!connected || !providers.length}
        options={providers.map((p) => ({ value: p.id, label: p.name, group: p.group }))}
        onChange={pickProvider}
      />
      {methods.length > 1 && (
        <Select
          label="Sign-in method"
          value={methodId}
          placeholder="How…"
          disabled={!connected}
          options={methods.map((m) => ({ value: m.id, label: m.kind === 'apiKey' ? 'API key' : m.label }))}
          onChange={setMethodId}
        />
      )}
      {method?.kind === 'apiKey' && (
        <input
          className="w-160"
          type="password"
          value={key}
          placeholder="Paste an API key"
          aria-label="API key"
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => setKey(e.target.value)}
        />
      )}
      <Button size="small" type="button" onClick={done}>
        Cancel
      </Button>
      <Button size="small" variant="primary" disabled={!ready || (method.kind === 'apiKey' && !key.trim())}>
        {method?.kind === 'apiKey' ? 'Add' : 'Sign in…'}
      </Button>
    </form>
  )
}
