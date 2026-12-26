// Running script in a page: an expression in a document (evaluate), or a function on an element (onElement).
import type { CdpClient } from './client.ts'

// Runs script in the tab's page, its result by value; the page's own error, short, if it threw.
export const evaluate = async <T>(client: CdpClient, session: string, expression: string, timeoutMs?: number, contextId?: number) => {
  const { result, exceptionDetails } = await client.send<{ result: { value?: T; type?: string; description?: string }; exceptionDetails?: { text?: string; exception?: { description?: string } } }>(
    'Runtime.evaluate',
    { expression, returnByValue: true, awaitPromise: true, ...(contextId && { contextId }) },
    session,
    timeoutMs,
  )
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description?.split('\n')[0] ?? exceptionDetails.text ?? 'The page threw')
  return result.value as T
}

// Runs a function on the element in the page, with its result by value.
export const onElement = async <T>(client: CdpClient, session: string, backendNodeId: number, fn: string, args: unknown[] = []) => {
  const { object } = await client.send<{ object: { objectId: string } }>('DOM.resolveNode', { backendNodeId }, session)
  try {
    const { result, exceptionDetails } = await client.send<{ result: { value?: T }; exceptionDetails?: { exception?: { description?: string } } }>(
      'Runtime.callFunctionOn',
      { objectId: object.objectId, functionDeclaration: fn, arguments: args.map((value) => ({ value })), returnByValue: true, awaitPromise: true },
      session,
    )
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description?.split('\n')[0] ?? 'The page threw')
    return result.value as T
  } finally {
    void client.send('Runtime.releaseObject', { objectId: object.objectId }, session).catch(() => {})
  }
}

// Async, so await may be used in a script.
const AsyncFunction = (async () => {}).constructor as new (body: string) => unknown

/** Whether script parses as one expression (else it's taken as a function body). */
export function isExpression(script: string) {
  try {
    // Parsed only, never run: the page runs it.
    new AsyncFunction(`return (${script}\n)`)
    return true
  } catch {
    return false
  }
}
