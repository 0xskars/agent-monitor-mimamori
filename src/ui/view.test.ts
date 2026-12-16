import { assert, test } from 'orca/testing'
import { AGENT_SERIES, type PulseRow, type PulseSnapshot, type Track } from '../protocol'
import { around, fromZero, linePath, niceMax } from './chart'
import { IDLE, quitKey, renderPanel, versionView, visibleRows, type ViewState } from './view'

const NOW = 1_800_000_000_000

function row(handle: string, overrides: Partial<PulseRow> = {}): PulseRow {
  return {
    kind: 'terminal',
    handle,
    title: handle,
    workspace: 'ws',
    agent: 'omp',
    state: 'working',
    stateSince: NOW - 60_000,
    task: null,
    sessionId: null,
    sessionStartedAt: null,
    tokens: null,
    messages: null,
    lastOutputAt: null,
    pid: 1,
    cpu: 1,
    memory: 1024,
    processes: 1,
    top: [],
    subagents: [],
    tool: null,
    toolCalls: 0,
    idle: false,
    ...overrides
  }
}

function snapshotOf(rows: PulseRow[]): PulseSnapshot {
  return {
    at: NOW,
    rows,
    totals: {
      agents: rows.length,
      working: 0,
      waiting: 0,
      idle: rows.filter((r) => r.idle).length,
      subagents: 0,
      cpu: rows.reduce((sum, r) => sum + (r.cpu ?? 0), 0),
      memory: 0
    },
    app: null,
    machine: { cpu: null, memory: null },
    error: null,
    closeMethod: 'cli',
    cores: 10,
    strays: []
  }
}

const VIEW: ViewState = {
  sort: 'memory',
  agentsOnly: true,
  filter: null,
  expanded: new Set(),
  confirming: null,
  closing: new Set(),
  notice: null,
  outsideOpen: false,
  range: '15m',
  settings: null,
  theme: 'auto',
  version: { info: null, check: null }
}

test('sorts by the chosen column and hides plain terminals when asked', () => {
  const rows = [
    row('small', { memory: 10, cpu: 90, sessionStartedAt: NOW - 1000 }),
    row('big', { memory: 900, cpu: 1, sessionStartedAt: NOW - 9000 }),
    row('shell', { state: null, agent: null, memory: 5000, cpu: 0.5 }),
    row('unmeasured', { memory: null, cpu: null })
  ]
  assert.deepEqual(
    visibleRows(rows, { sort: 'memory', agentsOnly: true, filter: null }).map((r) => r.handle),
    ['big', 'small', 'unmeasured']
  )
  assert.deepEqual(
    visibleRows(rows, { sort: 'cpu', agentsOnly: false, filter: null }).map((r) => r.handle),
    ['small', 'big', 'shell', 'unmeasured']
  )
  assert.deepEqual(
    visibleRows(rows, { sort: 'age', agentsOnly: true, filter: null }).map((r) => r.handle),
    ['big', 'small', 'unmeasured']
  )
  assert.deepEqual(
    visibleRows([row('done', { state: 'done' }), row('needs', { state: 'blocked' }), row('busy')], { sort: 'state', agentsOnly: true, filter: null }).map((r) => r.handle),
    ['busy', 'needs', 'done']
  )
})

test('CPU reads as a share of the whole machine, with cores in the details', () => {
  const html = renderPanel(snapshotOf([row('t', { cpu: 132 })]), {}, { ...VIEW, expanded: new Set(['t']) }, NOW)
  assert.match(html, />13%</)
  assert.ok(!html.includes('132%'))
  assert.match(html, /1\.3 cores/)
  assert.match(html, /1\.3 of 10 cores/)
})

