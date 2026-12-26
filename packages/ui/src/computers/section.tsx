// Computers, in the sidebar's footer (desktop app only, loaded on demand: sidebar.tsx's Computers). This Mac, then each
// server this Mac paired with and its status dot, then Add a computer. One window shows one computer: picking a row
// reloads the window on it (window.kothar.servers.connect). The computer shown is always the one ticked, and any state
// short of connected says so under its row, with the way back to This Mac.
//
// Text from a server or about one is drawn only as plain React text (store.ts plain()); never HTML, never a link.
import { useState, useSyncExternalStore, type FormEvent } from 'react'
import { Button, ErrorText, Hint, confirm } from '../controls.tsx'
import { MoreMenu, type MenuItem } from '../menu.tsx'
import { NameField } from '../name-field.tsx'
import { Icon } from '../panel-icons.tsx'
import { onServer } from '../connection.ts'
import { removeAndForget } from './removing.ts'
import { askDevices, dismissNotRemoved, read, signOut, subscribe, type ComputersSnapshot } from './store.ts'
import type { AddInput, Computer } from './types.ts'

const ROW = 'flex h-control w-full min-w-0 items-center gap-8 pr-8 pl-7 text-left'
const ROW_ACTION =
  'transition-opacity duration-120 ease-out motion-reduce:transition-none opacity-0 group-hover/row:opacity-100 ' +
  'group-has-[:focus-visible]/row:opacity-100 has-data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100'
const NOTE = 'pr-8 pl-32 text-xs wrap-break-word text-muted'

const servers = () => window.kothar?.servers

/** The dot beside a server: how the window's link to it is, or quiet for one not shown. */
export function dotOf(snapshot: ComputersSnapshot, computer: Computer) {
  if (snapshot.current !== computer.id) return 'bg-faint'
  if (snapshot.version && !snapshot.version.fits) return 'bg-red'
  if (snapshot.connection === 'connected') return 'bg-green'
  if (snapshot.connection === 'failed') return 'bg-red'
  return 'bg-amber'
}

/** What the shown server's link is doing, in words, or nothing once it's connected. */
export function stateText(snapshot: ComputersSnapshot, computer: Computer): string | undefined {
  const version = snapshot.version
  if (version && !version.fits)
    return version.newer
      ? `${computer.name} runs a newer Kothar${version.app ? ` (${version.app})` : ''}. Update this app to connect.`
      : `${computer.name} runs an older Kothar${version.app ? ` (${version.app})` : ''}. Update the server, then reconnect.`
  if (snapshot.connection === 'connected') return undefined
  if (snapshot.connection === 'failed') return snapshot.error?.message ?? `Can’t reach ${computer.name}.`
  if (snapshot.connection === 'reconnecting') return snapshot.error?.message ?? 'Reconnecting…'
  return 'Connecting…'
}

/**
 * Whether the shown server's state offers Try again: a link that failed, or a server on another Kothar version once
 * one side is updated. Connecting to the computer shown starts its link again and reloads the window (the desktop's
 * connect). Signed out offers Pair again instead.
 */
export function retries(snapshot: ComputersSnapshot) {
  if (snapshot.version && !snapshot.version.fits) return true
  return snapshot.connection === 'failed' && snapshot.error?.kind !== 'signed-out'
}

/** What to do next after a failed pairing, when the desktop's message doesn't say it already. */
export function nextStep(kind: string, via: AddInput['kind']) {
  if (kind === 'kothar-missing') return 'Install Kothar server on it first, then pair again.'
  if (kind === 'unreachable' && via === 'tailscale') return 'Check the address Kothar server printed, and that Tailscale is on here.'
  return undefined
}

