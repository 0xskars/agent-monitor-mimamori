// The panel as HTML strings, from a snapshot, its history and the panel's own view state. Pure, so
// tests read what a person would see.
import { formatBytes, formatCount, formatCpu, formatDuration } from '../format'
import { MINUTE, RECENT_SPAN } from '../history'
import {
  AGENT_SERIES,
  isAgentRow,
  TOTAL_SERIES,
  type PulseHistory,
  type PulseRow,
  type PulseSnapshot,
  type Series,
  type Track,
  type UpdateCheck,
  type VersionInfo
} from '../protocol'
import { CATALOG_URL, CHECK_TIMEOUT_MS } from '../update'
import { areaPath, around, fromZero, linePath, type Frame, type Scale } from './chart'

export type SortKey = 'memory' | 'cpu' | 'tokens' | 'age' | 'state'

export const SORTS: readonly { key: SortKey; label: string }[] = [
  { key: 'memory', label: 'RAM' },
  { key: 'cpu', label: 'CPU' },
  { key: 'tokens', label: 'Tokens' },
  { key: 'age', label: 'Age' },
  { key: 'state', label: 'Status' }
]

export type RangeKey = '5m' | '15m' | '1h' | '3h'

/** How far back the charts reach. Up to 15 minutes they draw every sample, beyond it minute averages. */
export const RANGES: readonly { key: RangeKey; label: string; span: number }[] = [
  { key: '5m', label: '5m', span: 5 * MINUTE },
  { key: '15m', label: '15m', span: RECENT_SPAN },
  { key: '1h', label: '1h', span: 60 * MINUTE },
  { key: '3h', label: '3h', span: 3 * 60 * MINUTE }
]

/** `confirming` holds what waits for a second press: a terminal handle, `IDLE`, or `quitKey(pid)`. */
export const IDLE = 'idle'

export function quitKey(pid: number): string {
  return `pid:${pid}`
}

export type StatusFilter = 'working' | 'waiting' | 'idle'

export const FILTERS: readonly StatusFilter[] = ['working', 'waiting', 'idle']

type SettingValue = number | string | boolean

export type ThemeKey = 'auto' | 'light' | 'dark'

/** The panel's own look: Auto follows Orca's theme; Light and Dark keep it whatever Orca shows. */
export const THEMES: readonly { key: ThemeKey; label: string }[] = [
  { key: 'auto', label: 'Auto' },
  { key: 'light', label: 'Light' },
  { key: 'dark', label: 'Dark' }
]

/** The plugin's settings as the panel offers them: a few common choices each, so no typing. The same
 *  keys stay editable in Orca's Settings → Plugins, where any value in range is allowed. */
export const SETTINGS: readonly {
  key: string
  label: string
  hint: string
  fallback: SettingValue
  /** How a value outside the choices reads, after its number. */
  unit: string
  choices: readonly { value: SettingValue; label: string }[]
}[] = [
  {
    key: 'alert.memoryMB',
    label: 'Alert above RAM',
    hint: 'One notification when a session goes over it.',
    fallback: 2048,
    unit: ' MB',
    choices: [
      { value: 0, label: 'Off' },
      { value: 1024, label: '1 GB' },
      { value: 2048, label: '2 GB' },
      { value: 4096, label: '4 GB' },
      { value: 8192, label: '8 GB' }
    ]
  },
  {
    key: 'alert.blockedMinutes',
    label: 'Alert when waiting',
    hint: 'One notification when an agent has waited for you this long.',
    fallback: 10,
    unit: 'm',
    choices: [
      { value: 0, label: 'Off' },
      { value: 5, label: '5m' },
      { value: 10, label: '10m' },
      { value: 30, label: '30m' },
      { value: 60, label: '1h' }
    ]
  },
  {
    key: 'idle.hours',
    label: 'Idle after',
    hint: 'A done agent that printed nothing this long counts as idle.',
    fallback: 2,
    unit: 'h',
    choices: [
      { value: 0.5, label: '30m' },
      { value: 1, label: '1h' },
      { value: 2, label: '2h' },
      { value: 6, label: '6h' },
      { value: 24, label: '24h' }
    ]
  },
  {
    key: 'sample.seconds',
    label: 'Sample every',
    hint: 'How often RAM and CPU are read while the panel is open; every 30 s otherwise.',
    fallback: 5,
    unit: 's',
    choices: [
      { value: 2, label: '2s' },
      { value: 5, label: '5s' },
      { value: 10, label: '10s' },
      { value: 30, label: '30s' }
    ]
  },
  {
    key: 'close.method',
    label: 'Close a session',
    hint: 'In the background with the orca CLI, or show it in Orca first.',
    fallback: 'cli',
    unit: '',
    choices: [
      { value: 'cli', label: 'Background' },
      { value: 'focus', label: 'Show first' }
    ]
  },
  {
    key: 'outside.enabled',
    label: 'Agents outside Orca',
    hint: 'Agent CLIs in other terminal apps or left behind.',
    fallback: true,
    unit: '',
    choices: [
      { value: true, label: 'Show' },
      { value: false, label: 'Hide' }
    ]
  }
]

