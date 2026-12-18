// Settings → Agents: how agents work. About you (the global AGENTS.md, as in every chat's Context), Workers (part of Kothar, not an extension: whether agents may start them, how many
// one chat runs at once, extensions' workers too), and the models they use; then, under Advanced, what a chat takes from the chats
// above it by default, and Kothar's own prompts with what chats that may start workers are told.
import { type ClientMessage, type ContextItem, type ExtensionInfo, type PromptInfo, type WorkersSettings } from '@kothar/core/shared'
import { AboutYouEditor } from '../context-panel.tsx'
import { Button, Hint, Switch } from '../controls.tsx'
import { ExtensionSettingRow, promptAnchor, PromptRow } from './extensions.tsx'
import { ModelListsSection } from './models.tsx'
import { Advanced, Section, SettingRow } from './rows.tsx'
import { PartSections } from './parts.tsx'
import { ANCHORS, PARTS_PAGE, placeOf, settingAnchor } from './search.ts'
import type { PageProps } from './types.ts'

export const WORKERS_INTRO = 'A subagent is a chat started below another for one task, which reports back when it ends.'
const WORKERS_MORE = 'Agents start them, and extensions start them for their own work, such as Research’s searches.'

const LIMIT = {
  key: 'limit',
  label: 'Max running per chat',
  description: 'How many subagents one chat runs at once, its agent’s and its extensions’ together. More wait for a slot. Leave empty for no limit.',
  type: 'number',
  default: 2,
  min: 1,
  integer: true,
  empty: { value: -1, placeholder: 'No limit' },
} as const

/** What the switch does; what Off means goes under ⓘ, so the line never reads as the switch's state. */
export const START_HINT = 'Agents can hand a task to a subagent and keep going while it works.'
const START_MORE = 'Off: agents can’t start subagents and aren’t told about them. Extensions can still start subagents for their own work.'

export const LIMIT_HINT = 'More at once uses more disk space and more of your usage limits. New installs start at 2.'
const LIMIT_MORE = 'Each subagent may get its own worktree of the repo on disk, and runs its own session on your login.'

/** The section's kicker already names it, so the line says only what it is. */
export const ABOUT_YOU_HINT = 'What every agent in every chat is told first.'
const ABOUT_YOU_MORE = 'Kept in the global AGENTS.md, and edited only here.'

export const PICK_MODELS_HINT = 'Agents can choose the model for each subagent they start.'
const PICK_MODELS_MORE = 'From the models your engines offer. Off: subagents run on Subagent models, or the models of the job they’re given.'

type Props = { workers?: WorkersSettings; connected: boolean; send: (m: ClientMessage) => void }