export default function ComputersSection() {
  const snapshot = useSyncExternalStore(subscribe, read)
  const [adding, setAdding] = useState<AddInput['kind'] | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [devicesOpen, setDevicesOpen] = useState(false)
  const shown = snapshot.computers.find((c) => c.id === snapshot.current)
  // A remove of the server the window showed that failed, said by the next page: still listed. Goes on Remove or a switch.
  const unremoved = snapshot.computers.find((c) => snapshot.notRemoved?.includes(c.id))
  // A switch that failed (the computer was removed meanwhile: not-found) says why; an overtaken one returns ok. So does
  // a remove that failed (servers.json couldn't be saved).
  const [failed, setFailed] = useState<string | null>(null)
  const connect = (id: string | null) => {
    setFailed(null)
    dismissNotRemoved()
    void servers()
      ?.connect(id)
      .then((result) => !result.ok && setFailed(String(result.error?.message ?? 'Couldn’t switch.').slice(0, 300)))
  }

  const menuFor = (computer: Computer): MenuItem[] => [
    { label: 'Rename', run: () => setRenaming(computer.id), focuses: true },
    ...(computer.id === snapshot.current && onServer()
      ? [
          {
            label: 'Paired computers',
            hint: 'Computers that can open this server',
            run: () => {
              setDevicesOpen(true)
              askDevices()
            },
          },
        ]
      : []),
    { label: 'Remove from this Mac', danger: true, run: () => void remove(computer) },
  ]
  const remove = async (computer: Computer) => {
    setFailed(null)
    dismissNotRemoved()
    const problem = await removeComputer(computer)
    if (problem) setFailed(problem)
  }

  return (
    <section aria-label="Computers" className="flex flex-col gap-1" data-computers>
      <ul className="flex flex-col gap-1">
        <li>
          <Button variant="ghost" size="none" className={ROW} aria-current={snapshot.current === null ? 'true' : undefined} onClick={() => snapshot.current !== null && connect(null)} data-computer="mac">
            <Icon icon="terminal" />
            <span className="min-w-0 flex-1 truncate">This Mac</span>
            {snapshot.current === null && <Icon icon="check" />}
          </Button>
        </li>
        {snapshot.computers.map((computer) => {
          const current = computer.id === snapshot.current
          const text = current ? stateText(snapshot, computer) : undefined
          return (
            <li key={computer.id} className="group/row flex flex-col" data-computer={computer.id}>
              <div className="flex items-center">
                {renaming === computer.id ? (
                  <NameField
                    label={`Rename ${computer.name}`}
                    initial={computer.name}
                    className={ROW}
                    done={(name) => {
                      setRenaming(null)
                      void servers()?.rename(computer.id, name)
                    }}
                    cancel={() => setRenaming(null)}
                  />
                ) : (
                  <Hint text={computer.address} side="right">
                    <Button variant="ghost" size="none" className={ROW} aria-current={current ? 'true' : undefined} onClick={() => !current && connect(computer.id)}>
                      <span aria-hidden className="grid size-16 shrink-0 place-items-center">
                        <span className={`h-8 w-8 rounded-full ${dotOf(snapshot, computer)}`} data-dot />
                      </span>
                      <span className="min-w-0 flex-1 truncate">{computer.name}</span>
                      {current && <Icon icon="check" />}
                    </Button>
                  </Hint>
                )}
                <div className={`mr-2 shrink-0 ${ROW_ACTION}`}>
                  <MoreMenu label={`More for ${computer.name}`} items={menuFor(computer)} />
                </div>
              </div>
              {text && (
                <div className="flex flex-col gap-4 pb-6" role="status" data-computer-state>
                  <p className={NOTE}>{text}</p>
                  <div className="flex flex-wrap gap-x-6 pl-24">
                    <Button size="small" variant="ghost" className="max-w-full truncate" onClick={() => connect(null)}>
                      Back to This Mac
                    </Button>
                    {retries(snapshot) && (
                      <Button size="small" variant="ghost" onClick={() => connect(computer.id)}>
                        Try again
                      </Button>
                    )}
                    {snapshot.error?.kind === 'signed-out' && (
                      <Button size="small" variant="ghost" onClick={() => setAdding(computer.kind)}>
                        Pair again
                      </Button>
                    )}
                  </div>
                </div>
              )}
              {current && devicesOpen && <PairedComputers snapshot={snapshot} shown={computer} close={() => setDevicesOpen(false)} />}
            </li>
          )
        })}
      </ul>
      {(failed || unremoved) && (
        <div className="pr-8 pl-7" data-computers-failed>
          <ErrorText>{failed ?? `Couldn’t remove ${unremoved!.name}. Try again.`}</ErrorText>
        </div>
      )}
      {adding ? (
        <AddComputer kind={adding} setKind={setAdding} close={() => setAdding(null)} again={shown && snapshot.error?.kind === 'signed-out' ? shown : undefined} />
      ) : (
        <Button variant="ghost" size="none" className={`${ROW} text-muted`} onClick={() => setAdding('ssh')} data-add-computer>
          <Icon icon="plug" />
          <span className="min-w-0 truncate">Add a computer</span>
        </Button>
      )}
    </section>
  )
}