export type ViewState = {
  sort: SortKey
  agentsOnly: boolean
  /** Only rows in this status, picked from the summary line. */
  filter: StatusFilter | null
  expanded: ReadonlySet<string>
  confirming: string | null
  closing: ReadonlySet<string>
  notice: { tone: 'error' | 'info'; text: string } | null
  /** Whether the list of agents outside Orca is open; its header always shows. */
  outsideOpen: boolean
  /** How far back the charts reach. */
  range: RangeKey
  /** The plugin's settings while the settings view is open, else null. */
  settings: Readonly<Record<string, unknown>> | null
  /** Light, dark, or Orca's theme; kept by this panel, not in Orca's settings. */
  theme: ThemeKey
  /** This copy's version once the worker has said it, and the last update check a person asked for. */
  version: { info: VersionInfo | null; check: UpdateCheck | 'checking' | null }
}

const STATE_LABEL: Record<string, string> = {
  working: 'Working',
  blocked: 'Needs you',
  waiting: 'Needs you',
  done: 'Done'
}

const STATE_ORDER: Record<string, number> = { working: 0, blocked: 1, waiting: 1, done: 2 }

const MIB = 1024 ** 2

/** What one chart shows: the samples inside its range, and the time it spans. */
type Span = Series & { start: number; end: number }

/** The part of a track inside the chosen range, ending at the newest sample. A minute average is
 *  placed at the end of its minute (the current one at `end`). A chart that has less than an eighth
 *  of its range so far spans that eighth, and one with more spans what it has, so a new chart is not
 *  a sliver at the right edge. */
function spanOf(track: Track | undefined, rangeKey: RangeKey, end: number): Span {
  const range = RANGES.find((option) => option.key === rangeKey) ?? RANGES[0]
  const fine = range.span <= RECENT_SPAN
  const source = track ? (fine ? track.recent : track.minutes) : undefined
  const span: Span = { at: [], cpu: [], memory: [], start: end - range.span, end }
  if (!source) return span
  for (let index = 0; index < source.at.length; index++) {
    const at = fine ? source.at[index] : Math.min(source.at[index] + MINUTE, end)
    if (at < span.start) continue
    span.at.push(at)
    span.cpu.push(source.cpu[index])
    span.memory.push(source.memory[index])
  }
  if (span.at.length > 0) span.start = end - Math.min(range.span, Math.max(range.span / 8, end - span.at[0]))
  return span
}

function frame(width: number, height: number, span: Span): Frame {
  return { width, height, start: span.start, end: span.end }
}

/** CPU as a share of the whole machine, like the menu bar, from percent-of-one-core. */
function machineCpu(cpu: number, cores: number): number {
  return cpu / cores
}

