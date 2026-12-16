import { readFileSync } from 'node:fs'
import { assert, test } from 'orca/testing'
import {
  CATALOG_URL,
  checkLatestRelease,
  compareSemVer,
  installKindOf,
  LATEST_RELEASE_API,
  manifestVersion,
  parseSemVer,
  readRelease,
  releaseUrl,
  REPOSITORY_URL,
  type Fetcher,
  type ReleaseResponse
} from './update'

const AT = 1_800_000_000_000

function headers(values: Record<string, string> = {}): ReleaseResponse['headers'] {
  return { get: (name) => values[name.toLowerCase()] ?? null }
}

function release(fields: Record<string, unknown>): string {
  return JSON.stringify({ tag_name: 'v0.1.5', draft: false, prerelease: false, html_url: 'https://evil.example/', ...fields })
}

const ok = (body: string) => readRelease('0.1.4', { status: 200, headers: headers() }, body, AT)

test('SemVer precedence follows the spec, prereleases before their release', () => {
  const ordered = ['0.9.0', '0.10.0', '1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0', '1.0.1', '1.1.0', '2.0.0']
  for (let index = 1; index < ordered.length; index++) {
    const [older, newer] = [parseSemVer(ordered[index - 1]), parseSemVer(ordered[index])]
    assert.ok(older && newer)
    assert.equal(compareSemVer(older, newer), -1, `${ordered[index - 1]} < ${ordered[index]}`)
    assert.equal(compareSemVer(newer, older), 1, `${ordered[index]} > ${ordered[index - 1]}`)
  }
  const [a, b] = [parseSemVer('1.2.3+build.5'), parseSemVer('1.2.3')]
  assert.ok(a && b)
  assert.equal(compareSemVer(a, b), 0, 'build metadata does not count')
  for (const bad of ['1.2', '01.2.3', '1.2.3-', '1.2.3-01', 'v1.2.3', ' 1.2.3', '1.2.3\n', '1.2.3.4', '', '99999999999999999999.0.0']) {
    assert.equal(parseSemVer(bad), null, JSON.stringify(bad))
  }
})

test('the latest release reads as newer, current or ahead of this copy', () => {
  assert.deepEqual(ok(release({})), { state: 'newer', current: '0.1.4', latest: '0.1.5', checkedAt: AT })
  assert.equal(ok(release({ tag_name: 'v0.1.4' })).state, 'current')
  assert.equal(ok(release({ tag_name: 'v0.1.3' })).state, 'ahead')
  assert.equal(ok(release({ tag_name: 'v0.10.0' })).state, 'newer', 'numeric, not text, order')
  const prerelease = readRelease('0.2.0-beta.1', { status: 200, headers: headers() }, release({ tag_name: 'v0.2.0' }), AT)
  assert.equal(prerelease.state, 'newer', 'a stable release is newer than its own prerelease')
  const devAhead = readRelease('0.2.0-dev.1', { status: 200, headers: headers() }, release({ tag_name: 'v0.1.5' }), AT)
  assert.equal(devAhead.state, 'ahead')
})

test('only a published, stable vX.Y.Z release counts', () => {
  const malformed = { state: 'failed', reason: 'malformed', status: null, retryAt: null, checkedAt: AT }
  assert.deepEqual(ok(release({ prerelease: true })), malformed)
  assert.deepEqual(ok(release({ draft: true })), malformed)
  assert.deepEqual(ok(release({ tag_name: 'v0.2.0-rc.1' })), malformed)
  assert.deepEqual(ok(release({ tag_name: 'v0.2.0+build' })), malformed)
  assert.deepEqual(ok(release({ tag_name: '0.2.0' })), malformed)
  assert.deepEqual(ok(release({ tag_name: 'v0.2' })), malformed)
  assert.deepEqual(ok(release({ tag_name: 42 })), malformed)
  assert.deepEqual(ok(release({ prerelease: undefined })), malformed)
  assert.deepEqual(ok('<html>'), malformed)
  assert.deepEqual(ok('null'), malformed)
  assert.deepEqual(ok('x'.repeat(1024 * 1024 + 1)), malformed)
})

