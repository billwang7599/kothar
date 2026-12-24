// Small helpers the MCP extension's modules share, kept in one place.
import { existsSync, readFileSync } from 'node:fs'

/** A plain object: not null and not an array. */
export const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

/** An error's message, or the thrown value as text. */
export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** A file's JSON, or nothing when it's missing or doesn't read. */
export const readJson = (file: string): unknown => {
  try {
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined
  } catch {
    return undefined
  }
}