function WorkersSection({ workers, connected, send }: Props) {
  if (!workers) return null
  return (
    <Section id={ANCHORS.workers} title="Subagents" hint={WORKERS_INTRO} more={WORKERS_MORE}>
      <SettingRow
        id={settingAnchor('workers', 'start')}
        name="Let agents start subagents"
        hint={START_HINT}
        more={START_MORE}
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
        name="Own worktree per subagent"
        hint="Each subagent gets its own branch and worktree of each git folder, so subagents never clash."
        more="Its changes wait in its report to be merged or discarded. Its worktree starts from the last commit, so edits you haven’t committed aren’t in it. Off: subagents work where the agent does, in the folder or the space’s branch."
      >
        <Switch
          label="Own worktree per subagent"
          checked={workers.ownCheckouts}
          disabled={!connected}
          onChange={(ownCheckouts) => send({ type: 'workers.set', ownCheckouts })}
        />
      </SettingRow>
      <SettingRow
        id={settingAnchor('workers', 'models')}
        name="Agents pick models"
        hint={PICK_MODELS_HINT}
        more={PICK_MODELS_MORE}
      >
        <Switch
          label="Agents pick models"
          checked={workers.pickModels}
          disabled={!connected || !workers.start}
          onChange={(pickModels) => send({ type: 'workers.set', pickModels })}
        />
      </SettingRow>
      <ExtensionSettingRow
        id={settingAnchor('workers', 'limit')}
        setting={LIMIT}
        hint={LIMIT_HINT}
        more={LIMIT_MORE}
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

export const CORE_PROMPTS_INTRO = 'Kothar’s own prompts, sent with every message of the chats they apply to.'
const CORE_PROMPTS_MORE = 'Your edit is sent instead of the default; the Inspector shows where each is sent.'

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

/** A linked file's home-relative path, such as ~/.claude/CLAUDE.md. */
const homeName = (path: string) => path.replace(/^\/(?:Users|home)\/[^/]+(?=\/)/, '~')
export const LINKED_TITLE = 'Also from your other apps'

/**
 * Instruction files linked from other apps by Import from your setup (~/.claude/CLAUDE.md and the like): every agent
 * gets them after About you, read fresh each message. Kothar never changes them, so each is edited where it lives;
 * Unlink stops sending it.
 */
function LinkedFiles({ files, disabled, send }: { files: ContextItem[]; disabled: boolean; send: (m: ClientMessage) => void }) {
  if (!files.length) return null
  return (
    <section className="flex flex-col gap-4 pt-4" aria-label={LINKED_TITLE}>
      <h3 className="text-sm font-medium text-muted">{LINKED_TITLE}</h3>
      <ul className="flex flex-col">
        {files.map((file) => (
          <li key={file.path} className="flex min-h-26 min-w-0 items-center gap-8" data-linked-file>
            <Hint text={file.path} whenCut>
              <span className="min-w-0 flex-1 truncate font-mono text-sm">{homeName(file.path)}</span>
            </Hint>
            {file.missing && <span className="shrink-0 rounded-full bg-amber/10 px-8 py-2 text-xs text-amber">Not found</span>}
            <Button size="small" variant="ghost" disabled={disabled} onClick={() => send({ type: 'instructions.unlink', path: file.path })}>
              Unlink
            </Button>
          </li>
        ))}
      </ul>
    </section>
  )
}

// A part's prompts that aren't drawn under one of its settings.
const ownPrompts = (extension: ExtensionInfo) =>
  (extension.prompts ?? []).filter((prompt) => !extension.settings.some((setting) => setting.key === prompt.setting))

export function AgentsPage(props: PageProps) {
  const { workers, extensions, corePrompts = [], connected, send } = props
  return (
    <>
      <Section id={ANCHORS.aboutYou} title="About you" hint={ABOUT_YOU_HINT} more={ABOUT_YOU_MORE} plain>
        <AboutYouEditor item={props.aboutYou} disabled={!connected} send={send} />
        <LinkedFiles files={props.linked ?? []} disabled={!connected} send={send} />
      </Section>
      <WorkersSection workers={workers} connected={connected} send={send} />
      <WorkerModels {...props} />
      <PartSections {...props} />
      <Advanced page="agents">
        <Section id={ANCHORS.prompts} title="Prompts" hint={CORE_PROMPTS_INTRO} more={CORE_PROMPTS_MORE} plain>
          {workers && (
            <PromptRow
              prompt={workers.instructions}
              anchor={`prompt-workers-${workers.instructions.id}`}
              disabled={!connected || !workers.start}
              save={(text) => send({ type: 'workers.prompt.set', ...(text !== undefined && { text }) })}
            />
          )}
          <CorePrompts prompts={corePrompts} connected={connected} send={send} />
          {/* Each part of Kothar shown on Agents (Home, Plan, Processes…): its prompts, under its name. */}
          {/* A prompt drawn under its setting (ExtensionPrompt.setting) is in the part's section instead. */}
          {extensions.map((extension) => ({ extension, prompts: placeOf(extension)?.page === PARTS_PAGE ? ownPrompts(extension) : [] })).filter(({ prompts }) => prompts.length).map(({ extension, prompts }) => (
            <section key={extension.id} aria-label={`${extension.name} prompts`} className="flex flex-col">
              <h3 className="pt-12 text-ui font-semibold">{extension.name}</h3>
              {prompts.map((prompt) => (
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
