// The page's half of a phone's credential (phone/page.ts says what the two halves are), kept in localStorage: scoped to
// the page's exact origin, port included, sent in a header or the socket's subprotocol and never in a URL. Only phone
// code loads this, so the desktop window never does.

const DEVICE_KEY = 'kothar.device'

/** The page's half of a phone's credential, or '' (not a phone, not paired, or storage refused). */
export function deviceKey(storage: Pick<Storage, 'getItem'> = localStorage): string {
  try {
    return storage.getItem(DEVICE_KEY) ?? ''
  } catch {
    return ''
  }
}

/** Keeps the page's half after pairing, or forgets it (''). False when the browser won't keep it. */
export function keepDeviceKey(key: string, storage: Pick<Storage, 'setItem' | 'removeItem'> = localStorage): boolean {
  try {
    if (key) storage.setItem(DEVICE_KEY, key)
    else storage.removeItem(DEVICE_KEY)
    return true
  } catch {
    return false
  }
}
