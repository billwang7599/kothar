// Local models under an engine's accounts in Settings: the form that adds or edits the one model server (Ollama, LM Studio,
// llama.cpp, vLLM), and its row, with what the last check found. Kothar reads the server only when Save or Check again is
// clicked (core local-server.ts).
import { useState, type ReactNode } from 'react'
import { Server } from 'lucide-react'
import type { ClientMessage, LocalModelsState } from '@kothar/core/shared'
import { confirm, ErrorText, Hint } from '../controls.tsx'
import { GLIDE_ROW } from '../hover-glide.tsx'
import { MoreMenu, type MenuEntry } from '../menu.tsx'
import { onPairedDevice } from '../paired-device.ts'
import { Steady } from '../steady.tsx'
import { Text } from '../text-row.tsx'
import { AddForm, PICK, ROW, ROW_ACTION } from './account-rows.tsx'

const DEFAULT_URL = 'http://localhost:11434'
const isOllama = (url: string) => /:11434(?:\/|$)/.test(url.trim())
// An address that means the computer it's used on, which is Kothar's, wherever this window is.
const isLoopback = (url: string) => /^(?:https?:\/\/)?(?:localhost|127(?:\.\d+){3}|\[::1\])(?:[:/]|$)/i.test(url.trim())
const hostOf = (url: string) => url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
const WHOSE_LOCALHOST = 'Here, localhost means the computer Kothar runs on.'