/**
 * Removes a computer from this Mac, after asking. Once it's gone, forgets what this Mac kept for it (removing.ts): its
 * unsent drafts and held messages, never This Mac's or another server's. The server the window shows is forgotten by
 * the next page, whether or not the answer reaches this one. A remove that failed forgets nothing and returns why; for
 * the server shown, the next page says so too.
 */
export async function removeComputer(computer: Computer): Promise<string | undefined> {
  const ok = await confirm({
    text: `Remove ${computer.name} from this Mac?`,
    body: 'Its chats stay on the server, and unsent drafts for it are deleted. To open it again, pair it again.',
    ok: 'Remove',
    danger: true,
  })
  if (!ok) return undefined
  const bridge = servers()
  if (!bridge) return undefined
  return removeAndForget(computer.id, (id) => bridge.remove(id))
}

/** Add a computer: over SSH (you@host, port optional) or over Tailscale (address and a one-time code). */
export function AddComputer({ kind, setKind, close, again }: { kind: AddInput['kind']; setKind: (kind: AddInput['kind']) => void; close: () => void; again?: Computer }) {
  const [host, setHost] = useState(again?.kind === 'ssh' ? again.address.replace(/:\d+$/, '') : '')
  const [port, setPort] = useState(again?.kind === 'ssh' ? (/:(\d+)$/.exec(again.address)?.[1] ?? '') : '')
  const [address, setAddress] = useState(again?.kind === 'tailscale' ? again.address : '')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<{ message: string; next?: string } | null>(null)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const bridge = window.kothar?.servers
    if (!bridge || busy) return
    const input: AddInput = kind === 'ssh' ? { kind, host: host.trim(), ...(port.trim() && { port: port.trim() }) } : { kind, address: address.trim(), code: code.trim() }
    setBusy(true)
    setProblem(null)
    const result = await bridge.add(input).catch(() => ({ ok: false as const, error: { kind: 'unreachable', message: 'Something went wrong. Try again.' } }))
    setBusy(false)
    if (result.ok) {
      close()
      // Pair again for the computer shown: its new key is saved, so open it again with it.
      if (again) void bridge.connect(result.computer?.id ?? again.id)
      return
    }
    // Typed values stay as they are, so a fix is one edit away.
    const kindOf = String(result.error?.kind ?? '')
    setProblem({ message: String(result.error?.message ?? 'Couldn’t pair.').slice(0, 300), next: nextStep(kindOf, kind) })
  }
  const field = 'h-control w-full min-w-0 rounded border bg-transparent px-8 text-sm outline-none'
  return (
    <form className="flex flex-col gap-6 pt-4 pr-8 pb-8 pl-7" onSubmit={submit} aria-label="Add a computer" data-add-form>
      {/* The two share the fields' width. Text too large for that puts one under the other, never past the sidebar's edge. */}
      <div className="flex flex-wrap rounded border bg-bg p-1 shadow-sunken" role="radiogroup" aria-label="How to reach it">
        {(['ssh', 'tailscale'] as const).map((choice) => (
          <button
            key={choice}
            type="button"
            role="radio"
            aria-checked={kind === choice}
            className="h-24 flex-1 rounded-sm px-8 text-sm text-muted transition-[background-color,color] hover:text-text aria-checked:bg-raised aria-checked:text-text aria-checked:shadow-raised"
            onClick={() => {
              setKind(choice)
              setProblem(null)
            }}
          >
            {choice === 'ssh' ? 'SSH' : 'Tailscale'}
          </button>
        ))}
      </div>
      {kind === 'ssh' ? (
        <>
          <input className={field} aria-label="SSH host" placeholder="you@host" value={host} autoFocus spellCheck={false} autoCapitalize="off" autoComplete="off" onChange={(e) => setHost(e.target.value)} />
          <input className={field} aria-label="SSH port (optional)" placeholder="Port (22)" inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value)} />
          <p className="text-xs text-muted">Uses your SSH keys. Nothing to type on the server.</p>
        </>
      ) : (
        <>
          <input className={field} aria-label="Server address" placeholder="box.example.ts.net" value={address} autoFocus spellCheck={false} autoCapitalize="off" autoComplete="off" onChange={(e) => setAddress(e.target.value)} />
          <input className={`${field} font-mono`} aria-label="Pairing code" placeholder="KOTHAR-…" value={code} spellCheck={false} autoCapitalize="characters" autoComplete="off" onChange={(e) => setCode(e.target.value)} />
          <p className="text-xs text-muted">Run kothar server pair on the server for a code.</p>
        </>
      )}
      {problem && (
        <ErrorText>
          {problem.message}
          {problem.next && ` ${problem.next}`}
        </ErrorText>
      )}
      <div className="flex flex-wrap justify-end gap-6">
        <Button type="button" size="small" variant="ghost" onClick={close}>
          Cancel
        </Button>
        <Button type="submit" size="small" disabled={busy || (kind === 'ssh' ? !host.trim() : !address.trim() || !code.trim())}>
          {busy ? 'Pairing…' : 'Pair'}
        </Button>
      </div>
    </form>
  )
}

