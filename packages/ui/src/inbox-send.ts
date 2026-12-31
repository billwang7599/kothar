// Why a message can't go to a space from the Inbox: one check for its message box (inbox-compose.tsx) and every reply's
// (inbox-reply.tsx), so neither sends what the other wouldn't.
import { useContext } from 'react'
import { CANT_SEND_YET, knownCommands } from './chat/composer.tsx'
import { useSlashSkills } from './chat/slash-skills.tsx'
import { EngineBlockContext, NeedsAiContext } from './engine-state.tsx'
import type { ChatView } from './state.ts'

const NOT = { missing: 'isn’t installed', signedOut: 'isn’t signed in', off: 'is off' }

/**
 * Says why the text can't go to the space from here, or nothing when it can. The text stays where it was typed. With no AI
 * that could take it, the asking itself opens setup.
 */
export function useCannotSend(connected: boolean) {
  const blockOf = useContext(EngineBlockContext)
  const ai = useContext(NeedsAiContext)
  const { skills } = useSlashSkills()
  return (space: ChatView, text: string): string | undefined => {
    if (!connected) return CANT_SEND_YET
    if (ai.words && space.status === 'idle') return ai.setUp(), ai.words
    const block = blockOf(space.run?.engine ?? space.engine)
    if (block && space.status === 'idle') return `${block.name} ${NOT[block.state]}. Your message stays here.`
    // Kothar's own commands (/model) work the chat's message box. One sent as text would reach the agent: /plan would
    // even let it edit.
    const [, command] = /^\s*\/([a-z-]+)(?=\s|$)/.exec(text) ?? []
    if (!command || skills.some((s) => s.name === command)) return undefined
    const known = knownCommands.get()?.KNOWN_COMMANDS.find((c) => c.name === command)
    if (known ? known.action !== 'plan' && /\/\S+\s+\S/.test(text) : command !== 'plan') return undefined
    return `/${command} works in the chat’s own message box.`
  }
}
