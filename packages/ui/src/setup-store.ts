// What the core says about the user's other agent apps and their pasted answer, kept outside the app's state: the
// suggested projects and setup found (projects.suggested), what the last import did (setup.imported) and what the core
// read from a pasted answer (carryover.parsed). Received at launch, read by the setup screen, Import from your setup
// (import-projects.tsx) and its carry-over section (carryover.tsx), which load late; this stays small so they can.
import { useSyncExternalStore } from 'react'
import type { CarryOver, CoreMessage, DetectedSetup, SetupImported, SuggestedFolder } from '@kothar/core/shared'

let suggested: SuggestedFolder[] | undefined
let detected: DetectedSetup | undefined
let imported: SetupImported | undefined
let parsed: CarryOver | undefined
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
const changed = () => listeners.forEach((listener) => listener())

/** Keeps the core's latest suggestions. */
export function receiveSuggestions(message: Extract<CoreMessage, { type: 'projects.suggested' }>) {
  suggested = message.folders
  detected = message.setup
  changed()
}

/** Keeps what the core's last import did, for the dialog's summary. */
export function receiveImported(message: Extract<CoreMessage, { type: 'setup.imported' }>) {
  imported = { spaces: message.spaces, done: message.done, skipped: message.skipped }
  changed()
}

/** Forgets the last import's summary as a new import is sent (nothing redraws for it: the dialog waits on its own). */
export function forgetImported() {
  imported = undefined
}

/** For tests: forget the suggestions, as a new window would. */
export function resetSuggestions() {
  suggested = undefined
  detected = undefined
  imported = undefined
  changed()
}

/** The core's latest suggested projects, with no asking (undefined until the core answers once). */
export const useSuggested = () => useSyncExternalStore(subscribe, () => suggested)

/** The MCP servers, skills and instructions found, from the same answer as the suggestions. */
export const useDetectedSetup = () => useSyncExternalStore(subscribe, () => detected)

/** What the last import did, once the core has said. */
export const useImported = () => useSyncExternalStore(subscribe, () => imported)

/** How much the setup offers beyond projects, for the setup screen's count. */
export const setupCount = (setup: DetectedSetup | undefined) =>
  setup ? setup.servers.length + setup.skills.length + setup.instructions.length + setup.commands.length : 0

/** Keeps what the core read from the pasted answer. */
export function receiveCarryover(message: Extract<CoreMessage, { type: 'carryover.parsed' }>) {
  parsed = message.carryover
  changed()
}

/** For tests and each opening of the dialog: forget the last answer read. */
export function resetCarryover() {
  parsed = undefined
  changed()
}

/** What the core read from the pasted answer, last. */
export const useCarryoverRead = () => useSyncExternalStore(subscribe, () => parsed)
