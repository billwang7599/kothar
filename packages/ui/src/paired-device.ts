// Whether this window is on a paired device (a phone, tablet or another computer that opened Kothar over Tailscale)
// rather than on the computer Kothar runs on. Components ask here before showing a control that only works at that
// computer: one that opens something on its screen, needs its file picker or a path typed by hand, or sets something
// only it can (PATTERNS.md → On a paired device). By device, never by the window's width: a narrow window on the
// computer keeps everything.
import type { CommandInfo } from '@kothar/core/shared'
import { isPhonePage } from './phone/page.ts'

export const onPairedDevice = () => isPhonePage()

// An extension's view or command has no field saying its button opens something on the computer, so the words Kothar and
// its extensions use for that are what tell.
const ON_THE_COMPUTER = /^(?:show in (?:finder|folder)|show folder|open (?:folder )?in (?:terminal|finder|editor)|show browser)$/i

/** Whether a control with this label does something on the computer's own screen, which a paired device can't see. */
export const actsOnComputer = (label: string) => ON_THE_COMPUTER.test(label.trim())

/** The extensions' commands that work where this window is: on a paired device, none that act on the computer's screen. */
export const commandsHere = (commands: CommandInfo[]) => (onPairedDevice() ? commands.filter((command) => !actsOnComputer(command.label)) : commands)
