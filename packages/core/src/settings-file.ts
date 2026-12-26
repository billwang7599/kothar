// The garage's settings.json (design rule 9): reading it when Kothar starts, with the defaults and moves an older one
// needs, and writing a new install's. What it holds is settings-type.ts; settings.ts changes Kothar's own settings.
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { GIT_MODE_VERSION } from './git-mode-migration.ts'
import { moveBackIn, MOVED_OUT_VERSION, moveOut } from './moved-out.ts'
import type { Settings } from './settings-type.ts'
import { EARLIER_GIT_MODE, NEW_INSTALL_GIT_MODE, profileOf } from './shared.ts'
import { readSaved, writeFileAtomic } from './util.ts'
import { NEW_INSTALL_WORKER_LIMIT } from './workers.ts'

/**
 * The garage's settings.json, read once; save writes the same object back. Older settings are moved and saved.
 * One that won't parse (cut off by a crash before saves were safe, or a hand edit) stops the core with an error naming
 * it, and is left as it is: starting on defaults would quietly change the user's permissions, engines and folders, and
 * the next save would write over what they could still recover.
 */
export function openSettings(garage: string) {
  const file = join(garage, 'settings.json')
  const existed = existsSync(file)
  // context: Settings' "Context from above" defaults, gone with the per-chat switches; dropped with the next save.
  const { context: _defaults, ...saved } = readSaved(file, 'with default settings')
  const settings: Settings = { engines: {}, ...saved }
  const save = () => writeFileAtomic(file, JSON.stringify(settings, null, 2) + '\n')
  // A garage from before Where agents edit was on worktrees. Written with the next save; until then the core reads an
  // absent one the same way. The core then moves it to In the folder once (git-mode-migration.ts).
  if (existed && settings.gitMode === undefined) settings.gitMode = EARLIER_GIT_MODE
  // Git and Notes left for the Marketplace: written with the next save, and worked out the same way until then.
  moveOut(settings, existed)
  // Home came back into Kothar: it's no longer offered from the Marketplace.
  moveBackIn(settings)
  return { settings, save }
}

/**
 * A new install (no settings.json yet) starts on a built-in permission profile, so the message box's shield reads its
 * name rather than Custom, at the new-install subagent limit (an older garage with none saved keeps running 4), and
 * edits git folders in place.
 * Its extensions' settings start at their current version (settingsVersion): a new garage has nothing saved to
 * migrate, so it gets each setting's default, where an existing one's migrateSettings can keep what it had (such as a
 * default that changed for new installs only). An existing garage keeps what it has.
 */
export function seedNewInstall(garage: string, profile: string, extensions: readonly { id: string; settingsVersion?: number }[] = []) {
  const file = join(garage, 'settings.json')
  const builtIn = profileOf(profile)
  if (existsSync(file) || !builtIn) return
  mkdirSync(garage, { recursive: true })
  const workers: Settings['workers'] = { limit: NEW_INSTALL_WORKER_LIMIT }
  const versions = Object.fromEntries(extensions.flatMap(({ id, settingsVersion }) => (settingsVersion ? [[id, settingsVersion]] : [])))
  const extensionVersions = Object.keys(versions).length ? { extensionVersions: versions } : {}
  writeFileAtomic(file, JSON.stringify({ engines: {}, ...builtIn.switches, defaultProfile: profile, workers, gitMode: NEW_INSTALL_GIT_MODE, gitModeVersion: GIT_MODE_VERSION, movedOutVersion: MOVED_OUT_VERSION, ...extensionVersions }, null, 2) + '\n')
}