export function renderPanel(snapshot: PulseSnapshot | null, history: PulseHistory, view: ViewState, now: number): string {
  if (view.settings) {
    const notice = view.notice ? `<p class="notice ${view.notice.tone}" role="status">${escape(view.notice.text)}</p>` : ''
    return `${header(snapshot, view, now)}${notice}${settingsView(view, now)}`
  }
  if (!snapshot) {
    return `${header(null, view, now)}<div class="empty"><span class="spinner" aria-hidden="true"></span><p>Measuring your agents…</p></div>`
  }
  const rows = visibleRows(snapshot.rows, view)
  const idle = snapshot.rows.filter((row) => row.idle && !view.closing.has(row.handle)).length
  const heaviest = Math.max(1, ...snapshot.rows.map((row) => row.memory ?? 0))
  const empty = view.filter
    ? `No ${view.filter === 'waiting' ? 'agent needs you' : `${view.filter} agents`} right now.`
    : view.agentsOnly && snapshot.rows.length > 0
      ? 'No agents right now. Show all terminals to see the rest.'
      : 'No terminals open in Orca.'
  return [
    header(snapshot, view, now),
    snapshot.error ? `<p class="notice warning" role="status">${escape(snapshot.error)}</p>` : '',
    charts(snapshot, history[view.agentsOnly ? AGENT_SERIES : TOTAL_SERIES], view),
    summary(snapshot, view, idle),
    view.notice ? `<p class="notice ${view.notice.tone}" role="status">${escape(view.notice.text)}</p>` : '',
    controls(view),
    rows.length === 0
      ? `<div class="empty"><p>${empty}</p></div>`
      : `<ul class="rows" role="list">${rows.map((row) => rowHtml(row, history[row.handle], view, heaviest, snapshot, now)).join('')}</ul>`,
    strays(snapshot, view, now)
  ].join('')
}

export function visibleRows(rows: readonly PulseRow[], view: Pick<ViewState, 'sort' | 'agentsOnly' | 'filter'>): PulseRow[] {
  const matches: Record<StatusFilter, (row: PulseRow) => boolean> = {
    working: (row) => row.state === 'working',
    waiting: (row) => row.state === 'blocked' || row.state === 'waiting',
    idle: (row) => row.idle
  }
  const shown = rows.filter(
    (row) => (!view.agentsOnly || isAgentRow(row)) && (!view.filter || matches[view.filter](row))
  )
  const byMemory = (a: PulseRow, b: PulseRow) => (b.memory ?? -1) - (a.memory ?? -1)
  const compare: Record<SortKey, (a: PulseRow, b: PulseRow) => number> = {
    memory: byMemory,
    cpu: (a, b) => (b.cpu ?? -1) - (a.cpu ?? -1) || byMemory(a, b),
    tokens: (a, b) => (b.tokens ?? -1) - (a.tokens ?? -1) || byMemory(a, b),
    age: (a, b) => (a.sessionStartedAt ?? Infinity) - (b.sessionStartedAt ?? Infinity) || byMemory(a, b),
    state: (a, b) => (STATE_ORDER[a.state ?? ''] ?? 3) - (STATE_ORDER[b.state ?? ''] ?? 3) || byMemory(a, b)
  }
  return shown.sort(compare[view.sort])
}

/** The title (its tooltip says when it last sampled), the chart range, a light/dark switch and the
 *  settings button. Sampling runs on its own; Sample now stays a command in Orca's palette. */
function header(snapshot: PulseSnapshot | null, view: ViewState, now: number): string {
  const open = view.settings !== null
  const sampled = snapshot ? `Updated ${formatDuration(now - snapshot.at)} ago` : 'Starting'
  const ranges = snapshot && !open
    ? `<div class="segmented range" role="group" aria-label="Chart range">${RANGES.map(
        (option) => `<button class="segment${option.key === view.range ? ' on' : ''}" data-action="range" data-value="${option.key}" aria-pressed="${option.key === view.range}">${option.label}</button>`
      ).join('')}</div>`
    : ''
  return `<header class="head">
    <div class="head-text"><h1 title="${sampled}">Agent Monitor Mimamori</h1>${open ? '<span class="faint">Settings</span>' : ''}</div>
    <div class="head-actions">
      ${ranges}
      <button class="icon-button theme-switch" data-action="theme-switch" aria-label="Light or dark" title="Light or dark">${ICON.sun}${ICON.moon}</button>
      <button class="icon-button${open ? ' on' : ''}" data-action="settings" aria-label="Settings" aria-pressed="${open}" title="Settings">${ICON.settings}</button>
    </div>
  </header>`
}

