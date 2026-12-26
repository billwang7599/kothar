import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { closeSync, constants, fchmodSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkNotUnread, readSavedJson } from './damaged-file.ts'
import { DEVICE_NAME_MAX, isRecord, type AccessReply, type AccessRequest, type DeviceInfo, type HelloMessage, type KotharDescriptor, type PairError } from './shared.ts'

// The front door of a Kothar core reached from another computer (docs: the self-host design, job A). The core still
// binds 127.0.0.1 only; something private (Tailscale Serve, or the user's own SSH tunnel) carries other computers to
// it. Whoever gets through can run commands on this machine, so each computer gets a device token of its own:
//
// - devices.json in the main folder, beside cli.json, holds only sha256 hashes of tokens, never a token. This core is
//   its only writer (the CLI and the window ask it over their socket), 0600, written to a temp file, flushed to disk
//   and renamed, so a power cut leaves the old file or the new one, never an empty one that locks every device out.
//   A signed-out device is dropped from it, not kept.
// - When each device was last seen goes to devices-seen.json instead: written often, so not flushed, and only a hint,
//   so a damaged one is set aside without a word.
// - A device token comes from a one-time pairing code (POST /pair, for Tailscale) or straight from a socket that's
//   already trusted (the CLI over SSH: SSH proved who the user is). Codes live in memory only: at least 40 random
//   bits, 10 minutes, single use. Redeem attempts are limited per caller and for the whole core (spend). Behind Serve
//   every request comes from loopback, so the caller is the tailnet address Serve puts in X-Forwarded-For (pair-route.ts
//   pairingClient), which it sets itself and a tailnet peer can't change; a program on this machine could, but the
//   core's own limit still holds it, as before.
// - publicOrigins is the exact Origin allowlist for device sockets arriving through Serve.
// - Tailscale's identity headers are never read: Serve reaches the core over loopback, so the core can't tell its
//   request from another local program's with a forged header.
//
// A devices.json that can't be read is never rewritten or wiped: every device token is refused, nothing new can be
// paired, and the reason is in `damaged` until the user fixes or moves the file and restarts the core.

export const DEVICES_FILE = 'devices.json'
/** When each device was last seen, by id: a hint, kept apart so devices.json is rarely written. */
export const SEEN_FILE = 'devices-seen.json'
/** The wire-protocol major the hello frame and /.well-known/kothar carry. */
export const PROTOCOL = 1
/** The oldest protocol major a client may speak to this core. */
export const MIN_PROTOCOL = 1
export const PAIRING_CODE_MS = 10 * 60_000
/** Redeem attempts per minute from one caller (a tailnet address, or '' for any other). */
export const PAIR_ATTEMPTS_PER_MINUTE = 5
/**
 * Redeem attempts per minute for the whole core, all callers together: one device on the tailnet can't keep pairing
 * blocked for another, and guessing a 50-bit code stays hopeless.
 */
export const PAIR_ATTEMPTS_PER_MINUTE_ALL = 20
const MINUTE = 60_000
// lastSeenAt is written at most this often per device, so an image-heavy chat doesn't rewrite the file per picture.
const LAST_SEEN_WRITE_MS = MINUTE
// A sign-out that couldn't be saved is tried again at most this often, as devices are seen.
const RETRY_SAVE_MS = MINUTE
// Used and expired codes are remembered this long, so a late try says "used" or "expired" rather than "bad-code".
const SPENT_CODE_MS = 60 * MINUTE
const MAX_DEVICES = 200

// Crockford base32 (no I, L, O, U): 5 bits a character. 10 of them are 50 bits.
const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const CODE_LENGTH = 10
const CODE_PREFIX = 'KOTHAR'

/**
 * A device token: 32 random bytes, base64url. It may also arrive as `<routing id>.<secret>`, where the routing id is
 * for a later hosted router to find the right machine. The core treats that id as public and meaningless: it never
 * grants anything, never picks a device and is never logged; only the secret after the dot is hashed and compared.
 * Tokens issued here have no prefix (base64url has no dot).
 */
