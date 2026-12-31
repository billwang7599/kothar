// Settings → Engines: Setup (reopens the setup screen on Pick your AI) until first run is done, each engine's switch and status with the ACP agents the user added (Edit, Remove,
// the accounts of the engines that are on, and the Chat model list. Under More: the other model lists, and Add ACP agent. Each engine's
// built-in tools are on Tools and context (tools-page.tsx).
import { useState } from 'react'
import type { EngineAccounts, EngineInfo, ModelRow } from '@kothar/core/shared'
import { Button, CHAT_NOUN, confirm, GROUP, Switch } from '../controls.tsx'
import { CheckAgainButton, EngineStatus, InstallCommand, readiness, useCheckAgain } from '../engine-state.tsx'
import { setUpDone } from '../setup-parts.tsx'
import { engineName, modelRolesOf, type ChatView } from '../state.ts'
import { EngineAccountsSection } from './accounts.tsx'
import { AcpAgentActions, AcpAgentForm, AddAcpAgent } from './acp-agents.tsx'
import { ENGINE_TOOLS_OFF } from './engine-tools.tsx'
import { ModelListsSection, otherModels, SummaryModelRow, SummaryProblem } from './models.tsx'
import { Advanced, Section, SettingRow } from './rows.tsx'
import { ANCHORS, revealSetting, settingAnchor } from './search.ts'
import type { PageProps } from './types.ts'

const ACCOUNTS_HINT = 'Each engine runs as its active account. Accounts show while their engine is on.'
const ACCOUNTS_MORE = 'The active account is one saved here, or whoever the engine itself is signed in as.'
const MODELS_HINT = 'Kothar uses the first one that works.'
const MODELS_MORE =
  `If that engine is off or stops offering it, the next one runs. A ${CHAT_NOUN.one}'s own pick in its message box comes first.`
const OTHER_MODELS_HINT = 'A list with no models uses the Chat list.'

// Only engines, connected and send are needed; the rest show once given.
type Props = Pick<PageProps, 'engines' | 'connected' | 'send'> & Partial<PageProps>

export function EnginesPage({ engines, accounts = [], engineTools, modelLists = { chat: [], workers: [] }, memory, extensions, chats = [], workFolder, connected, send, openSetup }: Props) {
  // The added agent whose form is open.
  const [editing, setEditing] = useState<string>()
  const check = useCheckAgain(engines, send)
  const anyOn = engines.some((e) => e.enabled)
  const others = anyOn ? otherModels({ engines, lists: modelLists, extensions, memory }) : []
  const shownAccounts = engines.flatMap((e) => (e.enabled ? accounts.filter((a) => a.engine === e.id) : []))
  return (
    <>
      {openSetup && !setUpDone(engines, accounts, chats, workFolder?.setup) && (
        <div className={GROUP}>
          <SettingRow id={ANCHORS.setup} name="Setup" description="Pick your AI to get started.">
            <Button onClick={openSetup}>Open…</Button>
          </SettingRow>
        </div>
      )}
      {engineTools && !engineTools.enabled && <p className="pt-12 text-sm text-amber">{ENGINE_TOOLS_OFF} Turn them back on in Tools and context.</p>}
      {/* No "Engines" heading: it would only repeat the page title right above. */}
      <Section id={ANCHORS.engines} hint="Kothar only starts the engines you turn on here." plain>
        <div className={GROUP}>
          {engines.map((engine) => (
            <EngineRow
              key={engine.id}
              engine={engine}
              accounts={accounts.find((a) => a.engine === engine.id)}
              check={check}
              connected={connected}
              send={send}
              editing={editing === engine.id}
              setEditing={(on) => setEditing(on ? engine.id : undefined)}
              turnOff={() => turnOff(engine, { engines, chats, chatList: modelLists.chat })}
            />
          ))}
        </div>
      </Section>
      <Section id={ANCHORS.accounts} title="Accounts" hint={ACCOUNTS_HINT} more={ACCOUNTS_MORE} plain>
        {shownAccounts.length ? (
          shownAccounts.map((a) => (
            <EngineAccountsSection
              key={a.engine}
              accounts={a}
              engineName={engineName(engines.find((e) => e.id === a.engine)) || a.engine}
              connected={connected}
              send={send}
            />
          ))
        ) : (
          <p className="text-sm text-muted">Turn on an engine to manage its accounts.</p>
        )}
      </Section>
      <Section id={ANCHORS.models} title="Models" hint={MODELS_HINT} more={MODELS_MORE} plain>
        {anyOn ? (
          <ModelListsSection
            engines={engines}
            lists={modelLists}
            extensions={extensions}
            connected={connected}
            send={send}
            roles={['chat']}
          />
        ) : (
          <p className="text-sm text-muted">Turn on an engine to pick models.</p>
        )}
        {/* A model that costs usage of its own is never hidden: what else runs, by name, and a pick that can't. */}
        {others.length > 0 && (
          <p className="flex flex-wrap items-center gap-x-8 pt-8 text-sm text-muted" data-other-models>
            <span>{others.map(({ name, model }) => `${name}: ${model}`).join(' · ')}</span>
            <Button variant="ghost" size="small" className="-mx-8" onClick={() => revealSetting(ANCHORS.otherModels)}>
              Change
            </Button>
          </p>
        )}
        {anyOn && (
          <div className="pt-8 empty:hidden">
            <SummaryProblem engines={engines} memory={memory} />
          </div>
        )}
      </Section>
      <Advanced page="engines">
        {anyOn && (
          <Section id={ANCHORS.otherModels} title="Models for other work" hint={OTHER_MODELS_HINT} plain>
            <ModelListsSection
              engines={engines}
              lists={modelLists}
              extensions={extensions}
              connected={connected}
              send={send}
              roles={modelRolesOf(extensions).map((role) => role.id).filter((id) => id !== 'chat')}
              after={<SummaryModelRow engines={engines} memory={memory} connected={connected} send={send} />}
            />
          </Section>
        )}
        <Section title="Other agents">
          <AddAcpAgent connected={connected} send={send} />
        </Section>
      </Advanced>
    </>
  )
}

