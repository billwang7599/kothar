// The Worker's entry. Workers treat every named export here as an entrypoint, so this file exports only the handler;
// the logic and its constants live in download.ts.
import { handle } from './download.ts'

export default {
  async fetch(request: Request): Promise<Response> {
    const cache = await caches.open('kothar-download').catch(() => undefined)
    return handle(request, { fetch: (input, init) => fetch(input, init), cache })
  },
}