const ROUTING_ID = /^[A-Za-z0-9_-]{1,64}$/
export function tokenSecret(given: string): string | undefined {
  const parts = given.split('.')
  if (parts.length === 1) return given || undefined
  if (parts.length !== 2) return undefined
  const [routing, secret] = parts as [string, string]
  if (!ROUTING_ID.test(routing) || !secret) return undefined
  return secret
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

/** A code as typed: case, spaces, dashes and the KOTHAR- prefix don't matter, and O/I/L read as 0/1/1. */
export function normalizeCode(typed: string): string {
  let code = typed.toUpperCase().replace(/[\s-]/g, '')
  if (code.startsWith(CODE_PREFIX)) code = code.slice(CODE_PREFIX.length)
  return code.replace(/O/g, '0').replace(/[IL]/g, '1')
}

function newCode(): string {
  let chars = ''
  for (let i = 0; i < CODE_LENGTH; i++) chars += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]
  return `${CODE_PREFIX}-${chars.slice(0, 5)}-${chars.slice(5)}`
}

/**
 * An exact origin a device may come from through Serve: https only (Serve always is), no path, no user info, and
 * written the way browsers send it. Returns the origin, or undefined when the text isn't one.
 */
export function publicOrigin(text: string): string | undefined {
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return undefined
  }
  if (url.protocol !== 'https:' || url.origin !== text || url.username || url.password) return undefined
  return url.origin
}

/**
 * Writes a whole private file: 0600 from the start, to `<file>.tmp` first, then renamed over it. The temp file is
 * removed when a write fails (a full disk). `durable` flushes it to disk before the rename, so a power cut can't leave
 * the new name on an empty file; a hint rewritten every minute skips that.
 */
function saveFile(file: string, text: string, durable: boolean) {
  const temp = `${file}.tmp`
  try {
    // Never through a link left at the temp name.
    const fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o600)
    try {
      // A temp file left by a crash keeps the mode it had.
      fchmodSync(fd, 0o600)
      writeFileSync(fd, text)
      if (durable) fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(temp, file)
  } catch (error) {
    rmSync(temp, { force: true })
    throw error
  }
}

/** devices-seen.json: when each device was last seen. A damaged one is moved aside, and is no hint at all. */
function loadSeen(file: string): Record<string, number> {
  const saved = readSavedJson(file, (value) => (isRecord(value) ? value : undefined))
  if (saved.is !== 'read') return {}
  return Object.fromEntries(Object.entries(saved.value).filter((entry): entry is [string, number] => Number.isFinite(entry[1])))
}

// A phone (pairPhone) has two halves instead of one token: `read`, in its HttpOnly cookie, and `key`, which its page
// keeps. readHash is sha256(read); tokenHash is sha256(`${read}:${key}`), so only both together act (verifyPhone), and
// a phone's halves never pass as a device token (verify).
type Device = {
  id: string
  name: string
  tokenHash: string
  readHash?: string
  createdAt: number
  lastSeenAt: number | null
  revokedAt: number | null
}
type Saved = { devices: Device[]; publicOrigins: string[] }

const isDevice = (value: unknown): value is Device => {
  const d = value as Device
  return (
    typeof d === 'object' && d !== null &&
    typeof d.id === 'string' && /^[0-9a-f]{16,64}$/.test(d.id) &&
    typeof d.name === 'string' &&
    typeof d.tokenHash === 'string' && /^[0-9a-f]{64}$/.test(d.tokenHash) &&
    (d.readHash === undefined || (typeof d.readHash === 'string' && /^[0-9a-f]{64}$/.test(d.readHash))) &&
    typeof d.createdAt === 'number' &&
    (d.lastSeenAt === null || typeof d.lastSeenAt === 'number') &&
    (d.revokedAt === null || typeof d.revokedAt === 'number')
  )
}

/** Reads devices.json: absent is an empty store; anything unreadable is damaged, with why. */
function load(file: string): Saved | { damaged: string } {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { devices: [], publicOrigins: [] }
    return { damaged: `Kothar can't read ${file} (${(error as NodeJS.ErrnoException).code ?? 'unknown error'}).` }
  }
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    return { damaged: `${file} isn't valid JSON.` }
  }
  const { devices, publicOrigins } = (json ?? {}) as Partial<Saved>
  if (!Array.isArray(devices) || !devices.every(isDevice)) return { damaged: `${file} has a device Kothar can't read.` }
  if (publicOrigins !== undefined && (!Array.isArray(publicOrigins) || !publicOrigins.every((o) => typeof o === 'string' && publicOrigin(o) === o))) {
    return { damaged: `${file} has an address Kothar can't read.` }
  }
  // A file from before sign-outs dropped the device keeps it marked: it's gone all the same.
  return { devices: devices.filter((d) => d.revokedAt === null), publicOrigins: publicOrigins ?? [] }
}

