// For tests: every call no agent may send (safety.ts), for the tests of both ways to Chrome.
import { REFUSED_DOMAINS, REFUSED_METHODS, TAB_NEEDS } from './safety.ts'

const IN_DOMAIN: Record<string, string[]> = {
  Browser: ['close', 'crash', 'crashGpuProcess', 'grantPermissions', 'resetPermissions', 'setPermission', 'setDownloadBehavior', 'setWindowBounds', 'getBrowserCommandLine'],
  Target: ['getTargets', 'attachToTarget', 'attachToBrowserTarget', 'createTarget', 'closeTarget', 'activateTarget', 'createBrowserContext', 'disposeBrowserContext', 'getBrowserContexts', 'setDiscoverTargets', 'setAutoAttach', 'getTargetInfo', 'exposeDevToolsProtocol'],
}
export const REFUSED_CALLS = [
  ...Object.keys(REFUSED_METHODS),
  ...Object.keys(REFUSED_DOMAINS).flatMap((domain) => (IN_DOMAIN[domain] ?? ['anything']).map((name) => `${domain}.${name}`)),
  'notAMethod',
]
// Those a tab's own session still passes on for Kothar's client, which reaches the tab's frames with them.
export const REFUSED_ON_TAB = REFUSED_CALLS.filter((method) => !TAB_NEEDS.has(method))
