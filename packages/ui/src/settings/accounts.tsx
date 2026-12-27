// An engine's accounts in Settings, picked like a Wi-Fi network: every account is one row, its email over a grey line
// saying what it is ("Claude Max · your terminal login"). Clicking a row uses it, and a check marks the one in use.
// Remove sits out of sight in the row's ⋯ (on hover or keyboard focus) and on right-click. One "Add account…" row at
// the bottom signs in or takes an API key, with no name to type first: accounts are called by their email.
import { useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react'
import { Check, Plus } from 'lucide-react'
import type { Account, ClientMessage, EngineAccounts } from '@kothar/core/shared'
import { Button, confirm, ErrorText, Hint, Select, useEscCancels } from '../controls.tsx'
import { ContextMenu, Menu, MoreMenu, type MenuEntry } from '../menu.tsx'
import { GLIDE_ROW, HoverGlide } from '../hover-glide.tsx'
import { ROW_GLIDE } from '../row-states.ts'
import { accountDetail, accountName, listedAccounts } from '../accounts.ts'
import { Text } from '../text-row.tsx'
import { onPairedDevice } from '../paired-device.ts'
import { needsSignIn, SIGN_IN_ON_COMPUTER, SignInAgain, wayIsElsewhere } from '../sign-in-again.tsx'
import { ENTER_CODE, finishesElsewhere, PasteCode, SignInCode } from '../sign-in-code.tsx'

type EngineAccountsProps = { accounts: EngineAccounts; connected: boolean; send: (m: ClientMessage) => void }

// Whose sign-in a new account goes through, in the maker's words: "Sign in with Claude". Others say the engine's name.
const SIGN_IN_WITH: Record<string, string> = { 'claude-code': 'Claude', codex: 'ChatGPT' }

const LIST = 'relative isolate flex flex-col rounded-lg border bg-elevated p-4 shadow-raised'
// A row's own box: rows touch, the list's one wash glides between them (DESIGN.md, one ink highlight per list).
const ROW = `group/account relative flex min-w-0 items-center gap-8 rounded-md pr-6 ${ROW_GLIDE}`
const PICK =
  'flex min-w-0 flex-1 items-center gap-8 rounded-md py-8 pl-8 text-left outline-offset-0 disabled:cursor-default'
// The ⋯ keeps its place at rest so nothing in the row moves when the pointer comes in, and takes clicks while hidden,
// as the sidebar's rows (DESIGN.md, Revealed on hover).
const ROW_ACTION =
  'transition-opacity duration-120 ease-out motion-reduce:transition-none opacity-0 group-hover/account:opacity-100 ' +
  'group-has-[:focus-visible]/account:opacity-100 has-data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100'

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
    <section id={`accounts-${id}`} className="flex flex-col [section+&]:pt-20" aria-label={`${engineName} accounts`}>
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
        <div className="mx-8 my-4 h-px bg-border" aria-hidden />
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
  const removeItems: MenuEntry[] = remove ? [{ label: 'Remove…', danger: true, data: { 'data-account-remove': '' }, run: remove }] : []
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
          {/* The check means "in use and ready": the one in use but signed out (or its login expired) shows none, so
              "Not signed in" never looks ready. It's still the one in use (aria-pressed). */}
          {inUse && account.signedIn !== false && !account.expired && <Check size={14} strokeWidth={2.25} data-account-check />}
        </span>
        {/* Both lines keep to one line each: the email cuts off with an ellipsis (its whole text on hover), and the grey
            line under it gives way first, never breaking mid-word. */}
        <span className="flex min-w-0 flex-1 flex-col">
          <Hint text={name} whenCut>
            <span className="truncate font-medium" data-account-name>
              {name}
            </span>
          </Hint>
          <Text kind="preview" className="text-sm text-muted" data-account-detail>
            {detail}
          </Text>
        </span>
      </button>
      {children && <span className="flex shrink-0 items-center">{children}</span>}
      {remove ? (
        <div className={`shrink-0 ${ROW_ACTION}`} data-row-action>
          <MoreMenu label={`More for ${name}`} disabled={!connected} items={removeItems} />
        </div>
      ) : (
        // The terminal login can't be removed here; its place stays so every row's text lines up.
        <span className="size-26 shrink-0" aria-hidden />
      )}
    </div>
  )
  if (!remove) return row
  return (
    <ContextMenu disabled={!connected} items={removeItems}>
      {row}
    </ContextMenu>
  )
}