/** The computers that can open the server this window shows, each with Sign out. Codes are made at the server only. */
function PairedComputers({ snapshot, shown, close }: { snapshot: ComputersSnapshot; shown: Computer; close: () => void }) {
  const { rows, warning, error } = snapshot.devices
  const out = async (id: string) => {
    const self = id === shown.deviceId
    if (self && !(await confirm({ text: `Sign this Mac out of ${shown.name}?`, body: 'The window goes back to This Mac. To open it again, pair it again.', ok: 'Sign out', danger: true }))) return
    signOut(id)
  }
  return (
    <div className="flex flex-col gap-4 pt-2 pr-8 pb-8 pl-32" aria-label={`Paired with ${shown.name}`} role="group" data-paired>
      <div className="flex flex-wrap items-center text-xs text-faint">
        Paired computers
        <Button size="small" variant="ghost" className="ml-auto" onClick={close}>
          Done
        </Button>
      </div>
      {warning && <p className="text-xs text-amber">{warning}</p>}
      {error && <ErrorText>{error}</ErrorText>}
      {!rows && !error && <p className="text-xs text-muted">Loading…</p>}
      {/* In a narrow sidebar Sign out goes under the name, so it's plain which computer it's for. */}
      {rows?.map((row) => (
        <div key={row.id} className="flex flex-wrap items-center gap-x-6 text-sm" data-device={row.id}>
          <span className="min-w-[8ch] flex-1 truncate">
            {row.name}
            {row.id === shown.deviceId && <span className="text-faint"> · this Mac</span>}
          </span>
          <Button size="small" variant="ghost" className="ml-auto" onClick={() => void out(row.id)}>
            Sign out
          </Button>
        </div>
      ))}
    </div>
  )
}
