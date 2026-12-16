// The version this copy ships and, only when a person asks, the latest stable GitHub release.
// One read-only HTTPS request to GitHub's public REST API: no token, cookie, or data about the user.
import type { InstallKind, UpdateCheck, UpdateFailure } from './protocol'

const REPOSITORY = '0xskars/agent-monitor-mimamori'
/** GitHub's newest release that is neither a draft nor a prerelease. */
export const LATEST_RELEASE_API = `https://api.github.com/repos/${REPOSITORY}/releases/latest`
/** The plugin in Orca's plugin directory; its Open in Orca button leads to Orca's own plugin settings. */
export const CATALOG_URL = `https://orca.dev/plugins/${REPOSITORY}`
export const REPOSITORY_URL = `https://github.com/${REPOSITORY}`
export const CHECK_TIMEOUT_MS = 10_000
/** A release answer is a few KB; anything far larger is not one. */
const MAX_BODY = 1024 * 1024

/** SemVer 2.0.0: numeric core, dot-separated prerelease identifiers; build metadata is ignored. */
export type SemVer = { major: number; minor: number; patch: number; pre: readonly (string | number)[] }

const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$/

export function parseSemVer(text: string): SemVer | null {
  const match = SEMVER.exec(text)
  if (!match) return null
  const [major, minor, patch] = [match[1], match[2], match[3]].map(Number)
  if (![major, minor, patch].every(Number.isSafeInteger)) return null
  const pre = match[4] ? match[4].split('.').map((part) => (/^\d+$/.test(part) ? Number(part) : part)) : []
  return { major, minor, patch, pre }
}

/** SemVer precedence: negative when `a` is older than `b`. A prerelease sorts before its release. */
export function compareSemVer(a: SemVer, b: SemVer): number {
  const core = a.major - b.major || a.minor - b.minor || a.patch - b.patch
  if (core !== 0) return Math.sign(core)
  if (a.pre.length === 0 || b.pre.length === 0) return Math.sign(b.pre.length - a.pre.length)
  for (let index = 0; index < Math.min(a.pre.length, b.pre.length); index++) {
    const [x, y] = [a.pre[index], b.pre[index]]
    if (x === y) continue
    // Numeric identifiers sort before alphanumeric ones.
    if (typeof x === 'number' && typeof y === 'number') return Math.sign(x - y)
    if (typeof x === 'number') return -1
    if (typeof y === 'number') return 1
    return x < y ? -1 : 1
  }
  return Math.sign(a.pre.length - b.pre.length)
}

/** A stable `X.Y.Z` only: what a release tag `vX.Y.Z` names. */
export function stableVersion(text: string): string | null {
  const version = parseSemVer(text)
  return version && version.pre.length === 0 && !text.includes('+') ? text : null
}

/** The release page of a stable version of this repository, or null for anything else. */
export function releaseUrl(version: string): string | null {
  return stableVersion(version) ? `${REPOSITORY_URL}/releases/tag/v${version}` : null
}

/** The `version` of the manifest this copy shipped with; it must be SemVer. */
export function manifestVersion(text: string): string {
  const manifest: unknown = JSON.parse(text)
  const version = typeof manifest === 'object' && manifest !== null && 'version' in manifest ? manifest.version : null
  if (typeof version !== 'string' || !parseSemVer(version)) throw new Error('orca-plugin.json has no SemVer version')
  return version
}

/** Orca installs a copy under `plugins/<key>/<content hash>/`; a `local.` key came from a folder.
 *  Anywhere else the worker runs from its own source folder, as a development load does. */
export function installKindOf(moduleUrl: string): InstallKind {
  const match = /\/plugins\/([^/]+)\/[0-9a-f]{64}\/src\/[^/]+$/.exec(new URL(moduleUrl).pathname)
  if (!match) return 'dev'
  return match[1].startsWith('local.') ? 'folder' : 'installed'
}

/** What `fetch` answered, narrowed to the parts the check reads. */
export type ReleaseResponse = { status: number; headers: { get(name: string): string | null } }
export type Fetcher = (url: string, init: RequestInit) => Promise<Response>

/** Count decoded bytes as they arrive: Content-Length may be missing or refer to compressed data. */
async function releaseBody(response: Response): Promise<string> {
  if (!response.body) return ''
  if (!response.ok || Number(response.headers.get('content-length')) > MAX_BODY) {
    await response.body.cancel()
    return ''
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let bytes = 0
  let text = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) return text + decoder.decode()
    bytes += value.byteLength
    if (bytes > MAX_BODY) {
      await reader.cancel()
      return ''
    }
    text += decoder.decode(value, { stream: true })
  }
}

/** Asks GitHub once for the latest stable release and compares it with `current`. Never throws. */
export async function checkLatestRelease(current: string, fetcher: Fetcher, now: () => number = Date.now): Promise<UpdateCheck> {
  const signal = AbortSignal.timeout(CHECK_TIMEOUT_MS)
  let response: Response
  let body: string
  try {
    response = await fetcher(LATEST_RELEASE_API, {
      method: 'GET',
      headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'agent-monitor-mimamori' },
      credentials: 'omit',
      redirect: 'error',
      signal
    })
    body = await releaseBody(response)
  } catch (error) {
    const name = error instanceof Error ? error.name : ''
    return failed(signal.aborted || name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'offline', now())
  }
  return readRelease(current, response, body, now())
}

/** Turns GitHub's answer into a result; only a `vX.Y.Z` tag of a published, stable release counts. */
export function readRelease(current: string, response: ReleaseResponse, body: string, at: number): UpdateCheck {
  const { status, headers } = response
  if (status === 429 || (status === 403 && (headers.get('x-ratelimit-remaining') === '0' || headers.get('retry-after')))) {
    const after = Number(headers.get('retry-after'))
    const reset = Number(headers.get('x-ratelimit-reset'))
    const retryAt = after > 0 ? at + after * 1000 : reset > 0 ? reset * 1000 : null
    return failed('rate-limited', at, retryAt)
  }
  if (status === 404) return failed('not-found', at)
  if (status < 200 || status >= 300) return failed('http', at, null, status)
  if (body.length > MAX_BODY) return failed('malformed', at)
  let release: unknown
  try {
    release = JSON.parse(body)
  } catch {
    return failed('malformed', at)
  }
  if (typeof release !== 'object' || release === null) return failed('malformed', at)
  const { tag_name: tag, draft, prerelease } = release as Record<string, unknown>
  const latest = typeof tag === 'string' && tag.startsWith('v') ? stableVersion(tag.slice(1)) : null
  if (!latest || draft !== false || prerelease !== false) return failed('malformed', at)
  const mine = parseSemVer(current)
  const theirs = parseSemVer(latest)
  if (!mine || !theirs) return failed('malformed', at)
  const order = compareSemVer(mine, theirs)
  return { state: order < 0 ? 'newer' : order > 0 ? 'ahead' : 'current', current, latest, checkedAt: at }
}

function failed(reason: UpdateFailure, at: number, retryAt: number | null = null, status: number | null = null): UpdateCheck {
  return { state: 'failed', reason, status, retryAt, checkedAt: at }
}