// A form's Cancel and Add wrap together, to the right on a narrow window.
const FORM_BUTTONS = 'flex shrink-0 items-center gap-8 max-[480px]:ml-auto'
// The width of a row's icon, so what's under it lines up.
const INDENT = <span className="w-14 shrink-0" aria-hidden />
const ADD_ROW = 'flex min-h-36 min-w-0 items-center gap-8 rounded-md py-6 pl-8 pr-6'

/**
 * The last row: "Add account…", which offers a sign-in and an API key (or goes straight to the only one there is), then
 * the sign-in's progress or the key's field in its place. A sign-in that can't finish on this device isn't offered: the
 * key's field says where to do it, or the row does when there's nothing else to add.
 */
function AddAccount({ accounts, engineName, connected, send }: EngineAccountsProps & { engineName: string }) {
  const id = accounts.engine
  // A new account's sign-in; one signing in again shows on its own row.
  const login = accounts.login?.accountId ? undefined : accounts.login
  const [adding, setAdding] = useState<'key' | 'provider'>()
  const elsewhere = !accounts.keysOnly && wayIsElsewhere(accounts)
  const canSignIn = !accounts.keysOnly && !elsewhere
  const canKey = accounts.apiKeys
  const cancelLogin = (
    <Button size="small" disabled={!connected} onClick={() => send({ type: 'account.cancelLogin', engine: id })}>
      Cancel
    </Button>
  )
  const signIn = () => send({ type: 'account.login', engine: id })

  if (login) return <LoginProgress accounts={accounts} login={login} connected={connected} send={send} cancel={cancelLogin} />
  if (adding === 'key') return <KeyField engine={id} elsewhere={elsewhere} connected={connected} send={send} done={() => setAdding(undefined)} />
  if (adding === 'provider')
    return <ProviderAccountForm accounts={accounts} connected={connected} send={send} done={() => setAdding(undefined)} />
  if (!accounts.providers && !canSignIn && !canKey)
    return elsewhere ? (
      <div className={ADD_ROW}>
        {INDENT}
        <SignInOnComputer />
      </div>
    ) : null

  const row = (onClick?: () => void) => (
    <button type="button" className={`${ADD_ROW} text-left disabled:text-faint`} disabled={!connected} onClick={onClick} {...GLIDE_ROW} data-account-add>
      <span className="grid w-14 shrink-0 place-items-center text-muted" aria-hidden>
        <Plus size={14} strokeWidth={2} />
      </span>
      <span>Add account…</span>
    </button>
  )
  if (accounts.providers) return row(() => setAdding('provider'))
  if (!canKey) return row(signIn)
  if (!canSignIn) return row(() => setAdding('key'))
  return (
    <Menu
      disabled={!connected}
      items={[
        { label: `Sign in with ${SIGN_IN_WITH[id] ?? engineName}`, data: { 'data-add-sign-in': '' }, run: signIn },
        { label: 'Use an API key', data: { 'data-add-key': '' }, run: () => setAdding('key') },
      ]}
    >
      {row()}
    </Menu>
  )
}

/** Where a sign-in would be, on a paired device that can't finish it. */
const SignInOnComputer = () => (
  <span className="text-sm text-muted" data-sign-in-elsewhere>
    {SIGN_IN_ON_COMPUTER}
  </span>
)

/** The same on a line of its own under a form's fields, lined up with them. */
const ElsewhereLine = () => (
  <span className="flex w-full gap-8">
    {INDENT}
    <SignInOnComputer />
  </span>
)

type AddFormProps = {
  /** What was typed so far; Esc asks before dropping it. */
  typed: string
  ask: string
  /** The adding button's word; none hides it. */
  add?: string
  ready: boolean
  submit: () => void
  done: () => void
  children: ReactNode
  after?: ReactNode
}

/** What Add account… turns into: its fields, then Cancel (or Esc), which puts the row back, and Add. */
function AddForm({ typed, ask, add, ready, submit, done, children, after, ...data }: AddFormProps) {
  const ref = useEscCancels<HTMLFormElement>(done, { dirty: typed.trim() !== '', ask })
  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    if (!ready) return
    submit()
    done()
  }
  return (
    <form ref={ref} className={`${ADD_ROW} flex-wrap`} onSubmit={onSubmit} {...data}>
      {INDENT}
      {children}
      <span className={FORM_BUTTONS}>
        <Button size="small" type="button" onClick={done}>
          Cancel
        </Button>
        {add && (
          <Button size="small" variant="primary" disabled={!ready}>
            {add}
          </Button>
        )}
      </span>
      {after}
    </form>
  )
}

