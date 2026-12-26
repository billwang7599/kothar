// What Kothar gives a session in the same words or numbers whichever engine runs it. How each engine takes it (a flag, a
// config key, a protocol field) stays in its adapter.

/** How long a call to an MCP tool may take: a day, as one can wait on the user. Engines' own limits are far shorter. */
export const MCP_CALL_TIMEOUT_S = 24 * 60 * 60

/** A session's instructions, with the other folders it may work in, for engines that have no option of their own for them. */
export function withFolders(instructions: string, extraDirs: string[]) {
  const folders = extraDirs.length && `You can also work in these folders:${extraDirs.map((dir) => `\n- ${dir}`).join('')}`
  return [instructions, folders].filter(Boolean).join('\n\n')
}

/** A one-shot call's system prompt that asks for JSON, for engines with no option that holds the reply to a schema. */
export const withSchema = (system: string, schema: object | undefined) =>
  schema ? `${system}\n\nReply with only JSON that matches this JSON Schema:\n${JSON.stringify(schema)}` : system