test('the cards add up the scope the list shows, with the whole machine beside them', () => {
  const rows = [row('t', { cpu: 10, memory: 11 * 1024 ** 3 }), row('dev', { state: null, agent: null, cpu: 20, memory: 1024 ** 3 })]
  const snapshot = { ...snapshotOf(rows), machine: { cpu: 10, memory: { used: 9.3 * 1024 ** 3, total: 16 * 1024 ** 3 } } }
  const agents = renderPanel(snapshot, {}, VIEW, NOW)
  assert.match(agents, /<span>Agents RAM<\/span><span class="card-aside" title="This machine has 9\.3 GB of 16 GB in use">Machine 58%<\/span>/)
  assert.match(agents, /<span>Agents CPU<\/span><span class="card-aside"[^>]*>Machine 10%<\/span>/)
  assert.match(agents, /<strong class="card-value">11 GB<\/strong>/, 'the dev server is not an agent')
  const all = renderPanel(snapshot, {}, { ...VIEW, agentsOnly: false }, NOW)
  assert.match(all, /<span>Terminals RAM<\/span>/)
  assert.match(all, /<strong class="card-value">12 GB<\/strong>/)
  assert.match(all, /0\.3 of 10 cores/)
  assert.ok(!renderPanel(snapshotOf([row('t')]), {}, VIEW, NOW).includes('card-aside'), 'no machine figures before they are known')
})

test('titles from agents are escaped', () => {
  const html = renderPanel(snapshotOf([row('t', { title: '<img src=x onerror=alert(1)>' })]), {}, VIEW, NOW)
  assert.ok(!html.includes('<img src=x'))
  assert.ok(html.includes('&#60;img src=x'))
})

test('close asks for a second press, for one session and for every idle one', () => {
  const rows = [row('a', { idle: true, state: 'done' }), row('b', { idle: true, state: 'done' }), row('c')]
  const open = { ...VIEW, expanded: new Set(['c']) }
  assert.match(renderPanel(snapshotOf(rows), {}, open, NOW), /2 idle/)
  assert.match(renderPanel(snapshotOf(rows), {}, open, NOW), />Close idle</)
  assert.match(renderPanel(snapshotOf(rows), {}, open, NOW), />Close session</)
  assert.match(renderPanel(snapshotOf(rows), {}, { ...open, confirming: IDLE }, NOW), />Close 2\?</)
  assert.match(renderPanel(snapshotOf(rows), {}, { ...open, confirming: 'c' }, NOW), />Close it\?</)
  assert.ok(!renderPanel(snapshotOf([row('c')]), {}, VIEW, NOW).includes('Close idle'))
})

test('an agent chat reads as one, with nothing to show or close', () => {
  const chat = row('chat:c1', { kind: 'chat', state: 'done', stateSince: NOW - 2 * 3_600_000, agent: 'omp' })
  const html = renderPanel(snapshotOf([chat]), {}, { ...VIEW, expanded: new Set(['chat:c1']) }, NOW)
  assert.match(html, /Done 2h<span class="sep">·<\/span>omp chat/)
  assert.ok(!html.includes('Show in Orca') && !html.includes('Close session'))
  assert.match(renderPanel(snapshotOf([{ ...chat, state: null, stateSince: null }]), {}, VIEW, NOW), /row-meta">Chat<span class="sep">·<\/span>omp</)
})

test('the chosen sort and scope are the pressed segments', () => {
  const html = renderPanel(snapshotOf([row('a')]), {}, { ...VIEW, sort: 'tokens', agentsOnly: false }, NOW)
  assert.match(html, /data-value="tokens" aria-pressed="true"/)
  assert.match(html, /data-value="memory" aria-pressed="false"/)
  assert.match(html, /data-value="all" aria-pressed="true"/)
})

test('a row shows its live subagents and the tool it runs', () => {
  const html = renderPanel(
    snapshotOf([
      row('t', {
        subagents: [{ id: 'c#0', tool: 'task', label: 'Scout routes', startedAt: NOW - 5000 }],
        tool: { name: 'task', at: NOW - 5000, running: true }
      })
    ]),
    {},
    { ...VIEW, expanded: new Set(['t']) },
    NOW
  )
  assert.match(html, /class="tag sub">.*?1<\/span>/s)
  assert.match(html, /Scout routes/)
  assert.match(html, /task 5s/)
})

test('charts place each sample by its time, newest at the right edge, and round the scale up', () => {
  const frame = { width: 100, height: 12, start: 0, end: 10 }
  assert.equal(linePath([9, 10], [0, 10], { min: 0, max: 10 }, frame), 'M90 11 L100 1')
  assert.equal(linePath([], [], { min: 0, max: 10 }, frame), '')
  assert.equal(niceMax([0.3], 1), 1)
  assert.equal(niceMax([130], 100), 150)
  assert.deepEqual(fromZero([4.4], 1), { min: 0, max: 5 })
})

test('the chart range draws every sample up to 15 minutes and minute averages beyond', () => {
  const minute = NOW - (NOW % 60_000)
  const total: Track = {
    recent: { at: [NOW - 15_000, NOW - 10_000, NOW - 5_000, NOW], cpu: [1, 2, 3, 4], memory: [1, 2, 3, 4] },
    minutes: { at: [minute - 60_000, minute], cpu: [1, 3], memory: [1, 3] },
    count: 4
  }
  const memoryLine = (range: ViewState['range']) => {
    const html = renderPanel(snapshotOf([row('t')]), { [AGENT_SERIES]: total }, { ...VIEW, range }, NOW)
    const path = /class="card memory".*?<path class="line" d="([^"]*)"/s.exec(html)?.[1] ?? ''
    return { html, points: path.split(/[ML]/).length - 1, lastX: path.split(' ').at(-2) }
  }
  assert.equal(memoryLine('15m').points, 4)
  const hour = memoryLine('1h')
  assert.equal(hour.points, 2)
  assert.equal(hour.lastX, 'L160', 'the current minute reaches the right edge')
  assert.match(memoryLine('3h').html, /data-action="range" data-value="3h" aria-pressed="true"/)
})

