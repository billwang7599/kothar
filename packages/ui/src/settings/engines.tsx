// Settings → Engines: Get started until first run is done, each engine's switch and status with the ACP agents the user added (Edit, Remove,
// Add ACP agent), the accounts of the engines that are on with Account rotation's state, the model lists, then (under Advanced) each engine's
// built-in tools.
import { useState } from 'react'
import type { EngineAccounts, EngineInfo, ModelRow } from '@kothar/core/shared'
import { Button, CHAT_NOUN, confirm, GROUP, Switch } from '../controls.tsx'
import { CheckAgainButton, EngineStatus, InstallCommand, readiness, useCheckAgain } from '../engine-state.tsx'
import { setUpDone } from '../get-started.tsx'
import { engineName, type ChatView } from '../state.ts'
import { EngineAccountsSection } from './accounts.tsx'
import { AcpAgentActions, AcpAgentForm, AddAcpAgent } from './acp-agents.tsx'
import { ENGINE_TOOLS_OFF, EngineToolsMaster, EngineToolsSections } from './engine-tools.tsx'
import { ModelListsSection, SummaryModelRow } from './models.tsx'
import { Advanced, NavRow, Section, SettingRow } from './rows.tsx'
import { optionsId } from './extensions.tsx'
import { ACCOUNT_ROTATION, ANCHORS, settingAnchor } from './search.ts'
import type { PageProps } from './types.ts'

const ACCOUNTS_HINT = 'Each engine runs as its Active account. Accounts show while their engine is on.'
const ACCOUNTS_MORE = 'The Active account is one saved here, or whoever the engine itself is signed in as.'
const MODELS_HINT = 'Each list runs its first model that can run, on any engine.'
const MODELS_MORE =
  `If that engine is off or stops offering it, the next one runs. A ${CHAT_NOUN.one}'s own pick in its message box comes first.`

// Only engines, connected and send are needed; the rest show once given.
type Props = Pick<PageProps, 'engines' | 'connected' | 'send'> & Partial<PageProps>

export function EnginesPage({ engines, accounts = [], engineTools, modelLists = { chat: [], workers: [] }, memory, extensions, chats = [], connected, send, openGetStarted, openPage }: Props) {
  // The added agent whose form is open.
  const [editing, setEditing] = useState<string>()
  const check = useCheckAgain(engines, send)
  const anyOn = engines.some((e) => e.enabled)
  const shownAccounts = engines.flatMap((e) => (e.enabled ? accounts.filter((a) => a.engine === e.id) : []))
  const rotation = extensions?.find((e) => e.id === ACCOUNT_ROTATION)
  return (
    <>
      {openGetStarted && !setUpDone(engines, accounts, chats) && (
        <div className={GROUP}>
          <SettingRow id={ANCHORS.getStarted} name="Get started" description="Install and sign in to an engine, then make your first space.">
            <Button onClick={openGetStarted}>Open…</Button>
          </SettingRow>
        </div>
      )}
      {engineTools && !engineTools.enabled && <p className="pt-12 text-sm text-amber">{ENGINE_TOOLS_OFF} Turn them back on under Advanced.</p>}
      <Section id={ANCHORS.engines} title="Engines" hint="Kothar only starts the engines you turn on here." plain>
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
        <div className="pt-8">
          <AddAcpAgent connected={connected} send={send} />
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
        {rotation && (
          <div className={`${GROUP} mt-12`}>
            <NavRow
              id={ANCHORS.accountRotation}
              openId={optionsId(ACCOUNT_ROTATION)}
              name="Usage limits"
              summary={
                rotation.enabled
                  ? 'On. At a usage limit, the engine moves to the next account you picked in Options.'
                  : 'Off. A turn that hits a usage limit stops.'
              }
              open={openPage && (() => openPage(`extension:${ACCOUNT_ROTATION}`))}
            />
          </div>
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
            after={<SummaryModelRow engines={engines} memory={memory} connected={connected} send={send} />}
          />
        ) : (
          <p className="text-sm text-muted">Turn on an engine to pick models.</p>
        )}
      </Section>
      {engineTools && (
        <Advanced page="engines" note={engineTools.enabled ? undefined : 'Engine tools off'}>
          <div id={ANCHORS.engineTools} className="flex scroll-mt-12 flex-col">
            <EngineToolsMaster settings={engineTools} connected={connected} send={send} />
            <EngineToolsSections settings={engineTools} engines={engines} connected={connected} send={send} />
          </div>
        </Advanced>
      )}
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
  ].join('\n')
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
      name={
        <span>
          {name}
          {name !== engine.id && <span className="ml-6 font-mono text-sm text-faint">{engine.id}</span>}
        </span>
      }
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
