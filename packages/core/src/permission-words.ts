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
  if (switches.allowAll) return 'No sandbox, and every request is approved without asking.'
  const free = [
    switches.autoRunCommands && (switches.autoNetworkCommands ? 'commands, network too' : 'commands'),
    switches.autoEnvCommands && switches.autoRunCommands && '.env files',
    switches.autoRead ? 'reads' : switches.autoReadInSpace && 'reads in the space',
    switches.autoFetch && 'web pages',
    switches.autoMcp && 'MCP tools',
    hosts > 0 && `${hosts} SSH host${hosts === 1 ? '' : 's'}`,
  ].filter(Boolean)
  const runs = free.length ? `Without asking: ${free.join(', ')}.` : 'Everything asks.'
  return `${runs} ${switches.editAnywhere ? 'Not sandboxed: edits outside ask.' : 'Sandboxed.'}`
}
