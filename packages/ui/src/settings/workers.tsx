// Settings → Agents: how agents work. About you (the global AGENTS.md, as in every chat's Context), Workers (part of Kothar, not an extension: whether agents may start them, how many
// one chat runs at once, extensions' workers too), the models they use, and Setups; then, under Advanced, what a chat takes from the chats
// above it by default, and Kothar's own prompts with what chats that may start workers are told.
import { CONTEXT_SECTIONS, type ClientMessage, type PromptInfo, type WorkersSettings } from '@kothar/core/shared'
import { SECTIONS } from '../context-panel.tsx'
import { Button, CHAT_NOUN, Switch } from '../controls.tsx'
import { SetupsPage } from '../setups-page.tsx'
import { ExtensionSettingRow, promptAnchor, PromptRow } from './extensions.tsx'
import { ModelListsSection } from './models.tsx'
import { Advanced, Section, SettingRow } from './rows.tsx'
import { ANCHORS, promptsOnly, settingAnchor } from './search.ts'
import type { PageProps } from './types.ts'

export const WORKERS_INTRO = 'A subagent is a chat started below another for one task, which reports back when it ends.'
const WORKERS_MORE = 'Agents start them, and extensions start them for their own work, such as Research’s searches.'

const LIMIT = {
  key: 'limit',
  label: 'Max running per chat',
  description: 'How many subagents one chat runs at once, its agent’s and its extensions’ together. More wait for a slot. Leave empty for no limit.',
  type: 'number',
  default: 4,
  min: 1,
  integer: true,
  empty: { value: -1, placeholder: 'No limit' },
} as const

export const LIMIT_HINT = 'More at once uses more disk space and more of your usage limits. New installs start at 2.'

type Props = { workers?: WorkersSettings; connected: boolean; send: (m: ClientMessage) => void }

function WorkersSection({ workers, connected, send }: Props) {
  if (!workers) return null
  return (
    <Section id={ANCHORS.workers} title="Subagents" hint={WORKERS_INTRO} more={WORKERS_MORE}>
      <SettingRow
        id={settingAnchor('workers', 'start')}
        name="Let agents start subagents"
        hint="Off: agents can’t start subagents and aren’t told about them."
        more="Extensions can still start subagents for their own work."
      >
        <Switch
          label="Let agents start subagents"
          checked={workers.start}
          disabled={!connected}
          onChange={(start) => send({ type: 'workers.set', start })}
        />
      </SettingRow>
      <SettingRow
        id={settingAnchor('workers', 'worktree')}
        name="Own copy per subagent"
        hint="Each subagent gets its own branch and copy of each git folder, so subagents never clash."
        more="Its changes wait in its report to be merged or discarded. Off: subagents share the space’s checkout. Only for git folders agents edit on a separate branch (Settings → General → Where agents edit): in a folder edited in place, subagents share the folder."
      >
        <Switch
          label="Own copy per subagent"
          checked={workers.ownCheckouts}
          disabled={!connected}
          onChange={(ownCheckouts) => send({ type: 'workers.set', ownCheckouts })}
        />
      </SettingRow>
      <ExtensionSettingRow
        id={settingAnchor('workers', 'limit')}
        setting={LIMIT}
        value={workers.limit}
        disabled={!connected}
        save={(limit) => {
          // 0 would let no worker run, so an extension's would wait forever: Let agents start workers is the switch.
          if (typeof limit === 'number' && limit !== 0) send({ type: 'workers.set', limit })
        }}
      />
    </Section>
  )
}

const SETUPS_HINT =
  `A setup is a saved model, thinking level, extensions and instructions for a kind of job. Pick one for a ${CHAT_NOUN.one} ` +
  'in its General tab; a lead can also start a worker with one by name. What a setup leaves out follows Settings.'

const CONTEXT_HINT =
  `What a ${CHAT_NOUN.one} uses from the global AGENTS.md and the chats above it, unless you switch it in its Context ` +
  'panel. Its own AGENTS.md, folders and files always start on.'

export const CORE_PROMPTS_INTRO = 'Kothar’s own prompts, sent with every message of the chats they apply to.'

