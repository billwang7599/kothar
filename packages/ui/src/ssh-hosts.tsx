// Allowed SSH hosts: the servers ssh, scp, sftp and rsync may reach without asking, each with the one key it may use.
// The allowed SSH hosts editor, on each profile in Settings → Permissions.
import { useRef, useState, type FormEvent } from 'react'
import type { SshHost } from '@kothar/core/shared'
import { Button, showToast } from './controls.tsx'
import { WithMore } from './settings/rows.tsx'

const SSH_HOSTS_LABEL = 'Allowed SSH hosts'
export const SSH_HOSTS_HINT = 'Servers that ssh, scp, sftp and rsync may reach without asking.'
export const SSH_HOSTS_MORE =
  'Works while Run commands without asking is on and the chat is sandboxed, even if network commands ask. *.example.com ' +
  'covers its subdomains. Agents may use the key listed with a host, and no other file in ~/.ssh.'

type SshHostsProps = {
  // This place's own list: the one Add and × change.
  hosts: SshHost[]
  disabled: boolean
  onChange: (hosts: SshHost[]) => void
  // In a chat: the hosts it also trusts from above (its space, Settings), each with where it's set. They're listed
  // read only, since a chat's list adds to them and can't take one away; they're changed where they're set.
  inherited?: { entry: SshHost; from: string }[]
  // One line under the label saying what the list is for, the rest behind its ⓘ: in Settings, where the editor stands alone.
  explained?: boolean
}

const sameHost = (a: SshHost, b: SshHost) => a.host === b.host && a.key === b.key

function HostText({ entry }: { entry: SshHost }) {
  return (
    <span className="min-w-0 flex-1 wrap-anywhere">
      <span className="font-mono text-sm">{entry.host}</span>
      {entry.key && <span className="block font-mono text-xs text-muted">{entry.key}</span>}
    </span>
  )
}

export function SshHostsEditor({ hosts, disabled, onChange, inherited = [], explained }: SshHostsProps) {
  const [host, setHost] = useState('')
  const [key, setKey] = useState('')
  const latest = useRef({ hosts, onChange })
  // oxlint-disable-next-line react/refs -- the latest value, for callbacks after this render
  latest.current = { hosts, onChange }
  const remove = (i: number) => {
    const entry = hosts[i]!
    onChange(hosts.filter((_, j) => j !== i))
    showToast({
      message: `Removed ${entry.host}`,
      action: {
        label: 'Undo',
        run: () => {
          const { hosts: now, onChange: change } = latest.current
          if (!now.some((h) => sameHost(h, entry))) change([...now.slice(0, i), entry, ...now.slice(i)])
        },
      },
    })
  }
  const add = (event: FormEvent) => {
    event.preventDefault()
    const entry = { host: host.trim(), ...(key.trim() && { key: key.trim() }) }
    if (!entry.host) return
    onChange([...hosts, entry])
    setHost('')
    setKey('')
  }
  // A host set both above and here shows once, as this place's own, so × is there for it.
  const above = inherited.filter((item, i) => !hosts.some((own) => sameHost(own, item.entry)) && inherited.findIndex((o) => sameHost(o.entry, item.entry)) === i)
  return (
    <div className="flex flex-col gap-6" aria-label={SSH_HOSTS_LABEL} role="group">
      <span>{SSH_HOSTS_LABEL}</span>
      {explained && (
        <p className="text-sm text-muted">
          <span data-row-hint>
            <WithMore text={SSH_HOSTS_HINT} more={SSH_HOSTS_MORE} />
          </span>
        </p>
      )}
      {above.length > 0 || hosts.length > 0 ? (
        <ul className="flex flex-col gap-4">
          {above.map(({ entry, from }) => (
            <li
              key={`above ${entry.host} ${entry.key ?? ''}`}
              className="flex items-center gap-8 rounded border border-dashed px-8 py-4 text-muted"
              data-inherited=""
            >
              <HostText entry={entry} />
              <span className="shrink-0 text-xs text-faint">From {from}</span>
            </li>
          ))}
          {hosts.map((entry, i) => (
            <li key={`${entry.host} ${entry.key ?? ''}`} className="flex items-center gap-8 rounded border px-8 py-4">
              <HostText entry={entry} />
              <Button
                size="icon"
                variant="ghost"
                aria-label={`Remove ${entry.host}`}
                disabled={disabled}
                onClick={() => remove(i)}
              >
                ×
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">None.</p>
      )}
      <form className="flex flex-wrap items-center gap-6" onSubmit={add}>
        <input
          className="min-w-[min(200px,100%)] flex-1 font-mono text-sm"
          aria-label="SSH host"
          placeholder="user@host.example.com"
          value={host}
          spellCheck={false}
          autoCapitalize="off"
          disabled={disabled}
          onChange={(e) => setHost(e.target.value)}
        />
        <input
          className="min-w-[min(250px,100%)] flex-1 font-mono text-sm"
          aria-label="SSH key (optional)"
          placeholder="~/.ssh/id_ed25519 (optional)"
          value={key}
          spellCheck={false}
          autoCapitalize="off"
          disabled={disabled}
          onChange={(e) => setKey(e.target.value)}
        />
        <Button type="submit" size="small" disabled={disabled || !host.trim()}>
          Add
        </Button>
      </form>
    </div>
  )
}