test('rate limits, a missing release and server errors are told apart', () => {
  const limited = readRelease('0.1.4', { status: 403, headers: headers({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1800000600' }) }, '{}', AT)
  assert.deepEqual(limited, { state: 'failed', reason: 'rate-limited', status: null, retryAt: 1_800_000_600_000, checkedAt: AT })
  const retry = readRelease('0.1.4', { status: 429, headers: headers({ 'retry-after': '120' }) }, '', AT)
  assert.equal(retry.state === 'failed' && retry.retryAt, AT + 120_000)
  const unknownWait = readRelease('0.1.4', { status: 429, headers: headers() }, '', AT)
  assert.equal(unknownWait.state === 'failed' && unknownWait.reason, 'rate-limited')
  assert.equal(unknownWait.state === 'failed' && unknownWait.retryAt, null)
  const forbidden = readRelease('0.1.4', { status: 403, headers: headers({ 'x-ratelimit-remaining': '12' }) }, '', AT)
  assert.deepEqual(forbidden, { state: 'failed', reason: 'http', status: 403, retryAt: null, checkedAt: AT })
  const missing = readRelease('0.1.4', { status: 404, headers: headers() }, '', AT)
  assert.equal(missing.state === 'failed' && missing.reason, 'not-found')
  const down = readRelease('0.1.4', { status: 502, headers: headers() }, release({}), AT)
  assert.deepEqual(down, { state: 'failed', reason: 'http', status: 502, retryAt: null, checkedAt: AT })
})

test('one anonymous, read-only HTTPS request to this repository, with no redirects', async () => {
  const calls: { url: string; init: RequestInit }[] = []
  const fetcher: Fetcher = async (url, init) => {
    calls.push({ url, init })
    return new Response(release({}))
  }
  const result = await checkLatestRelease('0.1.4', fetcher, () => AT)
  assert.equal(result.state, 'newer')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://api.github.com/repos/0xskars/agent-monitor-mimamori/releases/latest')
  assert.equal(LATEST_RELEASE_API, calls[0].url)
  const { init } = calls[0]
  assert.equal(init.method, 'GET')
  assert.equal(init.credentials, 'omit')
  assert.equal(init.redirect, 'error')
  assert.ok(init.signal instanceof AbortSignal, 'bounded by a timeout')
  assert.equal(init.body, undefined)
  const sent = Object.keys(init.headers ?? {}).map((name) => name.toLowerCase())
  assert.deepEqual(sent.sort(), ['accept', 'user-agent', 'x-github-api-version'])
})

test('offline, a timeout and an oversized answer fail without throwing', async () => {
  const offline = await checkLatestRelease('0.1.4', () => Promise.reject(new TypeError('fetch failed')), () => AT)
  assert.deepEqual(offline, { state: 'failed', reason: 'offline', status: null, retryAt: null, checkedAt: AT })
  const timeout = new Error('The operation was aborted due to timeout')
  timeout.name = 'TimeoutError'
  const slow = await checkLatestRelease('0.1.4', () => Promise.reject(timeout), () => AT)
  assert.equal(slow.state === 'failed' && slow.reason, 'timeout')
  const broken = new ReadableStream<Uint8Array>({ start: (controller) => controller.error(timeout) })
  const bodyFails = await checkLatestRelease('0.1.4', async () => new Response(broken), () => AT)
  assert.equal(bodyFails.state === 'failed' && bodyFails.reason, 'timeout')
  let read = false
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      read = true
      controller.close()
    }
  }, { highWaterMark: 0 })
  const huge = new Response(stream, { headers: { 'content-length': String(50 * 1024 * 1024) } })
  const result = await checkLatestRelease('0.1.4', async () => huge, () => AT)
  assert.equal(result.state === 'failed' && result.reason, 'malformed')
  assert.equal(read, false, 'an oversized body is never read')
})

test('a streamed release is bounded in bytes even without Content-Length', async () => {
  const encode = new TextEncoder()
  const body = encode.encode(release({ name: 'é'.repeat(530_000) }))
  let cancelled = false
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(body.subarray(0, 800_000))
      controller.enqueue(body.subarray(800_000))
    },
    pull(controller) {
      controller.close()
    },
    cancel() {
      cancelled = true
    }
  }, { highWaterMark: 0 })
  const result = await checkLatestRelease('0.1.4', async () => new Response(stream), () => AT)
  assert.equal(result.state === 'failed' && result.reason, 'malformed')
  assert.ok(cancelled, 'stop reading at the byte limit instead of waiting for the end')
})

test('links are fixed to this repository and its catalog page', () => {
  assert.equal(releaseUrl('0.1.5'), 'https://github.com/0xskars/agent-monitor-mimamori/releases/tag/v0.1.5')
  for (const bad of ['0.1.5-rc.1', '0.1.5/../../evil', '../x', '0.1', 'javascript:alert(1)']) assert.equal(releaseUrl(bad), null, bad)
  assert.equal(CATALOG_URL, 'https://orca.dev/plugins/0xskars/agent-monitor-mimamori')
  const manifest = JSON.parse(readFileSync(new URL('../orca-plugin.json', import.meta.url), 'utf8')) as { repository: string }
  assert.equal(REPOSITORY_URL, manifest.repository, 'the checked repository is the one the manifest names')
})

test("the version comes from the manifest, and the install kind from this copy's path", () => {
  assert.equal(manifestVersion('{"version":"1.2.3-beta.1"}'), '1.2.3-beta.1')
  assert.throws(() => manifestVersion('{"version":"1.2"}'))
  assert.throws(() => manifestVersion('{}'))
  const hash = 'a'.repeat(64)
  const mac = `file:///Users/me/Library/Application%20Support/orca/plugins/0xskars.agent-monitor-mimamori/${hash}/src/worker.ts`
  assert.equal(installKindOf(mac), 'installed')
  assert.equal(installKindOf(mac.replace('0xskars.', 'local.')), 'folder')
  assert.equal(installKindOf(`file:///C:/Users/me/AppData/Roaming/orca/plugins/local.agent-monitor-mimamori/${hash}/src/worker.ts`), 'folder')
  assert.equal(installKindOf('file:///Users/me/code/agent-monitor-mimamori/src/worker.ts'), 'dev')
  assert.equal(installKindOf(`file:///Users/me/plugins/x/${'a'.repeat(12)}/src/worker.ts`), 'dev')
})