const WORKER_MODELS_HINT = 'The models subagents run, first that can run first. Empty, they use the Chat list.'
const WORKER_MODELS_MORE = 'Every list is in Engines › Models.'

function WorkerModels({ engines, modelLists, extensions, connected, send, openPage }: PageProps) {
  return (
    <Section
      id={ANCHORS.workerModels}
      title="Subagent models"
      hint={WORKER_MODELS_HINT}
      more={WORKER_MODELS_MORE}
      plain
      action={
        openPage && (
          <Button size="small" variant="ghost" onClick={() => openPage(`engines#${ANCHORS.models}`)}>
            All model lists…
          </Button>
        )
      }
    >
      {engines.some((e) => e.enabled) ? (
        <ModelListsSection
          engines={engines}
          lists={modelLists}
          extensions={extensions}
          connected={connected}
          send={send}
          roles={['workers']}
          anchorOf={(role) => settingAnchor('agents-models', role)}
        />
      ) : (
        <p className="text-sm text-muted">Turn on an engine to pick models.</p>
      )}
    </Section>
  )
}

export function AgentsPage(props: PageProps) {
  const { workers, setups = [], setupSave, engines, extensions, contextDefaults, corePrompts = [], connected, send } = props
  return (
    <>
      <WorkersSection workers={workers} connected={connected} send={send} />
      <WorkerModels {...props} />
      <Section id={ANCHORS.setups} title="Setups" hint={SETUPS_HINT} plain>
        <SetupsPage setups={setups} engines={engines} extensions={extensions} connected={connected} send={send} saved={setupSave} />
      </Section>
      <Advanced page="agents">
        <Section id={ANCHORS.context} title="Context from above" hint={CONTEXT_HINT}>
          {CONTEXT_SECTIONS.map((section) => (
            <SettingRow
              key={section}
              id={settingAnchor('context', section)}
              name={SECTIONS[section].label}
              hint={SECTIONS[section].inherited}
            >
              <Switch
                label={`${SECTIONS[section].label} from above on by default`}
                checked={contextDefaults[section]}
                disabled={!connected}
                onChange={(enabled) => send({ type: 'context.setDefault', section, enabled })}
              />
            </SettingRow>
          ))}
        </Section>
        <Section id={ANCHORS.prompts} title="Prompts" hint={CORE_PROMPTS_INTRO} plain>
          {workers && (
            <PromptRow
              prompt={workers.instructions}
              anchor={`prompt-workers-${workers.instructions.id}`}
              disabled={!connected || !workers.start}
              save={(text) => send({ type: 'workers.prompt.set', ...(text !== undefined && { text }) })}
            />
          )}
          <CorePrompts prompts={corePrompts} connected={connected} send={send} />
          {extensions.filter(promptsOnly).map((extension) => (
            <section key={extension.id} aria-label={extension.name} className="flex flex-col">
              <h3 className="pt-12 text-ui font-semibold">{extension.name}</h3>
              {extension.prompts!.map((prompt) => (
                <PromptRow
                  key={prompt.id}
                  prompt={prompt}
                  anchor={promptAnchor(extension.id, prompt.id)}
                  disabled={!connected}
                  save={(text) => send({ type: 'extension.prompt.set', extensionId: extension.id, promptId: prompt.id, ...(text !== undefined && { text }) })}
                />
              ))}
            </section>
          ))}
        </Section>
      </Advanced>
    </>
  )
}

// Kothar's own prompts, such as the intro to "What you can use". Each has an id (prompt-kothar-<prompt>) that the
// Inspector's Edit links scroll to.
function CorePrompts({ prompts, connected, send }: { prompts: PromptInfo[]; connected: boolean; send: (m: ClientMessage) => void }) {
  return prompts.map((prompt) => (
    <PromptRow
      key={prompt.id}
      prompt={prompt}
      anchor={`prompt-kothar-${prompt.id}`}
      disabled={!connected}
      save={(text) => send({ type: 'corePrompt.set', id: prompt.id, ...(text !== undefined && { text }) })}
    />
  ))
}