type KeyInputProps = { className: string; value: string; set: (key: string) => void; autoFocus?: boolean }

const KeyInput = ({ set, ...input }: KeyInputProps) => (
  <input {...input} type="password" placeholder="Paste an API key" aria-label="API key" autoComplete="off" spellCheck={false} onChange={(e) => set(e.target.value)} />
)

type KeyFieldProps = { engine: string; elsewhere: boolean; connected: boolean; send: (m: ClientMessage) => void; done: () => void }

/** Pasting a new API key in the Add account row. */
function KeyField({ engine, elsewhere, connected, send, done }: KeyFieldProps) {
  const [key, setKey] = useState('')
  return (
    <AddForm
      typed={key}
      ask="Discard this API key?"
      add="Add"
      ready={connected && !!key.trim()}
      submit={() => send({ type: 'account.addApiKey', engine, key })}
      done={done}
      after={elsewhere && <ElsewhereLine />}
      data-account-key
    >
      <KeyInput className="min-w-[min(200px,100%)] flex-1" value={key} set={setKey} autoFocus />
    </AddForm>
  )
}

type Login = NonNullable<EngineAccounts['login']>

/** A new account's sign-in as it runs: where to finish it, a code to paste when the engine wants one, and Cancel. */
function LoginProgress({ accounts, login, connected, send, cancel }: EngineAccountsProps & { login: Login; cancel: ReactNode }) {
  const id = accounts.engine
  const link = (text: string) =>
    login.url && (
      <a className="text-accent underline" href={login.url} target="_blank" rel="noreferrer">
        {text}
      </a>
    )
  const step = (title: ReactNode, detail?: ReactNode, actions?: ReactNode) => (
    <div className={`${ADD_ROW} flex-wrap`} role={login.error ? 'alert' : 'status'} data-account-login>
      {INDENT}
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
  if (login.url && login.userCode)
    return step(ENTER_CODE, <SignInCode code={login.userCode} url={login.url} help={login.instructions} actions={cancel} />)
  if (finishesElsewhere(login)) return step('Signing in…', SIGN_IN_ON_COMPUTER, cancel)
  if (accounts.providers) return step('Signing in…', login.url && <>Open {link('the sign-in page')}</>, cancel)
  if (!login.url) return step('Signing in…', login.away || onPairedDevice() ? 'Opening the sign-in page…' : 'Finish in the browser window that opened.', cancel)
  if (login.noCode) return step('Signing in…', <>Finish in the browser window that opened. No window? {link('Open the sign-in link')}</>, cancel)
  return step(
    'Signing in…',
    <>
      Finish in the browser, then paste the code it shows. No window, or the wrong account? Open {link('this sign-in link')} in
      a private window.
    </>,
    <PasteCode engine={id} connected={connected} send={send} placeholder="Code" submit="Submit code">
      {cancel}
    </PasteCode>,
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
  // Only the ways that can finish on this device; where that leaves no sign-in, the words say where there is one.
  const offered = provider?.methods ?? []
  const methods = offered.filter((m) => !wayIsElsewhere(m))
  const elsewhere = methods.length < offered.length && !methods.some((m) => m.kind === 'login')
  const method = methods.length === 1 ? methods[0] : methods.find((m) => m.id === methodId)
  const pickProvider = (value: string) => {
    setProviderId(value)
    setMethodId('')
  }
  const byKey = method?.kind === 'apiKey'
  const submit = () => {
    const choice = { engine: id, provider: providerId, method: method?.id }
    send(byKey ? { type: 'account.addApiKey', ...choice, key } : { type: 'account.login', ...choice })
  }
  return (
    <AddForm
      typed={key}
      ask="Discard this account?"
      add={byKey ? 'Add' : elsewhere && !method ? undefined : 'Sign in…'}
      ready={connected && !!method && (!byKey || !!key.trim())}
      submit={submit}
      done={done}
      after={elsewhere && <ElsewhereLine />}
      data-account-provider
    >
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
      {byKey && <KeyInput className="w-160" value={key} set={setKey} />}
    </AddForm>
  )
}