test('the settings view presses the saved choice, shows a value set elsewhere, and offers Off for alerts', () => {
  const html = renderPanel(null, {}, { ...VIEW, settings: { 'alert.memoryMB': 3000, 'alert.blockedMinutes': 0 } }, NOW)
  assert.match(html, /data-action="settings" aria-label="Settings" aria-pressed="true"/)
  assert.match(html, /data-key="alert.memoryMB" data-value="3000" aria-pressed="true">3000 MB</, 'a custom limit reads as one more pressed choice')
  assert.match(html, /data-key="alert.memoryMB" data-value="0" aria-pressed="false">Off</)
  assert.match(html, /data-key="alert.blockedMinutes" data-value="0" aria-pressed="true">Off</)
  assert.match(html, /data-key="sample.seconds" data-value="5" aria-pressed="true">/, 'an unset setting shows its default')
  assert.match(html, /data-key="close.method" data-value="&#34;cli&#34;" aria-pressed="true">Background</)
  assert.ok(!html.includes('data-action="range"'), 'the chart range waits until settings close')
  assert.match(html, /data-action="theme" data-value="auto" aria-pressed="true">Auto</, 'the theme follows Orca until one is picked')
  const dark = renderPanel(null, {}, { ...VIEW, settings: {}, theme: 'dark' }, NOW)
  assert.match(dark, /data-action="theme" data-value="dark" aria-pressed="true">Dark</)
})

test('a memory chart frames the values, so a small change is visible but noise stays flat', () => {
  const steady = around([4000, 4010, 4005], 100)
  assert.ok(steady.min > 3900 && steady.max < 4110, 'zoomed in on the level')
  assert.ok(steady.max - steady.min >= 100, 'never narrower than the minimum range')
  const growing = around([1000, 3000], 100)
  assert.deepEqual(growing, { min: 500, max: 3500 })
  assert.ok(around([10], 100).min >= 0)
})

test('a status filter keeps only matching rows and marks its stat pressed', () => {
  const rows = [row('busy'), row('needs', { state: 'blocked' }), row('old', { state: 'done', idle: true })]
  const only = (filter: ViewState['filter']) => visibleRows(rows, { sort: 'memory', agentsOnly: true, filter }).map((r) => r.handle)
  assert.deepEqual(only('working'), ['busy'])
  assert.deepEqual(only('waiting'), ['needs'])
  assert.deepEqual(only('idle'), ['old'])
  const html = renderPanel(snapshotOf(rows), {}, { ...VIEW, filter: 'idle' }, NOW)
  assert.match(html, /data-value="idle" aria-pressed="true"/)
  assert.match(renderPanel(snapshotOf([row('busy')]), {}, { ...VIEW, filter: 'waiting' }, NOW), /No agent needs you right now/)
})

