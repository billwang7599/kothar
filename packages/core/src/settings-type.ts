// What settings.json holds, as saved: types only, and nothing it imports leads back here, so any module can take the
// settings without a cycle. settings-file.ts reads and writes the file; settings.ts changes Kothar's own settings.
import type { SavedEngineTools } from './engine-tools.ts'
import type { ModelSettings } from './models.ts'
import type { AcpAgent, GitMode, OpenWith, PermissionProfile, PermissionSwitches, SavedSetupNotice } from './shared.ts'

export type Settings = PermissionSwitches &
  ModelSettings & {
    // Other apps' global instruction files (~/.claude/CLAUDE.md, ~/.codex/AGENTS.md, ~/.gemini/GEMINI.md) linked by
    // Import from your setup: given to every chat after the global AGENTS.md, read live, never written (context.ts).
    linkedInstructions?: string[]
    extensions?: Record<string, Record<string, unknown>>
    // The version of each extension's saved settings (Extension.settingsVersion), once one has been migrated.
    extensionVersions?: Record<string, number>
    // What the user said about each extension's extra download, by extension (setup-notices.ts).
    setupNotices?: Record<string, SavedSetupNotice>
    workFolder?: string
    // The master switch for community extensions; off unless the user turned it on.
    communityExtensions?: boolean
    // The Marketplace's switch: absent or true, the user can browse and install from it; false, it's closed.
    marketplace?: boolean
    // The terminal Open in Terminal uses: 'auto' or absent for the system's, else one of MAC_TERMINALS by id.
    terminal?: string
    // What code and text file links open with: absent for the system's default app, 'terminal' for a terminal at the
    // file's folder, 'custom' for editorCommand, else an EDITORS id. Other files open in the system's default app.
    editor?: string
    // The user's own command for files, with {file}, {line} and {col}.
    editorCommand?: string
    // What other files open with: PDFs, pictures, everything else and added file types (open-with.ts).
    openWith?: OpenWith
    // The largest attachment in bytes, 0 for no limit; absent, the default (shared.ts attachmentLimitOf).
    attachmentLimit?: number
    // The user's edits of extensions' prompts, by extension and prompt id (prompts.ts).
    prompts?: Record<string, Record<string, { text: string; base: string }>>
    // Settings → Agents › Subagents: what each means is in workers.ts, whose SavedWorkers is this shape.
    workers?: { start?: boolean; limit?: number; checkout?: 'shared'; pickModels?: true; instructions?: { text: string; base: string } }
    // The user's edits of Kothar's own prompts (core-prompts.ts), by id.
    corePrompts?: Record<string, { text: string; base: string }>
    // Settings → Engines → Tools: the master switches and each engine's tool choices (engine-tools.ts).
    engineTools?: SavedEngineTools
    // Settings → Engines → Add ACP agent (acp-agents.ts).
    acpAgents?: AcpAgent[]
    // Settings → Permissions → Profiles (profiles.ts): the user's own, and the one new spaces start on.
    permissionProfiles?: PermissionProfile[]
    defaultProfile?: string
    // Settings → General → More → Where agents edit git folders. Absent only before the first open (openSettings).
    gitMode?: GitMode
    // Where agents edit's migrations done (git-mode-migration.ts): 1 once older installs moved to In the folder.
    gitModeVersion?: number
    // The one-time notice of that move, until dismissed: how many spaces stayed on their copy to keep its work.
    gitModeNotice?: { kept: number }
    // Settings → Appearance → Show token counts: true to show ≈token counts, absent for hidden (the default). While
    // hidden, an extension's host.estimateTokens returns undefined, so its counts hide too.
    showTokens?: boolean
    // Settings → General → More → Debug mode: true to show background errors that retry on their own
    // (debug-notice.ts); absent for off (the default), when they're only logged.
    debugMode?: boolean
    // Settings → Permissions → Spaces can see each other: false while off; absent for on (the default). On, a space's
    // agent can list, read, search and message the other spaces (reach.ts, space-messages.ts).
    spacesSeeEachOther?: boolean
    // First-run setup (setup.note): done once gone through to the end (it makes no space); extensions, what the user
    // did with community extensions there ('on', or 'installed', which stays), so Home's first welcome doesn't suggest
    // them again. Kept here, not in the window's storage, so an empty main folder is never set up.
    setup?: { done?: boolean; extensions?: 'on' | 'installed' }
    // Git and Notes leaving Kothar for the Marketplace (moved-out.ts): 1 once looked at, and which of them an older
    // install had on, offered in a notice until installed or dismissed.
    movedOutVersion?: number
    movedOut?: string[]
  }
