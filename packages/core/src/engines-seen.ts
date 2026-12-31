// What each engine answered when it was last asked (installed, signed in, its models), kept for the next start: asking
// takes as long as the slowest engine, 1 to 2 seconds, and the window needn't wait for answers that are nearly always the
// same. Each engine that's on is still asked at every start, and its answer takes this one's place (core.ts askEngines).
// One that's off isn't, so this is what it reads as until it's turned on.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileLater } from './safe-save.ts'
import { type EngineInfo, isRecord, isThinkingLevel, type ModelOption } from './shared.ts'

/** An engine as detected: what its adapter found, its models named (models.ts nameModels). */
export type Detected = Omit<EngineInfo, 'id' | 'enabled'>

export const enginesSeenFile = (garage: string) => join(garage, 'engines.json')

export function openEnginesSeen(garage: string) {
  const file = enginesSeenFile(garage)
  let written = readText(file)
  return {
    /** Each engine's last answer, by id. One that doesn't read whole is left out, so that engine is waited for. */
    last: (): Map<string, Detected> => new Map(Object.entries(parsed(written)).flatMap(([id, saved]) => {
      const seen = detectedOf(saved)
      return seen ? [[id, seen] as const] : []
    })),
    /** Keeps these answers; writes nothing when they're the ones already kept. */
    keep(answers: ReadonlyMap<string, Detected>) {
      const text = JSON.stringify(Object.fromEntries(answers), null, 2) + '\n'
      if (text === written) return
      try {
        writeFileLater(file, text, { failed: () => (written = '') })
        written = text
      } catch {
        // No room, or a read-only folder: the next start waits for the engines.
      }
    },
  }
}

function readText(file: string): string {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

function parsed(text: string): Record<string, unknown> {
  try {
    const saved: unknown = JSON.parse(text)
    return isRecord(saved) ? saved : {}
  } catch {
    return {}
  }
}

const optional = (value: unknown, is: (value: unknown) => boolean) => value === undefined || is(value)
const isText = (value: unknown): value is string => typeof value === 'string'
const areLevels = (value: unknown) => Array.isArray(value) && value.every(isThinkingLevel)
const isModel = (value: unknown): value is ModelOption => isRecord(value) && isText(value.id) && isText(value.label) && optional(value.thinking, areLevels)

// Checked field by field: another version of Kothar may have written it.
function detectedOf(saved: unknown): Detected | undefined {
  if (!isRecord(saved)) return undefined
  const { installed, signedIn, detail, models, thinking, defaultModel, defaultThinking } = saved
  const whole =
    typeof installed === 'boolean' &&
    typeof signedIn === 'boolean' &&
    optional(detail, isText) &&
    optional(models, (value) => Array.isArray(value) && value.every(isModel)) &&
    optional(thinking, areLevels) &&
    optional(defaultModel, isText) &&
    optional(defaultThinking, isThinkingLevel)
  if (!whole) return undefined
  return JSON.parse(JSON.stringify({ installed, signedIn, detail, models, thinking, defaultModel, defaultThinking })) as Detected
}
