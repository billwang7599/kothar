// The folders panel's body (chat/space-folders.tsx): the space's folders and files, the Add row, its work folder and
// install command. Loaded with the panel, not at launch.
import { AddRow, distinctNames, DropFailed, NO_PATHS, OWN_SOURCE, PathRow, SetupScriptRow, WorkFolderRow, type DropFailure } from '../context-panel.tsx'
import { lineOf } from '../state.ts'
import { FOLDERS_TITLE, type SpaceFoldersProps } from './space-folders.tsx'

/** The panel's body: the folders and files, the Add row, then the work folder and install command as quiet rows. */
export function FoldersBody(props: SpaceFoldersProps & { failures?: DropFailure[]; dismiss?: (path: string) => void }) {
  const { chat, chats, items, readOnly, connected, send, pickers, failures = [], dismiss = () => {} } = props
  const locked = readOnly || !connected
  const line = lineOf(chats, chat)
  const space = line.at(-1) ?? chat
  // The space's work folder, once its first message has picked one.
  const workDir = space.workDir
  const ownLabel = OWN_SOURCE[chat.parentId ? 'subagent' : 'space']
  // It runs in a worktree of the space's folder, so it waits for one, unless a command is set already.
  const installs = !chat.parentId && (chat.folders.length > 0 || !!chat.setupScript)
  const pathItems = (items ?? []).filter((item) => item.section !== 'agents')
  const missing = pathItems.filter((item) => item.missing).length
  const nameOf = (id: string) => chats.find((c) => c.id === id)?.name ?? id
  return (
    // 12 px between the heading, the list and the quiet rows.
    <div className="flex flex-col gap-12 py-12 pl-12" data-folders-body>
      <h2 className="px-8 pr-12 text-ui font-semibold">
        {FOLDERS_TITLE}
        {missing > 0 && <span className="font-normal text-amber"> · {missing} not found</span>}
      </h2>
      {failures.map((failure) => (
        <DropFailed key={failure.path} failure={failure} dismiss={() => dismiss(failure.path)} />
      ))}
      <div className="flex flex-col pr-12">
        {(['folders', 'files'] as const).map((section) => {
          const listed = pathItems.filter((item) => item.section === section)
          const names = distinctNames(listed.map((i) => i.path))
          return (
            <div key={section} className="flex flex-col" data-path-list={section}>
              {listed.map((item) => (
                <PathRow
                  key={item.path}
                  item={item}
                  chatId={chat.id}
                  source={nameOf(item.from)}
                  ownLabel={ownLabel}
                  readOnly={locked}
                  send={send}
                  worktree={item.git ? chats.find((c) => c.id === item.from)?.worktrees?.[item.path] : undefined}
                  terminalErrors={props.terminalErrors}
                  connected={connected}
                  place={listed.filter((i) => i.from === chat.id).indexOf(item)}
                  name={names.get(item.path)}
                />
              ))}
            </div>
          )
        })}
        {items && !pathItems.length && <p className="px-8 text-sm text-faint">{chat.worker ? 'No folders or files.' : NO_PATHS}</p>}
        {/* A subagent works for one session, which has its folders from the start: one added now would never reach it. */}
        {!chat.worker && <AddRow chatId={chat.id} disabled={locked} send={send} pickers={pickers} />}
      </div>
      {(workDir || installs) && (
        <div className="flex flex-col gap-2 pr-12">
          {workDir && <WorkFolderRow chatId={chat.id} path={workDir} disabled={!connected} send={send} errors={props.terminalErrors} />}
          {installs && <SetupScriptRow chatId={chat.id} script={chat.setupScript ?? ''} disabled={locked} send={send} />}
        </div>
      )}
    </div>
  )
}