/** Each setting with its choices; a value set in Orca's Settings that is not one of them shows as one
 *  more pressed choice, so nothing is hidden. Saved as soon as it is pressed. */
function settingsView(view: ViewState, now: number): string {
  const values = view.settings ?? {}
  const rows = SETTINGS.map((setting) => {
    const value = values[setting.key] ?? setting.fallback
    const known = setting.choices.some((choice) => choice.value === value)
    const choices = known ? setting.choices : [...setting.choices, { value: value as SettingValue, label: `${String(value)}${setting.unit}` }]
    const buttons = choices
      .map((choice) => {
        const on = choice.value === value
        return `<button class="segment${on ? ' on' : ''}" data-action="setting" data-key="${setting.key}" data-value="${escape(JSON.stringify(choice.value))}" aria-pressed="${on}">${escape(choice.label)}</button>`
      })
      .join('')
    return `<li class="setting">
      <div class="setting-text"><span>${setting.label}</span><span class="faint">${setting.hint}</span></div>
      <div class="segmented" role="group" aria-label="${setting.label}">${buttons}</div>
    </li>`
  }).join('')
  const themes = THEMES.map(
    (option) => `<button class="segment${option.key === view.theme ? ' on' : ''}" data-action="theme" data-value="${option.key}" aria-pressed="${option.key === view.theme}">${option.label}</button>`
  ).join('')
  const theme = `<li class="setting">
      <div class="setting-text"><span>Theme</span><span class="faint">Auto follows Orca's theme.</span></div>
      <div class="segmented" role="group" aria-label="Theme">${themes}</div>
    </li>`
  return `<section class="settings" aria-label="Settings">
    <ul class="setting-list" role="list">${theme}${rows}</ul>
    <p class="faint small">Saved as you press. Orca's Settings → Plugins → Agent Monitor Mimamori has the same settings with any value.</p>
    ${versionView(view.version, now)}
    <div class="actions"><button class="text-button" data-action="settings">Done</button></div>
  </section>`
}

const INSTALL_HINT: Record<VersionInfo['install'], (latest: string) => string> = {
  installed: () =>
    "Orca's plugin directory lists a new GitHub release within about an hour; Get update opens it there. A copy pinned to a commit stays on it.",
  folder: (latest) => `Installed from a folder: bring that folder to v${latest}, then Update it in Orca's Settings → Plugins.`,
  dev: (latest) => `A development build runs from its folder: bring the folder to v${latest}.`
}

const FAILURE: Record<Extract<UpdateCheck, { state: 'failed' }>['reason'], string> = {
  offline: "Couldn't reach GitHub. Check your connection, then try again.",
  timeout: `GitHub didn't answer within ${CHECK_TIMEOUT_MS / 1000} seconds. Try again.`,
  'rate-limited': "GitHub's hourly limit for checks from this network is used up.",
  'not-found': 'GitHub has no stable release yet.',
  malformed: "GitHub's answer didn't name a stable version.",
  http: "GitHub couldn't answer right now."
}

