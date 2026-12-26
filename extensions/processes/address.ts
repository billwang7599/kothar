// Finds the local address a server prints in its output.

// oxlint-disable-next-line no-control-regex -- strips terminal escape codes on purpose
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g
export const plain = (text: string) => text.replace(ANSI, '').replace(/\r(?!\n)/g, '\n')

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '0.0.0.0', '[::]', '[::1]', '::'])
const URL_PATTERN = /\bhttps?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d{1,5})(\/[^\s'"<>)]*)?/i
const HOST_PORT = /\b(localhost|127\.0\.0\.1|0\.0\.0\.0):(\d{1,5})\b/i
const SAYS_PORT = /\b(?:listening|running|started|serving|server|available)\b[^\n]{0,40}?\bport\s*:?\s*(\d{1,5})\b/i

const validPort = (text: string | undefined) => {
  const port = Number(text)
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : undefined
}

// The first local address a line of output names, as a link that opens on this computer. exact: it was a full URL.
export function addressOf(line: string): { port: number; url: string; exact: boolean } | undefined {
  const text = plain(line)
  const url = URL_PATTERN.exec(text)
  if (url) {
    const port = validPort(url[2])
    const host = LOCAL_HOSTS.has(url[1]!.toLowerCase()) ? 'localhost' : url[1]
    const scheme = /^https/i.test(url[0]) ? 'https' : 'http'
    if (port) return { port, url: `${scheme}://${host}:${port}${url[3] ?? '/'}`, exact: true }
  }
  const bare = HOST_PORT.exec(text) ?? SAYS_PORT.exec(text)
  const port = validPort(bare?.[2] ?? bare?.[1])
  return port ? { port, url: `http://localhost:${port}/`, exact: false } : undefined
}

export function portOf(line: string): { port: number; url: string } | undefined {
  const found = addressOf(line)
  return found && { port: found.port, url: found.url }
}