export type RemoteAccess = ReturnType<typeof openRemoteAccess>
export type Redeemed = { token: string; deviceId: string }
/** A phone's two halves: `read` for its HttpOnly cookie, `key` for its page to keep. */
export type PhoneRedeemed = { deviceId: string; read: string; key: string }

export function openRemoteAccess(options: {
  garage: string
  // The app version hello and /.well-known/kothar report, such as "0.6.0".
  app: string
  // This computer's name as other computers show it.
  name: string
  now?: () => number
}) {
  const { app, name, now = Date.now } = options
  const file = join(options.garage, DEVICES_FILE)
  const seenFile = join(options.garage, SEEN_FILE)
  const loaded = load(file)
  const damaged = 'damaged' in loaded ? loaded.damaged : undefined
  let saved: Saved = 'damaged' in loaded ? { devices: [], publicOrigins: [] } : loaded
  // Live devices by token hash: the one lookup every request makes. Phones by their read half's hash instead.
  const byHash = new Map<string, Device>()
  const byRead = new Map<string, Device>()
  const index = () => {
    byHash.clear()
    byRead.clear()
    for (const device of saved.devices) {
      if (device.readHash) byRead.set(device.readHash, device)
      else byHash.set(device.tokenHash, device)
    }
  }
  index()
  if (!damaged) {
    const seen = loadSeen(seenFile)
    for (const device of saved.devices) {
      const at = seen[device.id]
      if (at !== undefined && at > (device.lastSeenAt ?? -Infinity)) device.lastSeenAt = at
    }
  }
  // Pairing codes by hash: when each expires, and when it was used (null: not yet).
  const codes = new Map<string, { expiresAt: number; usedAt: number | null }>()
  // When each recent redeem attempt was made, for the whole core and by caller (spend).
  const attempts: number[] = []
  const attemptsBy = new Map<string, number[]>()
  const revokeListeners = new Set<(deviceId: string) => void>()
  // Told after a device is added, renamed or signed out, or an address allowed or no longer: the window's lists, and
  // sockets from an address no longer allowed, follow.
  const changeListeners = new Set<() => void>()
  const changed = () => {
    for (const listener of changeListeners) {
      try {
        listener()
      } catch {
        // A listener's failure never undoes the change.
      }
    }
  }
  const lastWritten = new Map<string, number>()
  // Set while memory is ahead of devices.json: a sign-out that couldn't be saved (a full disk). Memory is what counts
  // until then, and every later write of the file carries it.
  let unsaved: string | undefined
  let lastTry = -Infinity

  const refuseIfDamaged = () => {
    if (damaged) throw new Error(`${damaged} Fix or move it, then restart Kothar. Until then no other computer can connect.`)
  }
  const text = (next: Saved) => JSON.stringify(next, null, 2) + '\n'
  // The whole file each time (saveFile). Adding a device or an address changes memory only once the file is written,
  // so a token is never handed out that a restart would forget. The file written is memory's, sign-outs included.
  const write = (next: Saved) => {
    refuseIfDamaged()
    saveFile(file, text(next), true)
    saved = next
    unsaved = undefined
    index()
  }
  // Saves what memory holds (after a sign-out); a failure is kept in `unsaved` rather than thrown.
  const trySave = () => {
    lastTry = now()
    try {
      saveFile(file, text(saved), true)
      unsaved = undefined
    } catch (error) {
      unsaved = `Kothar couldn't save the sign-out${whyUnsaved(error)}. The device is signed out now, but if Kothar restarts before the sign-out is saved, it could get back in: sign it out again then.`
    }
  }
  const forgetSpentCodes = (at: number) => {
    for (const [hash, code] of codes) if (at - Math.max(code.expiresAt, code.usedAt ?? 0) > SPENT_CODE_MS) codes.delete(hash)
  }
  const addDevice = (deviceName: string, hashes: Pick<Device, 'tokenHash' | 'readHash'>): string => {
    if (saved.devices.length >= MAX_DEVICES) throw new Error('Too many devices. Sign one out first.')
    const device: Device = {
      id: randomBytes(8).toString('hex'),
      name: cleanName(deviceName),
      ...hashes,
      createdAt: now(),
      lastSeenAt: null,
      revokedAt: null,
    }
    write({ ...saved, devices: [...saved.devices, device] })
    changed()
    return device.id
  }
  const addToken = (deviceName: string): Redeemed => {
    const token = randomBytes(32).toString('base64url')
    return { token, deviceId: addDevice(deviceName, { tokenHash: sha256(token) }) }
  }
  const addPhone = (deviceName: string): PhoneRedeemed => {
    const read = randomBytes(32).toString('base64url')
    const key = randomBytes(32).toString('base64url')
    return { read, key, deviceId: addDevice(deviceName, { tokenHash: sha256(`${read}:${key}`), readHash: sha256(read) }) }
  }
  // Marks a device seen now, writing devices-seen.json at most once a minute for it.
  const seen = (device: Device) => {
    const at = now()
    device.lastSeenAt = at
    if (at - (lastWritten.get(device.id) ?? -Infinity) >= LAST_SEEN_WRITE_MS) {
      lastWritten.set(device.id, at)
      try {
        checkNotUnread(seenFile)
        const seenAt = Object.fromEntries(saved.devices.flatMap((d) => (d.lastSeenAt === null ? [] : [[d.id, d.lastSeenAt]])))
        saveFile(seenFile, JSON.stringify(seenAt) + '\n', false)
      } catch {
        // Last seen is a hint; a full disk mustn't lock the user out.
      }
    }
    if (unsaved && at - lastTry >= RETRY_SAVE_MS) trySave()
    return device.id
  }
  // A phone by its read half (its cookie), or undefined.
  const phoneOf = (read: string) => (!damaged && read ? byRead.get(sha256(read)) : undefined)
  // Spends a code, or says why not. Synchronous from check to write, so two redeems of one code can't both win. Every
  // attempt counts toward its caller's limit and the core's, right or wrong. One turned away counts toward neither, so
  // a caller over its own limit never uses up the others' room. attemptsBy holds no more callers than
  // PAIR_ATTEMPTS_PER_MINUTE_ALL, since only attempts the core let through are kept, each for a minute.
  const spend = (typed: string, client: string): PairError | undefined => {
    const at = now()
    const recent = (list: number[]) => {
      while (list.length && at - list[0]! >= MINUTE) list.shift()
      return list
    }
    recent(attempts)
    for (const [caller, list] of attemptsBy) if (recent(list).length === 0) attemptsBy.delete(caller)
    const mine = attemptsBy.get(client) ?? []
    if (mine.length >= PAIR_ATTEMPTS_PER_MINUTE || attempts.length >= PAIR_ATTEMPTS_PER_MINUTE_ALL) return 'slow-down'
    attempts.push(at)
    attemptsBy.set(client, [...mine, at])
    if (damaged) return 'unavailable'
    forgetSpentCodes(at)
    const code = codes.get(sha256(normalizeCode(typed)))
    if (!code) return 'bad-code'
    if (code.usedAt !== null) return 'used'
    if (at >= code.expiresAt) return 'expired'
    // Spent before the write: a code is good once, even if saving the device then fails.
    code.usedAt = at
    return undefined
  }

  return {
    /** Why devices.json couldn't be read; while set, nobody gets in from another computer. */
    damaged,
    /** Whether a device may come from this Origin through Serve: an exact match, nothing looser. */
    isPublicOrigin: (origin: string) => saved.publicOrigins.includes(origin),
    publicOrigins: () => [...saved.publicOrigins],
    /** The device a token belongs to, or undefined. Marks it seen. */
    verify(given: string): string | undefined {
      if (damaged) return undefined
      const secret = tokenSecret(given)
      if (!secret) return undefined
      const device = byHash.get(sha256(secret))
      return device && seen(device)
    },
    /**
     * The phone both halves belong to (its cookie's and its page's), or undefined: what the socket, uploads and GET
     * /device need. The cookie alone reaches any program on another port of the same name, so it never acts.
     */
    verifyPhone(read: string, key: string): string | undefined {
      const device = phoneOf(read)
      if (!device || !key) return undefined
      if (!timingSafeEqual(Buffer.from(sha256(`${read}:${key}`), 'hex'), Buffer.from(device.tokenHash, 'hex'))) return undefined
      return seen(device)
    },
    /** The phone a cookie belongs to, for what a picture or a file link asks (nothing that acts), or undefined. */
    verifyRead(read: string): string | undefined {
      const device = phoneOf(read)
      return device && seen(device)
    },
    hello: (): HelloMessage => ({ type: 'hello', app, protocol: PROTOCOL, min: MIN_PROTOCOL }),
    descriptor: (): KotharDescriptor => ({ app, protocol: PROTOCOL, min: MIN_PROTOCOL, name, pairing: 'code' }),
    /** A new one-time code, shown once and kept only as a hash. */
    createPairingCode(): { code: string; expiresAt: number } {
      refuseIfDamaged()
      const at = now()
      forgetSpentCodes(at)
      const code = newCode()
      const expiresAt = at + PAIRING_CODE_MS
      codes.set(sha256(normalizeCode(code)), { expiresAt, usedAt: null })
      return { code, expiresAt }
    },
    /** Trades a code for a device token (spend). `client`: who's asking, for its own limit ('' when unknown). */
    redeem(typed: string, deviceName: string, client = ''): Redeemed | { error: PairError } {
      const error = spend(typed, client)
      return error ? { error } : addToken(deviceName)
    },
    /** Trades a code for a phone's two halves (spend): one for its cookie, one for its page. */
    redeemPhone(typed: string, deviceName: string, client = ''): PhoneRedeemed | { error: PairError } {
      const error = spend(typed, client)
      return error ? { error } : addPhone(deviceName)
    },
    /** A device token straight away, for a socket already trusted to make one (the CLI over SSH). */
    issue: (deviceName: string): Redeemed => (refuseIfDamaged(), addToken(deviceName)),
    devices: (): DeviceInfo[] => saved.devices.map(({ id, name, createdAt, lastSeenAt }) => ({ id, name, createdAt, lastSeenAt })),
    /**
     * Signs a device out: its token stops working on every route at once, its live sockets are closed, and it's
     * dropped from devices.json. Memory goes first, so a full disk can't keep a stolen device connected; if the save
     * then fails, `unsaved()` says so, and it's tried again (as devices are seen, and with every later write).
     */
    revoke(deviceId: string): boolean {
      const device = saved.devices.find((d) => d.id === deviceId)
      if (!device) return false
      saved = { ...saved, devices: saved.devices.filter((d) => d !== device) }
      index()
      lastWritten.delete(deviceId)
      for (const listener of revokeListeners) {
        try {
          listener(deviceId)
        } catch {
          // One listener's failure mustn't keep the others from closing sockets, or the sign-out from being saved.
        }
      }
      trySave()
      changed()
      return true
    },
    /**
     * Gives a device another name, cleaned as a new one's is; an empty name keeps the old. Its token and its open
     * sockets are untouched. Memory changes only once the file is written, so a name that couldn't be saved never
     * shows. False when there's no such device.
     */
    rename(deviceId: string, to: string): boolean {
      const device = saved.devices.find((d) => d.id === deviceId)
      if (!device) return false
      const name = tidyName(to)
      if (!name || name === device.name) return true
      try {
        write({ ...saved, devices: saved.devices.map((d) => (d === device ? { ...d, name } : d)) })
      } catch (error) {
        throw new Error(`Kothar couldn't save the new name${whyUnsaved(error)}.`, { cause: error })
      }
      changed()
      return true
    },
    /** Why a sign-out isn't saved yet (a full disk), in words for the user; undefined once it is. */
    unsaved: () => unsaved,
    onRevoke(listener: (deviceId: string) => void) {
      revokeListeners.add(listener)
      return () => void revokeListeners.delete(listener)
    },
    /** Called after a device is added, renamed or signed out, or an address is allowed or no longer. */
    onChange(listener: () => void) {
      changeListeners.add(listener)
      return () => void changeListeners.delete(listener)
    },
    setPublicOrigin(text: string, allowed: boolean) {
      const origin = publicOrigin(text)
      if (!origin) throw new Error('A public address is an https origin such as https://box.example.ts.net, with nothing after it.')
      const others = saved.publicOrigins.filter((o) => o !== origin)
      write({ ...saved, publicOrigins: allowed ? [...others, origin] : others })
      changed()
    },
  }
}

