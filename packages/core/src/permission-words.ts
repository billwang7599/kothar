// What a set of permissions is called and what it lets run, in a line: the message box's shield, and the card for a
// space an agent asks to make (host.newSpacePermissions).
import {
  BUILT_IN_PROFILES,
  PERMISSION_DEFAULTS,
  PERMISSION_SWITCHES,
  profileOf,
  switchedOn,
  type PermissionProfile,
  type PermissionSwitch,
  type PermissionSwitches,
} from './shared.ts'

export const CUSTOM = { name: 'Custom', about: 'This chat’s switches match no profile. Pick one to use it; until then nothing changes.' }

/** The first profile the switches match exactly as the layers resolve them (nearest first), built in first; else 'custom'. */
export function profileMatching(layers: PermissionSwitches[], custom: readonly PermissionProfile[] = []): string {
  if (switchedOn('allowAll', ...layers)) return 'allow-all'
  const matches = (switches: Partial<Record<PermissionSwitch, boolean>>) =>
    // A switch added after a profile was saved counts at its default, as Settings shows it.
    PERMISSION_SWITCHES.every((name) => switchedOn(name, ...layers) === (switches[name] ?? PERMISSION_DEFAULTS[name]))
  const match = [...BUILT_IN_PROFILES.filter((p) => p.id !== 'allow-all'), ...custom].find((p) => matches(p.switches))
  return match?.id ?? 'custom'
}

/** A profile's name and what it allows, in a line: a built-in's own words, or a user profile's switches summed up. */
export function profileSummary(id: string, custom: readonly PermissionProfile[] = []) {
  const profile = id === 'custom' ? undefined : profileOf(id, custom)
  if (!profile) return CUSTOM
  return { name: profile.name, about: 'about' in profile ? profile.about : switchesSummary(profile.switches, profile.sshHosts?.length ?? 0) }
}

/** What a set of switches lets run without asking, in a line. */
export function switchesSummary(switches: Partial<Record<PermissionSwitch, boolean>>, hosts = 0) {
  if (switches.allowAll) return BUILT_IN_PROFILES.find((p) => p.id === 'allow-all')!.about
  // Commands run unasked only in the sandbox, which edits anywhere turns off (permissions.ts decide).
  const commands = switches.autoRunCommands && !switches.editAnywhere
  const free = [
    'edits in the space',
    commands && (switches.autoNetworkCommands ? 'commands, network too' : 'commands'),
    commands && switches.autoEnvCommands && '.env files',
    switches.autoRead ? 'reads' : switches.autoReadInSpace && 'reads in the space',
    switches.autoFetch && 'web pages',
    switches.autoMcp && 'MCP tools',
    commands && hosts > 0 && `${hosts} SSH host${hosts === 1 ? '' : 's'}`,
  ].filter(Boolean)
  return `Without asking: ${free.join(', ')}. Edits elsewhere ${switches.editAnywhere ? 'ask' : 'are refused'}.`
}
