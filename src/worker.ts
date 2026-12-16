// Samples every terminal on a timer: agent status from the plugin API, RAM and CPU from Orca's
// resource sweep (the orca CLI), process trees from `ps` (a PowerShell query on Windows), subagents
// from the tool hooks. The status bar item keeps this worker running while the plugin is enabled.
// Apart from that, and only when a person presses Check for updates, one request to GitHub.
import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { cpus } from 'node:os'
import { dirname, join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { ActivityTracker } from './activity'
import { recordSample } from './history'
import {
  agentFromCommandLine,
  alertsFor,
  applyStatus,
  buildRows,
  childrenByParent,
  cpuTimes,
  cliFailure,
  errorLine,
  findStrays,
  isHelperProcess,
  isScriptHost,
  isWatched,
  machineCpu,
  nextSampleDelay,
  orcaRoots,
  parseArgs,
  parsePs,
  parseWindowsProcesses,
  parseSweep,
  parseTerminals,
  PS_FORMAT,
  readSettings,
  recentCpu,
  scriptHostsOutside,
  statusBarFor,
  totalsOf,
  type AlertMemory,
  type CliTerminal,
  type CpuSample,
  type CpuTimes,
  type Proc,
  type PulseSettings,
  type SessionInfo,
  type Sweep,
  type WorkspaceView
} from './model'
import type { CloseResult, PulseHistory, PulseSnapshot, Stray, UpdateCheck, VersionInfo } from './protocol'
import { checkLatestRelease, installKindOf, manifestVersion } from './update'

/** `args` holds each process's command line when the sweep already read it (Windows). */
type ProcessTable = { procs: Proc[]; children: Map<number, Proc[]>; args?: Map<number, string> }

const SESSIONS_EVERY_MS = 30_000
/** Windows reads the process table through PowerShell, most of a second of CPU, so at most this often. */
const PROCESS_TABLE_EVERY_MS = 30_000
const SESSION_LIMIT = 200
const EXEC_TIMEOUT_MS = 15_000

/** The CLI Orca ships beside its executable: `resources/bin` on Windows (`orca.exe`) and Linux
 *  (`orca-ide`), the app bundle's `Contents/Resources/bin/orca` on macOS. A bare name is not safe:
 *  Windows finds `Orca.exe` and a Linux AppImage puts its Electron `orca-ide` first on `PATH`, and
 *  the worker's environment starts either as Node. */
function packagedCli(): string | null {
  const bundle = /^(.*?\.app)\//.exec(process.execPath)?.[1]
  const bin = join(dirname(process.execPath), 'resources', 'bin')
  const candidates =
    process.platform === 'win32'
      ? [join(bin, 'orca.exe')]
      : [...(bundle ? [join(bundle, 'Contents', 'Resources', 'bin', 'orca')] : []), join(bin, 'orca-ide'), join(bin, 'orca')]
  return candidates.find((path) => existsSync(path)) ?? null
}

/** ORCA_CLI_COMMAND when the worker's environment has it; outside a packaged Orca, Linux names the
 *  CLI orca-ide (orca is the screen reader). */
const ORCA_CLI = process.env.ORCA_CLI_COMMAND || packagedCli() || (process.platform === 'linux' ? 'orca-ide' : 'orca')

const POWERSHELL = `${process.env.SystemRoot ?? 'C:/Windows'}/System32/WindowsPowerShell/v1.0/powershell.exe`
/** Every process with what `ps` gives elsewhere, plus its command line, as JSON. */
const WINDOWS_PROCESSES = [
  '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
  '$now = Get-Date',
  '@(Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{',
  '  pid = [int64]$_.ProcessId; ppid = [int64]$_.ParentProcessId; memory = [int64]$_.WorkingSetSize',
  '  cpuMs = [int64](($_.KernelModeTime + $_.UserModeTime) / 10000)',
  '  ageMs = $(if ($_.CreationDate) { [int64][Math]::Max(0, ($now - $_.CreationDate).TotalMilliseconds) } else { [int64]0 })',
  '  name = $_.Name; args = $_.CommandLine',
  '} }) | ConvertTo-Json -Compress'
].join('\n')
const CORES = Math.max(1, cpus().length)
/** Orca's terminal handles; anything else is refused before it can reach the CLI as an argument. */
const TERMINAL_HANDLE = /^term_[\w-]+$/

let stop: (() => void) | null = null
/** The last Windows process table and when it was read. */
let windowsTable: { at: number; table: ProcessTable } | null = null

export default function activate(orca: OrcaWorkerApi): void {
  const tracker = new ActivityTracker()
  const history: PulseHistory = {}
  const alerted: AlertMemory = { memory: new Set(), waiting: new Set() }
  /** The machine's core times at the last sample, so the next one reads CPU over the interval. */
  let coresBefore: CpuTimes | null = null
  /** Recent process CPU times, so each process reads CPU over the last few seconds. */
  let cpuSamples: CpuSample[] = []
  let snapshot: PulseSnapshot | null = null
  let sessions = new Map<string, SessionInfo>()
  let sessionsAt = 0
  let running: Promise<PulseSnapshot> | null = null
  /** The pending sample, set only while the loop waits for it. */
  let timer: number | undefined
  /** When a panel last asked for anything; 0 until one does. */
  let watchedAt = 0
  let stopped = false
  let version: VersionInfo | null = null
  /** The update check in flight, so presses in several panels share one request. */
  let checking: Promise<UpdateCheck> | null = null

  /** The manifest this copy shipped with, read once; it cannot change under a running worker. */
  function versionInfo(): VersionInfo {
    version ??= {
      version: manifestVersion(readFileSync(new URL('../orca-plugin.json', import.meta.url), 'utf8')),
      install: installKindOf(import.meta.url)
    }
    return version
  }

  /** Apart from sampling: it neither marks the panel watching nor waits for a sample. */
  function checkUpdate(): Promise<UpdateCheck> {
    checking ??= checkLatestRelease(versionInfo().version, (url, init) => fetch(url, init)).finally(() => {
      checking = null
    })
    return checking
  }

  async function settings(): Promise<PulseSettings> {
    return readSettings(await orca.settings.get())
  }

  /** Every workspace's agents, chats included; terminals only where Orca counts some. */
  async function readWorkspaces(): Promise<WorkspaceView[]> {
    const { workspaces } = await orca.host.call('workspace.list', { includeStatus: true })
    const views = await Promise.all(
      workspaces.map(async (workspace): Promise<WorkspaceView | null> => {
        try {
          const [agents, terminals] = await Promise.all([
            orca.host.call('agents.list', { workspaceId: workspace.id }),
            (workspace.status?.terminalCount ?? 0) > 0 ? orca.host.call('terminal.list', { workspaceId: workspace.id }) : { terminals: [] }
          ])
          // Orca names a folder workspace "<folder> workspace"; the folder is enough here.
          const base = workspace.kind === 'folder' ? workspace.name.replace(/ workspace$/i, '') : workspace.name
          const name = workspace.project && workspace.project !== base ? `${workspace.project} · ${base}` : base
          return { id: workspace.id, name, agents: agents.agents, terminals: terminals.terminals }
        } catch (error) {
          // A workspace removed between the two calls.
          orca.log(`skipped ${workspace.id}: ${message(error)}`)
          return null
        }
      })
    )
    return views.filter((view): view is WorkspaceView => view !== null)
  }

  async function readSessions(now: number): Promise<void> {
    if (now - sessionsAt < SESSIONS_EVERY_MS) return
    sessionsAt = now
    try {
      const result = await orca.host.call('agent.listSessions', { limit: SESSION_LIMIT })
      sessions = new Map(
        result.sessions.map((session) => [
          session.sessionId,
          { title: session.title, createdAt: session.createdAt, tokens: session.totalTokens, messages: session.messageCount }
        ])
      )
    } catch (error) {
      orca.log(`agent.listSessions: ${message(error)}`)
    }
  }

  async function sample(): Promise<PulseSnapshot> {
    running ??= measure().finally(() => {
      running = null
    })
    return running
  }

  async function measure(): Promise<PulseSnapshot> {
    const now = Date.now()
    const coresNow = cpuTimes(cpus())
    const machine = machineCpu(coresBefore, coresNow)
    coresBefore = coresNow
    const config = await settings()
    const [workspaces, sweep, terminals, ps] = await Promise.all([
      readWorkspaces(),
      runJson(['diagnostics', 'memory', '--json']).then(parseSweep).then(ok, failed<Sweep>),
      runJson(['terminal', 'list', '--json']).then(parseTerminals).then(ok, failed<Map<string, CliTerminal>>),
      readProcessTable(now, (procs) => (cpuSamples = recentCpu(procs, cpuSamples, now))).then(ok, failed<ProcessTable>),
      readSessions(now)
    ])
    const rows = buildRows({
      now,
      idleMs: config.idleMs,
      workspaces,
      terminals: terminals.value,
      sweep: sweep.value,
      children: ps.value?.children ?? null,
      sessions,
      activity: (handle) => tracker.get(handle)
    })
    tracker.retain(new Set(rows.map((row) => row.handle)))
    const error = sweep.error ?? terminals.error
    let strays: Stray[] = []
    if (config.showStrays && ps.value) {
      const { procs, children } = ps.value
      const terminalPids = [...(sweep.value?.ptys.values() ?? [])].map((usage) => usage.pid)
      const inside = [...orcaRoots(procs, process.pid), ...terminalPids]
      const hosts = scriptHostsOutside(procs, children, inside)
      // Windows read every command line with the table; elsewhere one `ps` reads the script hosts'.
      const args = ps.value.args ?? (await readArgs(hosts))
      const scripts = new Map<number, string>()
      for (const pid of hosts) {
        const agent = agentFromCommandLine(args.get(pid) ?? '')
        if (agent) scripts.set(pid, agent)
      }
      strays = await withoutHelpers(args, findStrays(procs, children, inside, now, scripts))
    }
    const next: PulseSnapshot = {
      at: now,
      rows,
      totals: totalsOf(rows),
      app: sweep.value?.app ?? null,
      machine: { cpu: machine, memory: sweep.value?.host ?? null },
      error: error ? `Couldn't read RAM and CPU with \`${ORCA_CLI}\`: ${error}` : null,
      closeMethod: config.closeMethod,
      cores: CORES,
      strays
    }
    snapshot = next
    recordSample(history, next)
    publish(next, config)
    for (const alert of alertsFor(rows, config, now, alerted)) {
      void orca.host.call('notifications.show', alert).catch((failure) => orca.log(`notify: ${message(failure)}`))
    }
    return next
  }

  function publish(next: PulseSnapshot, config: PulseSettings): void {
    orca.panels.post('pulse.snapshot', next)
    void orca.host
      .call('statusBar.update', { id: 'pulse', ...statusBarFor(next, config) })
      .catch((error) => orca.log(`statusBar.update: ${message(error)}`))
  }

  async function loop(): Promise<void> {
    timer = undefined
    try {
      await sample()
    } catch (error) {
      orca.log(`sample failed: ${message(error)}`)
    }
    if (stopped) return
    const { sampleMs } = await settings().catch(() => readSettings({}))
    if (!stopped) timer = setTimeout(loop, nextSampleDelay({ now: Date.now(), watchedAt, sampleMs }))
  }

  /** Any panel request marks it watching; one that just opened gets a sample now, not after the idle wait. */
  async function watch(): Promise<void> {
    const now = Date.now()
    const opened = !isWatched(now, watchedAt)
    watchedAt = now
    if (!opened) return
    const { sampleMs } = await settings().catch(() => readSettings({}))
    if (snapshot && now - snapshot.at < sampleMs) return
    // No timer means the loop is sampling right now.
    if (timer === undefined || stopped) return
    clearTimeout(timer)
    void loop()
  }

  /** Only terminals the latest sample showed, by an id Orca issued, ever reach close or focus. */
  function shown(handle: string): boolean {
    return TERMINAL_HANDLE.test(handle) && (snapshot?.rows.some((row) => row.handle === handle) ?? false)
  }

  async function close(handles: readonly string[]): Promise<CloseResult> {
    const { closeMethod } = await settings()
    const result: CloseResult = { closed: [], failed: [] }
    for (const handle of handles) {
      if (!shown(handle)) {
        result.failed.push({ handle, error: 'Not a terminal this panel shows' })
        continue
      }
      try {
        if (closeMethod === 'cli') {
          await runJson(['terminal', 'close', '--terminal', handle, '--json'])
        } else {
          const { focused } = await orca.host.call('terminal.focus', { terminalId: handle })
          if (!focused) throw new Error('Orca did not show the terminal, so it was left open')
          await orca.host.call('terminal.close', { terminalId: handle })
        }
        result.closed.push(handle)
      } catch (error) {
        result.failed.push({ handle, error: message(error) })
      }
    }
    if (result.closed.length > 0) void sample().catch((error) => orca.log(`sample failed: ${message(error)}`))
    return result
  }

  /** Ends an agent outside Orca the way closing its window would: SIGTERM, so it can save and
   *  exit. Only a process the latest sample listed, and only while it still is that agent. */
  async function quit(pid: number): Promise<{ quit: boolean }> {
    const stray = snapshot?.strays.find((candidate) => candidate.pid === pid)
    if (!stray) throw new Error('Not an agent this panel shows')
    if (!(await stillRuns(pid, stray.agent))) throw new Error(`${stray.agent} (pid ${pid}) has already exited`)
    process.kill(pid, 'SIGTERM')
    void sample().catch((error) => orca.log(`sample failed: ${message(error)}`))
    return { quit: true }
  }

  orca.panels.handle('pulse.watch', () => {
    void watch()
    return { ok: true } as const
  })
  orca.panels.handle('pulse.get', () => {
    void watch()
    return { snapshot, history }
  })
  orca.panels.handle('pulse.sample', () => {
    void watch()
    return sample()
  })
  orca.panels.handle('pulse.close', ({ handles }) => close(handles))
  orca.panels.handle('pulse.focus', ({ handle }) => {
    if (!shown(handle)) throw new Error('Not a terminal this panel shows')
    return orca.host.call('terminal.focus', { terminalId: handle })
  })
  orca.panels.handle('pulse.quit', ({ pid }) => quit(pid))
  orca.panels.handle('pulse.version', () => versionInfo())
  orca.panels.handle('pulse.checkUpdate', () => checkUpdate())

  orca.commands.register('pulse.sample', async () => {
    const { totals } = await sample()
    return `${totals.working} working, ${totals.waiting} waiting, ${totals.idle} idle of ${totals.agents} agents`
  })

  orca.events.on('agent.status.changed', async (event) => {
    if (event.terminalId && event.state === 'done') tracker.settle(event.terminalId)
    const patched = snapshot && applyStatus(snapshot, event)
    if (!patched) return
    snapshot = patched
    publish(patched, await settings())
  })

  orca.hooks.on('agent.tool.before', (event) => {
    tracker.before(event, Date.now())
  })
  orca.hooks.on('agent.tool.after', (event) => {
    tracker.after(event, Date.now())
  })

  stop = () => {
    stopped = true
    clearTimeout(timer)
  }
  void loop()
}

export function deactivate(): void {
  stop?.()
  stop = null
}

type Outcome<T> = { value: T | null; error: string | null }

function ok<T>(value: T): Outcome<T> {
  return { value, error: null }
}

function failed<T>(error: unknown): Outcome<T> {
  return { value: null, error: message(error) }
}

/** Drops agents' own background helpers, which `comm` alone cannot tell from sessions. `known` holds
 *  the command lines already read; one `ps` call reads the rest. */
async function withoutHelpers(known: ReadonlyMap<number, string>, strays: Stray[]): Promise<Stray[]> {
  const read = await readArgs(strays.map((stray) => stray.pid).filter((pid) => !known.has(pid)))
  return strays.filter((stray) => !isHelperProcess(known.get(stray.pid) ?? read.get(stray.pid) ?? ''))
}

/** `ps -o pid=,args=` for `pids`: no call when there are none, and none read when it fails. */
async function readArgs(pids: readonly number[]): Promise<Map<number, string>> {
  if (pids.length === 0) return new Map()
  return parseArgs(await run('/bin/ps', ['-o', 'pid=,args=', '-p', pids.join(',')]).catch(() => ''))
}

/** `fresh` sees each newly read table, not a reused one, before its tree is built. */
async function readProcessTable(now: number, fresh: (procs: Proc[]) => void): Promise<ProcessTable> {
  if (process.platform === 'win32') {
    if (windowsTable && now - windowsTable.at < PROCESS_TABLE_EVERY_MS) return windowsTable.table
    const { procs, args } = parseWindowsProcesses(JSON.parse(await runPowerShell(WINDOWS_PROCESSES)))
    fresh(procs)
    windowsTable = { at: now, table: { procs, children: childrenByParent(procs), args } }
    return windowsTable.table
  }
  const procs = parsePs(await run('/bin/ps', ['-A', '-o', PS_FORMAT]))
  fresh(procs)
  return { procs, children: childrenByParent(procs) }
}

/** The bare command name `pid` runs now, or '' once it has exited. */
async function currentCommand(pid: number): Promise<string> {
  if (process.platform === 'win32') {
    const script = `(Get-Process -Id ${Math.trunc(pid)} -ErrorAction SilentlyContinue).ProcessName`
    return (await runPowerShell(script).catch(() => '')).trim()
  }
  const current = (await run('/bin/ps', ['-o', 'comm=', '-p', String(pid)]).catch(() => '')).trim()
  return current.slice(current.lastIndexOf('/') + 1)
}

/** Whether `pid` still runs `agent`: a native CLI by its name, a script host by its command line now. */
async function stillRuns(pid: number, agent: string): Promise<boolean> {
  const name = await currentCommand(pid)
  if (isScriptHost(name)) return agentFromCommandLine(await currentCommandLine(pid)) === agent
  // Windows names ignore case; parseWindowsProcesses lowercased the stray's.
  return (process.platform === 'win32' ? name.toLowerCase() : name) === agent
}

/** The full command line `pid` runs now, or '' once it has exited. */
async function currentCommandLine(pid: number): Promise<string> {
  if (process.platform === 'win32') {
    const script = `(Get-CimInstance Win32_Process -Filter "ProcessId=${Math.trunc(pid)}").CommandLine`
    return (await runPowerShell(script).catch(() => '')).trim()
  }
  return (await run('/bin/ps', ['-o', 'args=', '-p', String(pid)]).catch(() => '')).trim()
}

/** Encoded, so no quoting of the script reaches the command line. */
function runPowerShell(script: string): Promise<string> {
  return run(POWERSHELL, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')])
}

function run(file: string, args: readonly string[]): Promise<string> {
  // Promise.withResolvers is outside the ES2022 lib the plugin types target.
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: EXEC_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout)
      if (error.code === 'ENOENT') return reject(new Error(`${file} not found`))
      // The orca CLI prints its error envelope on stdout and exits non-zero.
      reject(new Error(parsedFailure(stdout) ?? (errorLine(stderr) || error.message)))
    })
  })
}

function parsedFailure(stdout: string): string | null {
  try {
    return cliFailure(JSON.parse(stdout))
  } catch {
    return null
  }
}

/** Runs the orca CLI and unwraps its `{ ok, result | error }` envelope. */
async function runJson(args: readonly string[]): Promise<unknown> {
  const output: unknown = JSON.parse(await run(ORCA_CLI, args))
  const failure = cliFailure(output)
  if (failure !== null) throw new Error(failure)
  return output
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
