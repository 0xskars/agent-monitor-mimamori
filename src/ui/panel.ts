// The sidebar panel: mirrors the worker's snapshots and history, and sends its few actions back.
import { recordSample } from '../history'
import type { PulseHistory, PulseSnapshot } from '../protocol'
import { CATALOG_URL, releaseUrl } from '../update'
import { FILTERS, IDLE, quitKey, RANGES, renderPanel, SETTINGS, SORTS, THEMES, type ViewState } from './view'

const CONFIRM_MS = 4000
const CONFIRM_DELAY_MS = 400
const VIEW_KEY = 'agent-monitor-mimamori.view'
/** Well inside the worker's 30 s watch window, so it keeps sampling at the chosen interval. */
const WATCH_EVERY_MS = 10_000

const root = document.getElementById('app') as HTMLElement
let snapshot: PulseSnapshot | null = null
let history: PulseHistory = {}
const view: ViewState & { expanded: Set<string>; closing: Set<string> } = {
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
let confirmTimer: number | undefined
let armedAt = 0

restoreView()
applyTheme()

/** Auto leaves Orca's colours; Light or Dark sets data-theme, which panel.css answers with its own. */
function applyTheme(): void {
  if (view.theme === 'auto') delete document.documentElement.dataset.theme
  else document.documentElement.dataset.theme = view.theme
}

function paint(): void {
  // Keep keyboard focus on the control a person used across the full repaint.
  const active = document.activeElement
  const focused = active instanceof HTMLElement && root.contains(active) ? active.dataset : null
  root.innerHTML = renderPanel(snapshot, history, view, Date.now())
  if (!focused?.action) return
  const selector = [
    `[data-action="${CSS.escape(focused.action)}"]`,
    focused.handle ? `[data-handle="${CSS.escape(focused.handle)}"]` : '',
    focused.key ? `[data-key="${CSS.escape(focused.key)}"]` : '',
    focused.value ? `[data-value="${CSS.escape(focused.value)}"]` : ''
  ].join('')
  root.querySelector<HTMLElement>(selector)?.focus()
}

/** A close needs two separate presses: a double-click, or a second press within 400 ms of the
 *  first, lands on the repainted button and must not count as the confirmation. */
function confirm(target: string, press: MouseEvent): boolean {
  if (press.detail > 1) return false
  if (view.confirming === target) {
    if (Date.now() - armedAt < CONFIRM_DELAY_MS) return false
    clearTimeout(confirmTimer)
    view.confirming = null
    return true
  }
  clearTimeout(confirmTimer)
  view.confirming = target
  armedAt = Date.now()
  confirmTimer = window.setTimeout(() => {
    view.confirming = null
    paint()
  }, CONFIRM_MS)
  paint()
  return false
}

async function close(handles: string[]): Promise<void> {
  for (const handle of handles) view.closing.add(handle)
  view.notice = null
  paint()
  try {
    const result = await orca.plugin.request('pulse.close', { handles })
    const plural = (count: number) => `${count} session${count === 1 ? '' : 's'}`
    view.notice = result.failed.length > 0
      ? { tone: 'error', text: `Couldn't close ${plural(result.failed.length)}: ${result.failed[0].error}` }
      : { tone: 'info', text: `Closed ${plural(result.closed.length)}.` }
  } catch (error) {
    report(error)
  } finally {
    for (const handle of handles) view.closing.delete(handle)
    paint()
  }
}

function accept(next: PulseSnapshot): void {
  snapshot = next
  recordSample(history, next)
  for (const handle of view.expanded) if (!next.rows.some((row) => row.handle === handle)) view.expanded.delete(handle)
  paint()
}

function saveView(): void {
  try {
    localStorage.setItem(
      VIEW_KEY,
      JSON.stringify({ sort: view.sort, agentsOnly: view.agentsOnly, outsideOpen: view.outsideOpen, range: view.range, theme: view.theme })
    )
  } catch {
    // A frame without storage forgets the choice on reload.
  }
}

root.addEventListener('click', (event) => {
  const target = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-action]') : null
  if (!target) return
  const handle = target.dataset.handle ?? ''
  switch (target.dataset.action) {
    case 'toggle':
      if (view.expanded.has(handle)) view.expanded.delete(handle)
      else view.expanded.add(handle)
      paint()
      return
    case 'sort': {
      const sort = SORTS.find((option) => option.key === target.dataset.value)?.key
      if (!sort) return
      view.sort = sort
      saveView()
      paint()
      return
    }
    case 'range': {
      const range = RANGES.find((option) => option.key === target.dataset.value)?.key
      if (!range) return
      view.range = range
      saveView()
      paint()
      return
    }
    case 'outside':
      view.outsideOpen = !view.outsideOpen
      saveView()
      paint()
      return
    case 'scope':
      view.agentsOnly = target.dataset.value === 'agents'
      saveView()
      paint()
      return
    case 'settings':
      if (view.settings) {
        view.settings = null
        paint()
      } else {
        loadSettings()
        if (!view.version.info) loadVersion()
      }
      return
    case 'check-update':
      checkUpdate()
      return
    case 'open-link':
      openLink(target.dataset.value)
      return
    case 'setting': {
      const setting = SETTINGS.find((option) => option.key === target.dataset.key)
      const value: unknown = JSON.parse(target.dataset.value ?? 'null')
      if (!setting || !view.settings) return
      // Only the offered choices, or the value already set, can be pressed.
      if (!setting.choices.some((choice) => choice.value === value) && view.settings[setting.key] !== value) return
      if (typeof value !== 'number' && typeof value !== 'string' && typeof value !== 'boolean') return
      view.settings = { ...view.settings, [setting.key]: value }
      paint()
      // A fresh sample shows the change now (alerts, status bar, agents outside Orca), not at the next tick.
      orca.settings.set(setting.key, value).then(
        () => orca.plugin.request('pulse.sample').then(accept, report),
        (error: unknown) => {
          report(error)
          loadSettings()
        }
      )
      return
    }
    case 'theme-switch': {
      // Flip whatever the panel shows now: Orca's theme under Auto, else the forced one.
      const dark = view.theme === 'dark' || (view.theme === 'auto' && document.documentElement.classList.contains('dark'))
      view.theme = dark ? 'light' : 'dark'
      applyTheme()
      saveView()
      paint()
      return
    }
    case 'focus':
      orca.plugin.request('pulse.focus', { handle }).then((result) => {
        if (!result.focused) report(new Error('Orca did not move to that terminal.'))
      }, report)
      return
    case 'close':
      if (confirm(handle, event)) void close([handle])
      return
    case 'close-idle':
      if (snapshot && confirm(IDLE, event)) void close(snapshot.rows.filter((row) => row.idle).map((row) => row.handle))
      return
    case 'filter': {
      const filter = FILTERS.find((option) => option === target.dataset.value) ?? null
      view.filter = view.filter === filter ? null : filter
      paint()
      return
    }
    case 'theme': {
      const theme = THEMES.find((option) => option.key === target.dataset.value)?.key
      if (!theme) return
      view.theme = theme
      applyTheme()
      saveView()
      paint()
      return
    }
    case 'quit': {
      const pid = Number(target.dataset.value)
      if (!Number.isInteger(pid) || !confirm(quitKey(pid), event)) return
      orca.plugin.request('pulse.quit', { pid }).then(() => {
        view.notice = { tone: 'info', text: `Sent quit to pid ${pid}.` }
        paint()
      }, report)
    }
  }
})

