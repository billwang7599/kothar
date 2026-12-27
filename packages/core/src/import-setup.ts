// Import from your setup, applied in one go: what the user ticked from their other apps' setups (setup-detect.ts).
// Global instruction files are linked first (live and read-only, context.ts), so the new spaces' first sessions get
// them; then extensions that take part of an import (Extension.importSetup: MCP servers, skill folders) get theirs;
// then each picked folder becomes a space named after it. Nothing is written to the other apps' files.
import { basename } from 'node:path'
import type { SetupImport, SetupImportCommand, SetupImportResult } from '@kothar/extension-api'
import { checkCarryoverPick } from './carryover.ts'
import { carryoverBlock, type CarryOverPick, type ChatInfo, type NewChat, type SetupImported, type SetupServer } from './shared.ts'
import { messageOf } from './util.ts'

// commands: slash commands to copy as skills; projectCommands: also those in each picked folder's own commands folder;
// projectServers: also the servers each picked folder keeps for an app an extension knows (Extension.findSetup).
export type SetupChoice = {
  folders: string[]
  servers: SetupServer[]
  skills: string[]
  instructions: string[]
  commands: SetupImportCommand[]
  projectCommands: boolean
  projectServers: boolean
  // What the user picked from their old agent's answer (carryover.ts): appended to the global AGENTS.md.
  carryover?: CarryOverPick
}

export type ImportSetupDeps = {
  createChat: (spec: NewChat) => ChatInfo
  linkInstructions: (paths: string[]) => string[]
  // Adds a block at the end of the global AGENTS.md, keeping what's there.
  appendInstructions: (block: string) => void
  // The extensions that are on and take imports, each with its name and a call with its context.
  importers: () => { name: string; run: (picked: SetupImport) => SetupImportResult | Promise<SetupImportResult> }[]
  // Every chat's context changed (linked instructions): send it again.
  contextChanged: () => void
  // The commands these folders keep for their engines (Adapter.commandsIn), read once they're picked.
  projectCommands: (folders: string[]) => Promise<SetupImportCommand[]>
  // The MCP servers these folders keep for their engines (Adapter.serversIn), read once they're picked and ticked.
  projectServers?: (folders: string[]) => Promise<SetupServer[]>
}

const strings = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && !!item.trim()) : [])

/** A client's choice, checked: lists of strings, and servers with a name and something to run or reach. */
export function checkChoice(raw: Record<string, unknown>): SetupChoice {
  const servers = (Array.isArray(raw.servers) ? raw.servers : []).filter(
    (s): s is SetupServer =>
      !!s && typeof s === 'object' && typeof s.name === 'string' && typeof s.file === 'string' && (typeof s.command === 'string' || typeof s.url === 'string'),
  )
  const commands = (Array.isArray(raw.commands) ? raw.commands : []).filter(
    (c): c is SetupImportCommand =>
      !!c && typeof c === 'object' && typeof c.name === 'string' && typeof c.file === 'string' && typeof c.description === 'string' && typeof c.body === 'string',
  )
  return {
    folders: strings(raw.folders),
    servers,
    skills: strings(raw.skills),
    instructions: strings(raw.instructions),
    commands,
    projectCommands: raw.projectCommands === true,
    projectServers: raw.projectServers === true,
    ...(checkCarryoverPick(raw.carryover) && { carryover: checkCarryoverPick(raw.carryover) }),
  }
}

export function openImportSetup(deps: ImportSetupDeps) {
  const apply = async (choice: SetupChoice): Promise<SetupImported> => {
    const done: string[] = []
    const skipped: string[] = []
    const spaces: string[] = []

    if (choice.instructions.length) {
      try {
        const linked = deps.linkInstructions(choice.instructions)
        if (linked.length) {
          done.push(`Linked ${linked.length === 1 ? basename(linked[0]!) : `${linked.length} instruction files`} for every space`)
          deps.contextChanged()
        }
        if (linked.length < choice.instructions.length) skipped.push('Some instruction files were already linked')
      } catch (error) {
        skipped.push(`Instructions: ${messageOf(error)}`)
      }
    }

    // What the old agent knew, appended to the global AGENTS.md. Its permissions never come this way.
    if (choice.carryover) {
      const block = carryoverBlock(choice.carryover)
      try {
        if (block) {
          deps.appendInstructions(block)
          const lines = choice.carryover.about.length + choice.carryover.rules.length
          done.push(choice.carryover.text ? 'Added its answer to your global AGENTS.md' : `Added ${lines === 1 ? '1 line' : `${lines} lines`} to your global AGENTS.md`)
          deps.contextChanged()
        }
      } catch (error) {
        skipped.push(`AGENTS.md: ${messageOf(error)}`)
      }
    }

    // A project's own commands join the picked ones; a name already picked is left to the first.
    const commands = [...choice.commands]
    if (choice.projectCommands && choice.folders.length) {
      const found = await deps.projectCommands(choice.folders).catch(() => [])
      commands.push(...found.filter((c) => !commands.some((picked) => picked.name === c.name)))
    }
    // A project's own servers for its engines join the picked ones; one already picked (same name, same file) isn't
    // added twice. Extensions read their apps' project files themselves (SetupImport.projectFolders).
    const mcpServers = choice.servers.map(({ attention: _, shown: _shown, ...server }: SetupServer & { shown?: string }) => server)
    if (choice.projectServers && choice.folders.length && deps.projectServers) {
      const found = await deps.projectServers(choice.folders).catch(() => [])
      mcpServers.push(...found.filter((s) => !mcpServers.some((picked) => picked.name === s.name && picked.file === s.file)))
    }
    const picked: SetupImport = {
      mcpServers,
      skillFolders: choice.skills,
      commands,
      projectFolders: choice.projectServers ? choice.folders : [],
    }
    if (picked.mcpServers.length || picked.skillFolders.length || picked.commands.length || picked.projectFolders.length) {
      const importers = deps.importers()
      if (!importers.length) skipped.push('MCP servers and skills: nothing in this Kothar imports them')
      for (const importer of importers) {
        try {
          const result = await importer.run(picked)
          done.push(...result.done)
          skipped.push(...(result.skipped ?? []))
        } catch (error) {
          skipped.push(`${importer.name}: ${messageOf(error)}`)
        }
      }
    }

    for (const folder of choice.folders) {
      try {
        spaces.push(deps.createChat({ name: basename(folder) || folder, folders: [folder] }).id)
      } catch (error) {
        skipped.push(`${basename(folder)}: ${messageOf(error)}`)
      }
    }
    if (spaces.length) done.unshift(spaces.length === 1 ? 'Made 1 space' : `Made ${spaces.length} spaces`)
    return { spaces, done, skipped }
  }
  return { apply }
}