/** The version this copy shipped, and a check against GitHub that runs only when pressed. */
export function versionView(version: ViewState['version'], now: number): string {
  const { info, check } = version
  const checking = check === 'checking'
  const failed = check !== null && check !== 'checking' && check.state === 'failed'
  const label = checking ? 'Checking…' : failed ? 'Try again' : 'Check for updates'
  const button = `<button class="text-button" data-action="check-update"${checking ? ' aria-disabled="true"' : ''}${info ? '' : ' disabled'}>${checking ? '<span class="spinner small" aria-hidden="true"></span>' : ICON.refresh}${label}</button>`
  const hint = info?.install === 'dev' ? 'Development build. ' : info?.install === 'folder' ? 'Installed from a folder. ' : ''
  let status = `${hint}Checks GitHub only when you press.`
  let actions = ''
  if (checking) status = 'Checking GitHub for the latest release…'
  else if (check?.state === 'current') status = `Up to date: v${escape(check.latest)} is the latest release.`
  else if (check?.state === 'ahead') status = `This build is newer than the latest release, v${escape(check.latest)}.`
  else if (check?.state === 'newer') {
    const latest = escape(check.latest)
    status = `<strong>v${latest} is available.</strong> ${escape(INSTALL_HINT[info?.install ?? 'installed'](check.latest))}`
    const notes = `<button class="text-button" data-action="open-link" data-value="release" title="GitHub release v${latest}">${ICON.open}Release notes</button>`
    actions =
      info?.install === 'installed'
        ? `<div class="actions version-actions"><button class="text-button primary" data-action="open-link" data-value="catalog" title="${CATALOG_URL}">${ICON.open}Get update</button>${notes}</div>`
        : `<div class="actions version-actions">${notes}</div>`
  } else if (check?.state === 'failed') {
    const wait = check.retryAt !== null && check.retryAt > now ? ` Try again in ${formatDuration(Math.ceil((check.retryAt - now) / 60_000) * 60_000)}.` : ''
    const code = check.reason === 'http' && check.status !== null ? ` (HTTP ${check.status})` : ''
    status = `${FAILURE[check.reason]}${code}${wait}`
  }
  return `<div class="version" role="group" aria-label="Version">
    <div class="setting">
      <div class="setting-text"><span>Version</span><span class="faint">${info ? `v${escape(info.version)}` : 'Reading…'}</span></div>
      ${button}
    </div>
    <p class="version-status${failed ? ' error' : ''}" role="status">${status}</p>
    ${actions}
  </div>`
}

/** The two cards add up the terminals in the Agents or All scope the list shows, each with its whole
 *  process tree; beside each label, the whole machine for comparison, as the menu bar reads it. */
function charts(snapshot: PulseSnapshot, total: Track | undefined, view: ViewState): string {
  if (snapshot.error) return ''
  const { cores, machine } = snapshot
  const counted = view.agentsOnly ? snapshot.rows.filter(isAgentRow) : snapshot.rows
  const usedCpu = counted.reduce((sum, row) => sum + (row.cpu ?? 0), 0)
  const usedMemory = counted.reduce((sum, row) => sum + (row.memory ?? 0), 0)
  const who = view.agentsOnly ? 'Agents' : 'Terminals'
  const span = spanOf(total, view.range, snapshot.at)
  const cpu = span.cpu.map((value) => machineCpu(value, cores))
  const memoryFoot = snapshot.app ? `Orca app ${formatBytes(snapshot.app.memory)}` : `${counted.length} terminals`
  const cpuFoot = `${(usedCpu / 100).toFixed(1)} of ${cores} cores`
  const memoryAside = machine.memory
    ? {
        text: `Machine ${Math.round((machine.memory.used / machine.memory.total) * 100)}%`,
        title: `This machine has ${formatBytes(machine.memory.used)} of ${formatBytes(machine.memory.total)} in use`
      }
    : null
  const cpuAside = machine.cpu === null ? null : { text: `Machine ${formatCpu(machine.cpu)}`, title: 'Every process on this machine, as the menu bar counts it' }
  return `<section class="cards" aria-label="${who}">
    ${card('memory', `${who} RAM`, memoryAside, formatBytes(usedMemory), memoryFoot, span, span.memory, around(span.memory, 256 * MIB))}
    ${card('cpu', `${who} CPU`, cpuAside, formatCpu(machineCpu(usedCpu, cores)), cpuFoot, span, cpu, fromZero(cpu, 10))}
  </section>`
}

function card(
  kind: string,
  label: string,
  aside: { text: string; title: string } | null,
  value: string,
  foot: string,
  span: Span,
  values: number[],
  scale: Scale
): string {
  const area = frame(160, 28, span)
  return `<div class="card ${kind}">
    <span class="card-label"><span>${label}</span>${aside ? `<span class="card-aside" title="${escape(aside.title)}">${aside.text}</span>` : ''}</span>
    <strong class="card-value">${value}</strong>
    <svg class="card-chart" viewBox="0 0 ${area.width} ${area.height}" preserveAspectRatio="none" aria-hidden="true">
      <path class="area" d="${areaPath(span.at, values, scale, area)}" />
      <path class="line" d="${linePath(span.at, values, scale, area)}" />
    </svg>
    <span class="faint">${foot}</span>
  </div>`
}