/** A device's name as it's kept: no control characters, no space around it, not too long; '' when nothing is left. */
function tidyName(text: string) {
  // eslint-disable-next-line no-control-regex
  return String(text ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, DEVICE_NAME_MAX)
}
const cleanName = (text: string) => tidyName(text) || 'A computer'

/** Why a save failed, to end a sentence with: " (the disk is full)", " (EACCES)" or nothing. */
function whyUnsaved(error: unknown) {
  const code = (error as NodeJS.ErrnoException).code
  return code === 'ENOSPC' ? ' (the disk is full)' : code ? ` (${code})` : ''
}

/**
 * Who a socket is, for what it may ask of the front door:
 * - `cli`: the kothar CLI on this computer (cli.json's token, no Origin). Whoever can read cli.json is the user at
 *   this computer, already able to do anything here, so it may do everything: make codes, issue tokens (pairing over
 *   SSH runs this), list, rename and sign out devices, and choose the public addresses.
 * - `window`: this computer's own window (its token, its Origin): the same user at the same computer, so the same.
 * - `device`: another computer. It can run agents here anyway, so this isn't its only limit; it keeps a stolen token
 *   from quietly making more ways in or opening the door wider. It may list devices and sign one out (itself
 *   included), but not rename one, make codes, issue tokens or change the public addresses: those are done at the
 *   server itself.
 */
