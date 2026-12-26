// What the delete-space confirm says under its question (space-menu.ts): what goes, which work folder, and what stays.
import { Hint } from './controls.tsx'
import { homeName, PathLabel } from './path-label.tsx'

/** workers: how many subagents go with it. workDir: its work folder, once its first message has made one. */
export function DeleteSpaceBody({ workers, workDir }: { workers: number; workDir?: string }) {
  const whose = workers ? `Its messages and memory, and its ${workers} ${workers === 1 ? 'subagent' : 'subagents'},` : 'Its messages and memory'
  return (
    <>
      <p>{whose} are deleted from Kothar. This can't be undone.</p>
      {workDir && (
        <div className="flex min-w-0 flex-col gap-4">
          <p>
            Its work folder goes too, with everything in it. Uncommitted work in its git worktrees is saved on a git branch first, except files git
            ignores.
          </p>
          {/* Cut from the left if it doesn't fit, so the folder itself always shows; the whole path is in the tooltip. */}
          <Hint text={workDir}>
            <span className="w-fit max-w-full">
              <PathLabel path={homeName(workDir)} />
            </span>
          </Hint>
        </div>
      )}
      <p>Your own folders and files stay on disk.</p>
    </>
  )
}