function summary(snapshot: PulseSnapshot, view: ViewState, idle: number): string {
  const { totals } = snapshot
  const confirming = view.confirming === IDLE
  const counts: Record<StatusFilter, { count: number; label: string }> = {
    working: { count: totals.working, label: `${totals.working} working` },
    waiting: { count: totals.waiting, label: `${totals.waiting} need${totals.waiting === 1 ? 's' : ''} you` },
    idle: { count: idle, label: `${idle} idle` }
  }
  const stats = FILTERS.map((filter) => {
    const { count, label } = counts[filter]
    const on = view.filter === filter
    return `<button class="stat ${filter}${count ? '' : ' none'}${on ? ' on' : ''}" data-action="filter" data-value="${filter}" aria-pressed="${on}"${count || on ? '' : ' disabled'} title="${on ? 'Show all' : `Show only ${filter === 'waiting' ? 'agents that need you' : filter}`}"><i></i>${label}</button>`
  })
  const sub = totals.subagents ? `<span class="stat sub"><i></i>${totals.subagents} subagent${totals.subagents === 1 ? '' : 's'}</span>` : ''
  const action = idle === 0
    ? ''
    : `<button class="text-button danger${confirming ? ' confirm' : ''}" data-action="close-idle">${confirming ? `Close ${idle}?` : 'Close idle'}</button>`
  return `<div class="summary">${stats.join('')}${sub}${action}</div>`
}

function strays(snapshot: PulseSnapshot, view: ViewState, now: number): string {
  if (snapshot.strays.length === 0) return ''
  const memory = snapshot.strays.reduce((sum, stray) => sum + stray.memory, 0)
  const items = snapshot.strays.map((stray) => {
    const key = quitKey(stray.pid)
    const confirming = view.confirming === key
    const where = stray.host ? `in ${escape(stray.host)}` : 'no app'
    return `<li class="stray">
      <span class="dot" aria-hidden="true"></span>
      <span class="row-text">
        <span class="row-title">${escape(stray.agent)} <span class="faint">${where}</span></span>
        <span class="row-meta">Running ${formatDuration(now - stray.startedAt)}<span class="sep">·</span>pid ${stray.pid}${stray.processes > 1 ? `<span class="sep">·</span>${stray.processes} processes` : ''}</span>
      </span>
      <span class="figures">
        <span class="figure">${formatBytes(stray.memory)}</span>
        <span class="figure faint">${formatCpu(machineCpu(stray.cpu, snapshot.cores))}</span>
      </span>
      <button class="text-button danger${confirming ? ' confirm' : ''}" data-action="quit" data-value="${stray.pid}" title="Ends it with SIGTERM, as closing its window would">${confirming ? 'Quit it?' : 'Quit'}</button>
    </li>`
  })
  const open = view.outsideOpen
  return `<section class="outside" aria-label="Agents outside Orca">
    <button class="outside-head" data-action="outside" aria-expanded="${open}">
      ${ICON.chevron}<span>Outside Orca</span><span class="faint">${snapshot.strays.length} agent${snapshot.strays.length === 1 ? '' : 's'} · ${formatBytes(memory)}</span>
    </button>
    ${open
      ? `<p class="faint small">Agent CLIs running in other terminal apps or left behind. Orca can't see them; quitting one ends its session.</p>
    <ul class="rows strays" role="list">${items.join('')}</ul>`
      : ''}
  </section>`
}

function controls(view: ViewState): string {
  const sorts = SORTS.map(
    (sort) => `<button class="segment${sort.key === view.sort ? ' on' : ''}" data-action="sort" data-value="${sort.key}" aria-pressed="${sort.key === view.sort}">${sort.label}</button>`
  ).join('')
  const scope = [
    { value: 'agents', label: 'Agents', on: view.agentsOnly },
    { value: 'all', label: 'All', on: !view.agentsOnly }
  ]
    .map((option) => `<button class="segment${option.on ? ' on' : ''}" data-action="scope" data-value="${option.value}" aria-pressed="${option.on}">${option.label}</button>`)
    .join('')
  return `<div class="controls">
    <div class="segmented" role="group" aria-label="Sort by">${sorts}</div>
    <div class="segmented" role="group" aria-label="Show">${scope}</div>
  </div>`
}