export type Caller = { kind: 'cli' } | { kind: 'window' } | { kind: 'device'; deviceId: string }

const DEVICE_MAY: ReadonlySet<AccessRequest['type']> = new Set(['access.devices.list', 'access.device.revoke'])

export const isAccessRequest = (message: unknown): message is AccessRequest =>
  typeof (message as { type?: unknown })?.type === 'string' && (message as { type: string }).type.startsWith('access.')

/** The paired devices and allowed addresses, as Settings → Paired devices and `kothar server` list them. */
export const devicesReply = (access: RemoteAccess): Extract<AccessReply, { type: 'access.devices' }> => {
  const warning = access.unsaved()
  return { type: 'access.devices', devices: access.devices(), publicOrigins: access.publicOrigins(), ...(warning && { warning }) }
}

/**
 * Answers one request from a socket. The reply goes to the asking socket only: codes and tokens are never broadcast,
 * never in a snapshot and never logged.
 */
export function handleAccessRequest(access: RemoteAccess, caller: Caller, message: AccessRequest): AccessReply {
  const request = message.type
  try {
    if (caller.kind === 'device' && !DEVICE_MAY.has(request)) {
      return { type: 'access.error', request, message: 'Only the server itself can do that.' }
    }
    switch (message.type) {
      case 'access.pairing.create': {
        const { code, expiresAt } = access.createPairingCode()
        return { type: 'access.pairing', code, expiresAt }
      }
      case 'access.device.issue': {
        const { token, deviceId } = access.issue(message.name)
        return { type: 'access.device.issued', token, deviceId }
      }
      case 'access.devices.list':
        return devicesReply(access)
      case 'access.device.revoke':
        if (typeof message.deviceId !== 'string' || !access.revoke(message.deviceId)) {
          return { type: 'access.error', request, message: 'No such device.' }
        }
        return devicesReply(access)
      case 'access.device.rename': {
        const { deviceId, name } = message
        const refused = (why: string): AccessReply => ({ type: 'access.error', request, message: why, ...(typeof deviceId === 'string' && { deviceId }) })
        if (typeof deviceId !== 'string') return refused('No such device.')
        if (typeof name !== 'string') return refused('A name has to be text.')
        try {
          return access.rename(deviceId, name) ? { ...devicesReply(access), renamed: deviceId } : refused('No such device.')
        } catch (error) {
          return refused(error instanceof Error ? error.message : String(error))
        }
      }
      case 'access.origin.set':
        access.setPublicOrigin(String(message.origin), message.allowed !== false)
        return devicesReply(access)
      default:
        return { type: 'access.error', request, message: 'Unknown request.' }
    }
  } catch (error) {
    return { type: 'access.error', request, message: error instanceof Error ? error.message : String(error) }
  }
}