// An error's `commands` as code, so `ollama pull qwen3` reads as something to type.
const withCode = (text: string) => text.split(/`([^`]+)`/).map((part, i) => (i % 2 ? <code key={i} className="font-mono">{part}</code> : part))

type ServerProps = { engine: string; connected: boolean; send: (m: ClientMessage) => void }

/**
 * Adds or edits the server: its address (Ollama's filled in), and a key only for one that wants it. Save reads its models
 * and closes the form; the row shows how it went. lead: the provider picker, while adding.
 */
export function LocalServerForm({ engine, local, connected, send, done, lead }: ServerProps & { local?: LocalModelsState; done: () => void; lead?: ReactNode }) {
  const start = local?.url ?? DEFAULT_URL
  const [url, setUrl] = useState(start)
  const [key, setKey] = useState('')
  // asked: the user pressed Needs a key?, so the field it brings takes the keyboard.
  const [asked, setAsked] = useState(false)
  const wantsKey = asked || local?.needsKey === true || local?.key === true
  const save = () => send({ type: 'localModels.save', engine, url: url.trim(), ...(key.trim() && { apiKey: key.trim() }) })
  const help = (
    <span className="w-full pl-22 text-sm text-pretty text-muted" data-local-help>
      {isOllama(url)
        ? "Agents need a long context: set Context length to 64k in Ollama's settings."
        : 'Works with Ollama, LM Studio, llama.cpp, vLLM and other OpenAI-compatible servers. Give models a 64k context.'}
      {isLoopback(url) && ` ${WHOSE_LOCALHOST}`}{' '}
      {!wantsKey && (
        <button type="button" className="touch-hit text-accent" onClick={() => setAsked(true)} data-local-add-key>
          Needs a key?
        </button>
      )}
    </span>
  )
  return (
    <AddForm
      dirty={url.trim() !== start || key.trim() !== ''}
      ask="Discard this server?"
      add="Save"
      ready={connected && !!url.trim()}
      submit={save}
      done={done}
      after={help}
      aria-label="Local models"
      data-local-form
    >
      {lead}
      <input
        className="min-w-[min(200px,100%)] flex-1"
        value={url}
        placeholder={DEFAULT_URL}
        aria-label="Server address"
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        autoFocus
        onChange={(e) => setUrl(e.target.value)}
        data-local-url
      />
      {wantsKey && (
        <input
          className="w-160"
          type="password"
          value={key}
          // The saved key goes only to the address it was saved with.
          placeholder={local?.key && url.trim() === start ? 'Saved key' : 'Paste the key'}
          aria-label="Server key"
          autoComplete="off"
          spellCheck={false}
          autoFocus={asked}
          onChange={(e) => setKey(e.target.value)}
          data-local-key
        />
      )}
    </AddForm>
  )
}

/**
 * The server, under the accounts it runs beside (any of them can run its models): where it is and how many models it gave
 * the picker, then what's wrong with it, if anything. Clicking it edits it; ⋯ checks again or removes it.
 */
export function LocalServerRow({ engine, local, connected, send }: ServerProps & { local: LocalModelsState }) {
  const [editing, setEditing] = useState(false)
  if (editing) return <LocalServerForm engine={engine} local={local} connected={connected} send={send} done={() => setEditing(false)} />
  const { url, saved, checking, error, noTools, short } = local
  const host = hostOf(url ?? '')
  const found = [host, `${local.models.length} model${local.models.length === 1 ? '' : 's'}`, ...(noTools ? [`${noTools.length} can't use tools`] : [])].join(' · ')
  const detail = checking ? `Checking ${host}…` : saved ? found : host || 'Not set up'
  const remove = async () => {
    if (saved && !(await confirm({ text: `Remove the local models at ${host}?`, ok: 'Remove', danger: true }))) return
    send({ type: 'localModels.remove', engine })
  }
  const items: MenuEntry[] = [
    ...(url && !checking ? [{ label: 'Check again', data: { 'data-local-check': '' }, run: () => send({ type: 'localModels.save', engine, url }) }] : []),
    { label: saved ? 'Remove…' : 'Dismiss', danger: saved === true, data: { 'data-local-remove': '' }, run: () => void remove() },
  ]
  // On another device, "Is it running?" would send people looking on the wrong one.
  const whose = error && url && isLoopback(url) && onPairedDevice() ? ` ${WHOSE_LOCALHOST}` : ''
  const line = 'w-full pr-8 pb-8 pl-30 text-sm text-pretty'
  return (
    <div className={`${ROW} flex-wrap gap-y-0`} {...GLIDE_ROW} data-local-models>
      <button type="button" className={PICK} aria-label={`Local models, ${detail}. Edit`} disabled={!connected} onClick={() => setEditing(true)} data-local-edit>
        <span className="grid w-14 shrink-0 place-items-center text-muted" aria-hidden>
          <Server size={14} strokeWidth={2} />
        </span>
        <span className="flex flex-1 flex-col text-pieces">
          <Text kind="name" className="font-medium">
            Local models
          </Text>
          <Hint text={noTools && !checking ? `Left out, as they can't use tools: ${noTools.join(', ')}` : ''}>
            <Text kind="name" className="text-sm text-muted" data-local-detail>
              {saved ? <Steady room={found}>{detail}</Steady> : detail}
            </Text>
          </Hint>
        </span>
      </button>
      <div className={`shrink-0 ${ROW_ACTION}`} data-row-action>
        <MoreMenu label="More for Local models" disabled={!connected} items={items} />
      </div>
      {/* Both stay while Kothar checks again, so the rows below don't jump up and back. */}
      {error ? (
        <div className={line} role="alert" data-local-error>
          <ErrorText>
            {withCode(error)}
            {whose}
          </ErrorText>
        </div>
      ) : (
        short && (
          <p className={`${line} text-amber`} role="alert" data-local-short>
            {shortContext(short, local.ollama)}
          </p>
        )
      )}
    </div>
  )
}

function shortContext({ model, tokens, ownLimit }: NonNullable<LocalModelsState['short']>, ollama?: true) {
  const only = `${tokens.toLocaleString()} tokens, too few for agents.`
  if (ownLimit) return `${model} is set to only ${only} Raise its num_ctx to 65536 or pick another model.`
  if (ollama) return `Ollama gives ${model} only ${only} Set Context length to 64k in Ollama's settings, then check again.`
  return `The server gives ${model} only ${only} Give it a 64k context, then check again.`
}