function rowHtml(row: PulseRow, track: Track | undefined, view: ViewState, heaviest: number, snapshot: PulseSnapshot, now: number): string {
  const expanded = view.expanded.has(row.handle)
  const closing = view.closing.has(row.handle)
  // Only Orca's own state names reach the class attribute.
  const state = row.idle ? 'idle' : row.state && STATE_LABEL[row.state] ? row.state : 'none'
  const since = row.stateSince !== null ? ` ${formatDuration(now - row.stateSince)}` : ''
  const status = row.idle ? `Idle${since}` : row.state ? `${STATE_LABEL[row.state]}${since}` : row.kind === 'chat' ? 'Chat' : 'Terminal'
  // A chat is labelled so, since it has no terminal to show; a chat with no status already reads Chat.
  const agent = row.kind === 'chat' && row.state ? `${row.agent ?? 'agent'} chat` : row.agent
  const meta = [status, agent, row.workspace].filter(Boolean).map((part) => escape(String(part))).join('<span class="sep">·</span>')
  const span = spanOf(track, view.range, snapshot.at)
  const cpu = span.cpu.map((value) => machineCpu(value, snapshot.cores))
  const spark = frame(56, 20, span)
  const share = row.memory === null ? 0 : Math.max(1, Math.round((row.memory / heaviest) * 100))
  const tags = [
    row.subagents.length > 0 ? `<span class="tag sub">${ICON.agents}${row.subagents.length}</span>` : '',
    row.tool?.running ? `<span class="tag tool">${escape(row.tool.name)} ${formatDuration(now - row.tool.at)}</span>` : '',
    row.task ? `<span class="tag" title="Dispatched task">${escape(row.task)}</span>` : ''
  ].join('')
  const handle = escape(row.handle)
  return `<li class="row is-${state}${expanded ? ' open' : ''}${closing ? ' closing' : ''}" data-handle="${handle}">
    <button class="row-main" data-action="toggle" data-handle="${handle}" aria-expanded="${expanded}">
      <svg class="meter" viewBox="0 0 100 1" preserveAspectRatio="none" aria-hidden="true"><rect width="${share}" height="1" /></svg>
      <span class="dot" aria-hidden="true"></span>
      <span class="row-text">
        <span class="row-title">${escape(row.title)}${tags}</span>
        <span class="row-meta">${meta}</span>
      </span>
      <svg class="spark" viewBox="0 0 ${spark.width} ${spark.height}" preserveAspectRatio="none" aria-hidden="true">
        <path class="area" d="${areaPath(span.at, cpu, fromZero(cpu, 2), spark)}" />
        <path class="line" d="${linePath(span.at, cpu, fromZero(cpu, 2), spark)}" />
      </svg>
      <span class="figures">
        <span class="figure">${row.memory === null ? '–' : formatBytes(row.memory)}</span>
        <span class="figure faint">${row.cpu === null ? '' : formatCpu(machineCpu(row.cpu, snapshot.cores))}</span>
      </span>
    </button>
    ${expanded ? details(row, span, view, snapshot, now) : ''}
  </li>`
}

