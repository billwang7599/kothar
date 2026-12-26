// The Worker's entry. Workers treat every named export here as an entrypoint, so this file exports only the handler;
// the logic and its constants live in download.ts and marketplace.ts.
import { handle } from './download.ts'
import { handleMarketplace } from './marketplace.ts'

export default {
  async fetch(request: Request): Promise<Response> {
    const market = new URL(request.url).pathname === '/marketplace.json'
    const cache = await caches.open(market ? 'kothar-marketplace' : 'kothar-download').catch(() => undefined)
    const deps = { fetch: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, init), cache }
    return market ? handleMarketplace(request, deps) : handle(request, deps)
  },
}