type RowProps = {
  engine: EngineInfo
  accounts?: EngineAccounts
  check: ReturnType<typeof useCheckAgain>
  connected: boolean
  send: PageProps['send']
  editing: boolean
  setEditing: (on: boolean) => void
  // Resolves true when the engine may go off: at once, or once the user confirms.
  turnOff: () => Promise<boolean>
}

type InUse = { engines: EngineInfo[]; chats: ChatView[]; chatList: ModelRow[] }

const offers = (engines: EngineInfo[], row: ModelRow, without?: string) =>
  row.engine !== without && !!engines.find((e) => e.id === row.engine && e.enabled && e.models?.some((m) => m.id === row.model))

/** The first model the Chat list runs once `without` is off: its label, or undefined when none is left. */
function nextModel({ engines, chatList }: InUse, without: string) {
  const row = chatList.find((r) => offers(engines, r, without))
  if (!row) return undefined
  const engine = engines.find((e) => e.id === row.engine)
  const model = engine?.models?.find((m) => m.id === row.model)
  return `${model?.label ?? row.model} on ${engineName(engine)}`
}

const listed = (names: string[]) =>
  names.length <= 3 ? names.join(', ').replace(/, ([^,]*)$/, ' and $1') : `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`

/**
 * Turning off an engine asks first only when it's in use: chats are running on it, or it runs the Chat list's first
 * model. Running turns finish; after that, chats following their list move to its next model.
 */
async function turnOff(engine: EngineInfo, use: InUse) {
  const running = use.chats.filter((c) => c.engine === engine.id && c.status !== 'idle')
  const leads = use.chatList.find((r) => offers(use.engines, r))?.engine === engine.id
  if (!running.length && !leads) return true
  const name = engineName(engine)
  const next = nextModel(use, engine.id)
  const body = [
    ...(running.length
      ? [`${listed(running.map((c) => `“${c.name}”`))} ${running.length === 1 ? 'is' : 'are'} running on it. Their turns finish first.`]
      : []),
    next
      ? `Chats that follow the Chat model list use ${next} next. A chat set to a ${name} model of its own can't send until you pick another.`
      : `No other model in the Chat list is on, so chats can't send until you turn an engine on or add a model.`,
  ].join('\n\n')
  return confirm({ text: `Turn off ${name}?`, body, ok: 'Turn off', danger: true })
}

function EngineRow({ engine, accounts, check, connected, send, editing, setEditing, turnOff }: RowProps) {
  const { acp } = engine
  const name = acp?.name ?? engineName(engine)
  const state = readiness(engine, accounts)
  const missing = state === 'missing'
  return (
    <SettingRow
      id={settingAnchor('engine', engine.id)}
      name={name}
      description={<EngineStatus state={state} detail={engine.detail} />}
      below={
        acp && editing ? (
          <AcpAgentForm agent={acp} connected={connected} send={send} done={() => setEditing(false)} />
        ) : missing ? (
          <div className="flex flex-wrap items-center gap-8">
            {engine.install && (
              <div className="min-w-[min(260px,100%)] flex-1">
                <InstallCommand engine={engine} />
              </div>
            )}
            <CheckAgainButton check={check} connected={connected} />
          </div>
        ) : undefined
      }
    >
      {acp && <AcpAgentActions agent={acp} connected={connected} send={send} edit={() => setEditing(true)} />}
      <Switch
        label={`${name} on`}
        checked={engine.enabled}
        disabled={!connected}
        onChange={async (enabled) => {
          if (enabled || (await turnOff())) send({ type: 'engine.setEnabled', engine: engine.id, enabled })
        }}
      />
    </SettingRow>
  )
}