function details(row: PulseRow, span: Span, view: ViewState, snapshot: PulseSnapshot, now: number): string {
  const facts: [string, string][] = []
  if (row.cpu !== null) facts.push(['CPU', `${formatCpu(machineCpu(row.cpu, snapshot.cores))} of this machine · ${(row.cpu / 100).toFixed(1)} cores`])
  if (row.tokens !== null) facts.push(['Tokens', `${formatCount(row.tokens)}${row.messages !== null ? ` in ${formatCount(row.messages)} messages` : ''}`])
  if (row.sessionStartedAt !== null) facts.push(['Session', `started ${formatDuration(now - row.sessionStartedAt)} ago`])
  if (row.lastOutputAt !== null) facts.push(['Output', `${formatDuration(now - row.lastOutputAt)} ago`])
  if (row.tool) facts.push([row.tool.running ? 'Running' : 'Last tool', `${row.tool.name}, ${formatDuration(now - row.tool.at)}${row.tool.running ? '' : ' ago'}`])
  if (row.toolCalls > 0) facts.push(['Tool calls', formatCount(row.toolCalls)])
  if (row.pid !== null) facts.push(['Process', `pid ${row.pid}, ${row.processes} under it`])
  const memory = span.memory
  const scale = around(memory, 64 * MIB)
  const area = frame(300, 28, span)
  const chart = memory.length > 1
    ? `<figure class="detail-chart">
        <figcaption><span>Memory</span><span class="faint">peak ${formatBytes(Math.max(...memory))}</span></figcaption>
        <svg viewBox="0 0 ${area.width} ${area.height}" preserveAspectRatio="none" aria-hidden="true">
          <path class="area" d="${areaPath(span.at, memory, scale, area)}" /><path class="line" d="${linePath(span.at, memory, scale, area)}" />
        </svg>
      </figure>`
    : ''
  const list = (title: string, items: string[]) => (items.length === 0 ? '' : `<h3>${title}</h3><ul class="plain">${items.join('')}</ul>`)
  const subagents = list(
    'Subagents',
    row.subagents.map((subagent) => `<li><span>${escape(subagent.label)}</span><span class="faint">${escape(subagent.tool)} · ${formatDuration(now - subagent.startedAt)}</span></li>`)
  )
  const processes = list(
    'Busiest processes',
    row.top.map((proc) => `<li><span>${escape(proc.name)}</span><span class="faint">${formatCpu(machineCpu(proc.cpu, snapshot.cores))} · ${formatBytes(proc.memory)}</span></li>`)
  )
  const confirming = view.confirming === row.handle
  const closing = view.closing.has(row.handle)
  const closeLabel = closing ? 'Closing…' : confirming ? 'Close it?' : 'Close session'
  const how = snapshot.closeMethod === 'focus' ? 'Orca shows the session, then closes it' : 'Closes it in the background'
  const handle = escape(row.handle)
  return `<div class="details">
    ${facts.length ? `<dl>${facts.map(([key, value]) => `<dt>${key}</dt><dd>${escape(value)}</dd>`).join('')}</dl>` : ''}
    ${chart}${subagents}${processes}
    ${row.kind === 'chat' ? '' : `<div class="actions">
      <button class="text-button" data-action="focus" data-handle="${handle}">${ICON.open}Show in Orca</button>
      <button class="text-button danger${confirming ? ' confirm' : ''}" data-action="close" data-handle="${handle}"${closing ? ' disabled' : ''} title="${how}">${closeLabel}</button>
    </div>`}
  </div>`
}

const ICON = {
  // Both draw; panel.css shows the sun on a dark panel (press for light) and the moon on a light one.
  sun: '<svg class="sun" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="3" /><path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1 1M11.6 11.6l1 1M3.4 12.6l1-1M11.6 4.4l1-1" /></svg>',
  moon: '<svg class="moon" viewBox="0 0 16 16" aria-hidden="true"><path d="M13.5 9.6A5.5 5.5 0 0 1 6.4 2.5a5.5 5.5 0 1 0 7.1 7.1z" /></svg>',
  agents:
    '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="6" cy="5.5" r="2.2" /><path d="M2 13c.4-2.2 2-3.4 4-3.4s3.6 1.2 4 3.4" /><circle cx="11.2" cy="6.2" r="1.7" /><path d="M11 9.8c1.6 0 2.7.9 3 2.6" /></svg>',
  open: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M9.5 3H13v3.5" /><path d="M13 3 7.5 8.5" /><path d="M11.5 9.5V13h-8.5V4.5H6.5" /></svg>',
  refresh: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13 3.5v3h-3" /><path d="M12.6 6.5A5 5 0 1 0 13 9.5" /></svg>',
  chevron: '<svg class="chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="m6 4 4 4-4 4" /></svg>',
  settings:
    '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 4.5h6M11.5 4.5h2M2.5 11.5h2M7.5 11.5h6" /><circle cx="10" cy="4.5" r="1.5" /><circle cx="6" cy="11.5" r="1.5" /></svg>'
}

export function escape(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
}