function restoreView(): void {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(VIEW_KEY) ?? 'null')
    if (typeof saved !== 'object' || saved === null) return
    const sort = 'sort' in saved ? SORTS.find((option) => option.key === saved.sort)?.key : undefined
    if (sort) view.sort = sort
    if ('agentsOnly' in saved && typeof saved.agentsOnly === 'boolean') view.agentsOnly = saved.agentsOnly
    if ('outsideOpen' in saved && typeof saved.outsideOpen === 'boolean') view.outsideOpen = saved.outsideOpen
    const theme = 'theme' in saved ? THEMES.find((option) => option.key === saved.theme)?.key : undefined
    if (theme) view.theme = theme
    const range = 'range' in saved ? RANGES.find((option) => option.key === saved.range)?.key : undefined
    if (range) view.range = range
  } catch {
    // A frame without storage keeps the defaults.
  }
}

function report(error: unknown): void {
  view.notice = { tone: 'error', text: error instanceof Error ? error.message : String(error) }
  paint()
}

/** Opens the settings view with what Orca has saved, and refreshes it when they change elsewhere. */
function loadSettings(): void {
  orca.settings.get().then((values) => {
    view.settings = values
    paint()
  }, report)
}

/** The version the worker shipped with; asking for it never starts a sample. */
function loadVersion(): void {
  orca.plugin.request('pulse.version').then((info) => {
    view.version = { ...view.version, info }
    paint()
  }, report)
}

/** Only on a press, and one at a time: a press while one runs changes nothing. */
function checkUpdate(): void {
  if (!view.version.info || view.version.check === 'checking') return
  view.version = { ...view.version, check: 'checking' }
  paint()
  orca.plugin.request('pulse.checkUpdate').then(
    (check) => {
      view.version = { ...view.version, check }
      paint()
    },
    (error: unknown) => {
      view.version = { ...view.version, check: null }
      report(error)
    }
  )
}

/** Two fixed destinations: this plugin in Orca's plugin directory, or the GitHub page of the release
 *  the last check found. Orca asks before opening a site the first time. */
function openLink(which: string | undefined): void {
  const check = view.version.check
  const latest = check && check !== 'checking' && check.state === 'newer' ? check.latest : null
  const url = which === 'catalog' ? CATALOG_URL : which === 'release' && latest ? releaseUrl(latest) : null
  if (!url) return
  if (!orca.shell) {
    view.notice = { tone: 'info', text: `Open ${url} in your browser.` }
    paint()
    return
  }
  orca.shell.openExternal(url).then((result) => {
    if (result.reason === 'consent-unavailable') report(new Error(`Orca couldn't ask to open ${url}. Open it in your browser.`))
  }, report)
}

/** Tells the worker the panel is open; a failed heartbeat only means a slower next sample. */
function watch(): void {
  orca.plugin.request('pulse.watch').catch(() => {})
}

orca.settings.onDidChange(() => {
  if (view.settings) loadSettings()
})

watch()
setInterval(watch, WATCH_EVERY_MS)

orca.plugin.on('pulse.snapshot', accept)

orca.plugin.request('pulse.get').then((state) => {
  history = state.history
  if (state.snapshot) snapshot = state.snapshot
  paint()
  if (!state.snapshot) orca.plugin.request('pulse.sample').then(accept, report)
}, report)

paint()