test('agents outside Orca are listed with where they run, and Quit asks first', () => {
  const snapshot = {
    ...snapshotOf([]),
    strays: [{ pid: 702, agent: 'omp', host: 'tmux', startedAt: NOW - 22 * 86_400_000, cpu: 5, memory: 300 * 1024 ** 2, processes: 2 }]
  }
  const closed = renderPanel(snapshot, {}, VIEW, NOW)
  assert.match(closed, /Outside Orca<\/span><span class="faint">1 agent · 300 MB/)
  assert.ok(!closed.includes('data-action="quit"'), 'the list stays closed until opened')
  const html = renderPanel(snapshot, {}, { ...VIEW, outsideOpen: true }, NOW)
  assert.match(html, /omp <span class="faint">in tmux<\/span>/)
  assert.match(html, /Running 22d/)
  assert.match(html, /data-action="quit" data-value="702"[^>]*>Quit</)
  assert.match(renderPanel(snapshot, {}, { ...VIEW, outsideOpen: true, confirming: quitKey(702) }, NOW), />Quit it\?</)
  assert.ok(!renderPanel(snapshotOf([]), {}, VIEW, NOW).includes('Outside Orca'))
})

test('the version row shows the shipped version and each answer of a check, with fixed links only', () => {
  const info = { version: '0.1.4', install: 'installed' } as const
  const at = (check: ViewState['version']['check'], install: 'installed' | 'folder' | 'dev' = 'installed') =>
    versionView({ info: { ...info, install }, check }, NOW)
  const idle = at(null)
  assert.match(idle, /<span>Version<\/span><span class="faint">v0\.1\.4<\/span>/)
  assert.match(idle, /<button class="text-button" data-action="check-update">.*Check for updates<\/button>/)
  assert.match(idle, /Checks GitHub only when you press\./)
  assert.match(versionView({ info: null, check: null }, NOW), /data-action="check-update" disabled>/, 'no check before the version is known')
  const checking = at('checking')
  assert.match(checking, /data-action="check-update" aria-disabled="true">.*Checking…/, 'stays focusable while it runs')
  assert.match(at({ state: 'current', current: '0.1.4', latest: '0.1.4', checkedAt: NOW }), /Up to date: v0\.1\.4 is the latest release\./)
  assert.match(at({ state: 'ahead', current: '0.1.4', latest: '0.1.3', checkedAt: NOW }), /newer than the latest release, v0\.1\.3\./)
  const newer = { state: 'newer', current: '0.1.4', latest: '0.1.5', checkedAt: NOW } as const
  const installed = at(newer)
  assert.match(installed, /<strong>v0\.1\.5 is available\.<\/strong>/)
  assert.match(installed, /data-action="open-link" data-value="catalog" title="https:\/\/orca\.dev\/plugins\/0xskars\/agent-monitor-mimamori">.*Get update/)
  assert.match(installed, /data-action="open-link" data-value="release"[^>]*>.*Release notes/)
  assert.ok(!/href=|https:\/\/github/.test(installed), 'the panel opens links by name, never from the page')
  for (const install of ['folder', 'dev'] as const) {
    const html = at(newer, install)
    assert.ok(!html.includes('data-value="catalog"'), `${install}: the catalog would install a second copy`)
    assert.match(html, /bring (that|the) folder to v0\.1\.5/)
  }
  const failed = (reason: 'offline' | 'rate-limited' | 'http', retryAt: number | null = null, status: number | null = null) =>
    at({ state: 'failed', reason, status, retryAt, checkedAt: NOW })
  assert.match(failed('offline'), /class="version-status error" role="status">Couldn't reach GitHub/)
  assert.match(failed('offline'), />.*Try again<\/button>/)
  assert.match(failed('rate-limited', NOW + 22 * 60_000 + 5_000), /limit for checks from this network is used up\. Try again in 23m\./)
  assert.ok(!failed('rate-limited', NOW - 1000).includes('Try again in'), 'a past reset time is not shown')
  assert.match(failed('http', null, 502), /\(HTTP 502\)/)
})

test('the settings view ends with the version row, above Done', () => {
  const html = renderPanel(null, {}, { ...VIEW, settings: {}, version: { info: { version: '0.1.4', install: 'folder' }, check: null } }, NOW)
  assert.ok(html.indexOf('aria-label="Version"') < html.indexOf('>Done</button>'))
  assert.match(html, /Installed from a folder\. Checks GitHub only when you press\./)
  assert.ok(!renderPanel(snapshotOf([]), {}, VIEW, NOW).includes('check-update'), 'only in settings')
})
