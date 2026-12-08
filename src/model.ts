// Joins what Orca's plugin API, its CLI and `ps` report into one row per terminal. Pure: the
// worker does the reading.
import type { AgentActivity } from './activity'
import { formatBytes, formatDuration } from './format'
import type { AgentState, CloseMethod, ProcessInfo, PulseRow, PulseSnapshot, PulseTotals, Stray } from './protocol'

// ---- Orca's resource sweep: `orca diagnostics memory --json` ----

export type Usage = { pid: number; cpu: number; memory: number }

/** An agent chat: an agent Orca runs without a terminal, keyed by Orca's own chat id. */
export type ChatUsage = { id: string; agent: string | null; name: string | null; workspaceId: string | null; workspace: string | null; cpu: number; memory: number }

/** Per pty id, the same numbers Orca's Resource Usage popover shows (memory is each process's
 *  footprint, as Activity Monitor counts it), and each agent chat's. `host` is the whole machine's
 *  memory in use. */
export type Sweep = {
  app: { cpu: number; memory: number } | null
  host: { used: number; total: number } | null
  ptys: Map<string, Usage>
  chats: ChatUsage[]
}

export function parseSweep(output: unknown): Sweep {
  const result = field(output, 'result')
  const app = field(result, 'app')
  const host = field(result, 'host')
  const ptys = new Map<string, Usage>()
  const chats: ChatUsage[] = []
  for (const worktree of list(field(result, 'worktrees'))) {
    for (const session of list(field(worktree, 'sessions'))) {
      const id = field(session, 'sessionId')
      const pid = field(session, 'pid')
      if (typeof id !== 'string' || typeof pid !== 'number') continue
      ptys.set(id, { pid, cpu: number(field(session, 'cpu')), memory: number(field(session, 'memory')) })
    }
    for (const chat of list(field(worktree, 'chats'))) {
      const id = field(chat, 'agentSessionId')
      if (typeof id !== 'string') continue
      chats.push({
        id,
        agent: text(field(chat, 'agent')),
        name: text(field(chat, 'name')),
        workspaceId: text(field(worktree, 'worktreeId')),
        workspace: text(field(worktree, 'worktreeName')),
        cpu: number(field(chat, 'cpu')),
        memory: number(field(chat, 'memory'))
      })
    }
  }
  const appCpu = field(app, 'cpu')
  const appMemory = field(app, 'memory')
  const hostUsed = field(host, 'usedMemory')
  const hostTotal = field(host, 'totalMemory')
  return {
    app: typeof appCpu === 'number' && typeof appMemory === 'number' ? { cpu: appCpu, memory: appMemory } : null,
    host: typeof hostUsed === 'number' && typeof hostTotal === 'number' && hostTotal > 0 ? { used: hostUsed, total: hostTotal } : null,
    ptys,
    chats
  }
}

// ---- The whole machine's CPU, from `os.cpus()` core times ----

export type CpuTimes = { busy: number; total: number }

/** Every core's time so far, busy (user, nice, system, interrupts) and in total. */
export function cpuTimes(cores: readonly unknown[]): CpuTimes {
  let busy = 0
  let total = 0
  for (const core of cores) {
    const times = field(core, 'times')
    const idle = number(field(times, 'idle'))
    const used = number(field(times, 'user')) + number(field(times, 'nice')) + number(field(times, 'sys')) + number(field(times, 'irq'))
    busy += used
    total += used + idle
  }
  return { busy, total }
}

/** Percent of the whole machine busy between two readings, like the menu bar; null on the first. */
export function machineCpu(before: CpuTimes | null, after: CpuTimes): number | null {
  if (!before) return null
  const total = after.total - before.total
  if (total <= 0) return null
  return Math.min(100, Math.max(0, ((after.busy - before.busy) / total) * 100))
}

// ---- `orca terminal list --json` ----

export type CliTerminal = { ptyId: string | null; lastOutputAt: number | null; agent: string | null }

/** Per terminal handle (`term_…`, the id the plugin API names terminals by). */
export function parseTerminals(output: unknown): Map<string, CliTerminal> {
  const terminals = new Map<string, CliTerminal>()
  for (const terminal of list(field(field(output, 'result'), 'terminals'))) {
    const handle = field(terminal, 'handle')
    if (typeof handle !== 'string') continue
    const ptyId = field(terminal, 'ptyId')
    const lastOutputAt = field(terminal, 'lastOutputAt')
    const agent = field(terminal, 'agentIdentity')
    terminals.set(handle, {
      ptyId: typeof ptyId === 'string' ? ptyId : null,
      lastOutputAt: typeof lastOutputAt === 'number' ? lastOutputAt : null,
      agent: typeof agent === 'string' && agent ? agent : null
    })
  }
  return terminals
}

// ---- `ps -A -o pid=,ppid=,rss=,%cpu=,etime=,time=,comm=` ----

/** `comm` comes last: it can hold spaces. */
export const PS_FORMAT = 'pid=,ppid=,rss=,%cpu=,etime=,time=,comm='

/** `cpu` is a share of one core; `cpuTime` the CPU time used so far, in ms. `app` marks a Windows
 *  desktop app's process, which may share an agent CLI's name (Claude's app runs as `claude.exe`). */
export type Proc = { pid: number; ppid: number; memory: number; cpu: number; cpuTime: number | null; elapsedMs: number; name: string; app?: boolean }

export function parsePs(output: string): Proc[] {
  const procs: Proc[] = []
  for (const line of output.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)\s+((?:\d+-)?(?:\d+:)?\d+:\d+)\s+((?:\d+-)?(?:\d+:)?\d+:\d+(?:\.\d+)?)\s+(.+?)\s*$/.exec(line)
    if (!match) continue
    const command = match[7]
    procs.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      memory: Number(match[3]) * 1024,
      cpu: Number(match[4]),
      cpuTime: parseCpuTime(match[6]),
      elapsedMs: parseElapsed(match[5]),
      name: command.slice(command.lastIndexOf('/') + 1)
    })
  }
  return procs
}

/** `ps` CPU time: macOS `mm:ss.hh` (minutes unbounded), Linux `hh:mm:ss` or `dd-hh:mm:ss`. */
export function parseCpuTime(text: string): number {
  if (!text.includes('.')) return parseElapsed(text)
  const [minutes, seconds] = text.split(':')
  return Math.round((Number(minutes) * 60 + Number(seconds)) * 1000)
}

/** `ps` elapsed time: `mm:ss`, `hh:mm:ss` or `dd-hh:mm:ss`. */
export function parseElapsed(text: string): number {
  const [days, clock] = text.includes('-') ? text.split('-') : ['0', text]
  const parts = clock.split(':').map(Number)
  while (parts.length < 3) parts.unshift(0)
  const [hours, minutes, seconds] = parts
  return (((Number(days) * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000
}

// ---- Windows: `Win32_Process` rows, as the worker's PowerShell query prints them ----

export type WindowsProcesses = { procs: Proc[]; args: Map<number, string> }

/** Rows of `{ pid, ppid, memory, cpuMs, ageMs, name, args }`; one row alone may arrive as an object.
 *  CPU is the share of one core over the process's life, as Linux `ps` reports it. Windows reuses
 *  pids, so a parent younger than its child is a stale link and is dropped. Names ignore case on
 *  Windows, so an agent CLI's is lowercased to match `isAgentCommand`, unless it is a desktop app. */
export function parseWindowsProcesses(output: unknown): WindowsProcesses {
  const rows = Array.isArray(output) ? output : output && typeof output === 'object' ? [output] : []
  const procs: Proc[] = []
  const args = new Map<number, string>()
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const { pid, ppid, memory, cpuMs, ageMs, name, args: commandLine } = row as Record<string, unknown>
    if (!isCount(pid) || !isCount(ppid) || !isCount(memory) || !isCount(cpuMs) || !isCount(ageMs) || typeof name !== 'string') continue
    const line = typeof commandLine === 'string' ? commandLine : ''
    const bare = name.replace(/\.exe$/i, '')
    const app = WINDOWS_APP.test(line)
    const agentName = !app && isAgentCommand(bare.toLowerCase()) ? bare.toLowerCase() : bare
    procs.push({ pid, ppid, memory, cpu: ageMs > 0 ? (cpuMs / ageMs) * 100 : 0, cpuTime: cpuMs, elapsedMs: ageMs, name: agentName, ...(app ? { app } : {}) })
    args.set(pid, line)
  }
  const byPid = new Map(procs.map((proc) => [proc.pid, proc]))
  for (const proc of procs) {
    const parent = byPid.get(proc.ppid)
    if (parent && parent.elapsedMs < proc.elapsedMs) proc.ppid = 0
  }
  return { procs, args }
}

/** A Windows desktop app: installed per version (`…\AnthropicClaude\app-1.2.3\claude.exe`, how
 *  Squirrel installs Electron apps) or one of an Electron app's helper processes. */
const WINDOWS_APP = /\\app-\d[^\\]*\\|\s--type=/i

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

// ---- Recent CPU ----

/** Each process's CPU time at one sample, by pid. */
export type CpuSample = { at: number; times: Map<number, { cpuTime: number; startedAt: number }> }

const CPU_WINDOW_MS = 30_000
const CPU_MIN_SPAN_MS = 1000
/** Two reads of one process's start may differ this much: `etime` is in whole seconds. */
const START_SLACK_MS = 2000

/** Sets each process's `cpu` to its share of one core since the oldest sample of it at least 1 s old
 *  and within the last 30 s; Linux and Windows average it over the process's life, and macOS decays
 *  it on its own schedule. Linux counts CPU time in whole seconds, hence the oldest sample rather than
 *  the last. A process without one keeps the `cpu` it came with. Returns the samples to keep, oldest
 *  first, this one included. */
export function recentCpu(procs: Proc[], samples: readonly CpuSample[], now: number): CpuSample[] {
  const kept = samples.filter((sample) => now - sample.at <= CPU_WINDOW_MS)
  const times: CpuSample['times'] = new Map()
  for (const proc of procs) {
    if (proc.cpuTime === null) continue
    const startedAt = now - proc.elapsedMs
    times.set(proc.pid, { cpuTime: proc.cpuTime, startedAt })
    for (const sample of kept) {
      if (now - sample.at < CPU_MIN_SPAN_MS) break
      const then = sample.times.get(proc.pid)
      if (!then || Math.abs(then.startedAt - startedAt) > START_SLACK_MS || then.cpuTime > proc.cpuTime) continue
      proc.cpu = ((proc.cpuTime - then.cpuTime) / (now - sample.at)) * 100
      break
    }
  }
  kept.push({ at: now, times })
  return kept
}

/** Login shells: never the process doing the work, nor the app hosting it. */
const SHELLS: Record<string, true> = {
  login: true,
  sh: true,
  bash: true,
  zsh: true,
  fish: true,
  nu: true,
  dash: true,
  cmd: true,
  powershell: true,
  pwsh: true
}

function isShell(name: string): boolean {
  return SHELLS[name.replace(/^-/, '').toLowerCase()] === true
}

const TOP_PROCESSES = 3

export type ProcessTree = { count: number; top: ProcessInfo[]; cpu: number; memory: number }

/** Everything under `root`, its busiest non-shell processes, and what they use together. */
export function processTree(children: Map<number, Proc[]>, root: number): ProcessTree {
  const found: Proc[] = []
  const queue = [root]
  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    for (const child of children.get(next) ?? []) {
      found.push(child)
      queue.push(child.pid)
    }
  }
  const top = found
    .filter((proc) => !isShell(proc.name))
    .sort((a, b) => b.cpu - a.cpu || b.memory - a.memory)
    .slice(0, TOP_PROCESSES)
    .map(({ pid, name, cpu, memory }) => ({ pid, name, cpu, memory }))
  return {
    count: found.length,
    top,
    cpu: found.reduce((sum, proc) => sum + proc.cpu, 0),
    memory: found.reduce((sum, proc) => sum + proc.memory, 0)
  }
}

export function childrenByParent(procs: readonly Proc[]): Map<number, Proc[]> {
  const children = new Map<number, Proc[]>()
  for (const proc of procs) {
    const siblings = children.get(proc.ppid)
    if (siblings) siblings.push(proc)
    else children.set(proc.ppid, [proc])
  }
  return children
}

// ---- Agents running outside Orca ----

/** Agent CLIs that run as a process of their own name. Node-based CLIs show up as `node`; their
 *  command line names them (`agentFromCommandLine`). */
const AGENT_COMMANDS: Record<string, true> = {
  omp: true,
  claude: true,
  codex: true,
  opencode: true,
  'cursor-agent': true,
  droid: true,
  amp: true,
  goose: true,
  crush: true,
  kimi: true,
  aider: true
}

/** Exact names: macOS and Linux CLIs are lowercase, while desktop apps such as Claude's or Goose's
 *  are capitalised. Windows names are normalised by `parseWindowsProcesses`. */
export function isAgentCommand(name: string): boolean {
  return AGENT_COMMANDS[name] === true
}

/** Runtimes that run an agent CLI as a script, showing up under their own name. */
const SCRIPT_HOSTS: Record<string, true> = { node: true, bun: true, deno: true }

export function isScriptHost(name: string): boolean {
  return SCRIPT_HOSTS[name.toLowerCase()] === true
}

/** npm packages of agent CLIs that run as a script, by the agent each one is. */
const AGENT_PACKAGES: Record<string, string> = {
  '@google/gemini-cli': 'gemini',
  '@github/copilot': 'copilot',
  '@qwen-code/qwen-code': 'qwen',
  '@anthropic-ai/claude-code': 'claude',
  '@openai/codex': 'codex',
  'opencode-ai': 'opencode',
  '@sourcegraph/amp': 'amp'
}

/** One of `AGENT_PACKAGES` as a whole path segment or argument, such as `node_modules/@google/gemini-cli/`
 *  or `npx @google/gemini-cli@latest`, in a lowercased command line with `/` separators. */
const AGENT_PACKAGE = new RegExp(`(?:^|[\\s"'/:=])(${Object.keys(AGENT_PACKAGES).join('|')})(?=[\\s"'/@]|$)`)

/** Agent CLIs' bin names, as the script a host runs. */
const AGENT_SCRIPTS: Record<string, true> = {
  gemini: true,
  copilot: true,
  qwen: true,
  claude: true,
  codex: true,
  opencode: true,
  amp: true,
  'cursor-agent': true
}

/** A script host's executable at the start of a command line, quoted or not, with or without its path. */
const HOST_PREFIX = /^\s*("?)(?:[^"]*?[/\\])??(?:node|bun|deno)(?:\.exe)?\1(?=\s|$)/i

/** The agent a script host runs, from its command line: an agent's npm package anywhere in it, or an
 *  agent's bin name as the script (the first argument after the host's flags and `run`). Without the
 *  host up front (a rewritten process title), the program itself is the script. */
export function agentFromCommandLine(commandLine: string): string | null {
  const packaged = AGENT_PACKAGE.exec(commandLine.replaceAll('\\', '/').toLowerCase())
  if (packaged) return AGENT_PACKAGES[packaged[1]]
  const host = HOST_PREFIX.exec(commandLine)
  for (const [, quoted, bare] of (host ? commandLine.slice(host[0].length) : commandLine).matchAll(/"([^"]*)"|(\S+)/g)) {
    const word = quoted ?? bare
    if (word.startsWith('-') || (host && word === 'run')) continue
    const file = word
      .slice(Math.max(word.lastIndexOf('/'), word.lastIndexOf('\\')) + 1)
      .toLowerCase()
      .replace(/\.[cm]?[jt]s$/, '')
    return AGENT_SCRIPTS[file] === true ? file : null
  }
  return null
}

/** Every process under `inside` (Orca itself and its terminals), the roots included. */
function underRoots(children: Map<number, Proc[]>, inside: readonly number[]): Set<number> {
  const under = new Set<number>()
  const queue = inside.slice()
  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    if (under.has(next)) continue
    under.add(next)
    for (const child of children.get(next) ?? []) queue.push(child.pid)
  }
  return under
}

/** Script hosts outside Orca: the only processes whose command line `findStrays` needs. */
export function scriptHostsOutside(procs: readonly Proc[], children: Map<number, Proc[]>, inside: readonly number[]): number[] {
  const excluded = underRoots(children, inside)
  return procs.filter((proc) => isScriptHost(proc.name) && !excluded.has(proc.pid)).map((proc) => proc.pid)
}

/** Agent processes outside Orca: not under any of `inside` (Orca itself and its terminals), and not
 *  started by another agent. An agent runs as its own command, or is a script host `scripts` names
 *  (pid to agent, from `agentFromCommandLine`). `host` is the app they run in (a terminal or
 *  multiplexer), or null when nothing hosts them any more. */
export function findStrays(
  procs: readonly Proc[],
  children: Map<number, Proc[]>,
  inside: readonly number[],
  now: number,
  scripts: ReadonlyMap<number, string> = new Map()
): Stray[] {
  const byPid = new Map<number, Proc>()
  for (const proc of procs) byPid.set(proc.pid, proc)
  const excluded = underRoots(children, inside)
  const agentOf = (proc: Proc): string | null => (proc.app ? null : isAgentCommand(proc.name) ? proc.name : (scripts.get(proc.pid) ?? null))
  const strays: Stray[] = []
  for (const proc of procs) {
    const agent = agentOf(proc)
    if (!agent || excluded.has(proc.pid)) continue
    let host: string | null = null
    let nested = false
    for (let parent = byPid.get(proc.ppid); parent && parent.pid > 1; parent = byPid.get(parent.ppid)) {
      if (agentOf(parent)) nested = true
      if (!host && !isShell(parent.name)) host = parent.name
    }
    if (nested) continue
    const tree = processTree(children, proc.pid)
    strays.push({
      pid: proc.pid,
      agent,
      host,
      startedAt: now - proc.elapsedMs,
      cpu: proc.cpu + tree.cpu,
      memory: proc.memory + tree.memory,
      processes: tree.count + 1
    })
  }
  return strays.sort((a, b) => b.memory - a.memory)
}

/** `ps -o pid=,args= -p …`: each process's full command line. */
export function parseArgs(output: string): Map<number, string> {
  const args = new Map<number, string>()
  for (const line of output.split('\n')) {
    const match = /^\s*(\d+)\s+(.*?)\s*$/.exec(line)
    if (match) args.set(Number(match[1]), match[2])
  }
  return args
}

/** An agent's own background helper rather than a session, such as omp's
 *  `omp __omp_worker_daemon_broker`: CLIs name internal modes with a leading `__`. */
export function isHelperProcess(commandLine: string): boolean {
  return /\s__\w/.test(commandLine)
}

/** Orca's own process trees: the app the worker runs in, and Orca's detached hosts such as
 *  `Orca Agents`, which own the terminals. Agents under them are Orca's, measured or not.
 *  Once the walk up reaches Orca it stays within Orca, so it never climbs into whatever launched
 *  it (Explorer on Windows, which would take every other terminal with it). A detached host's
 *  parent is gone (pid 1 on macOS and Linux, a dead pid on Windows) or is not Orca. */
export function orcaRoots(procs: readonly Proc[], workerPid: number): number[] {
  const byPid = new Map<number, Proc>()
  for (const proc of procs) byPid.set(proc.pid, proc)
  const isOrca = (proc: Proc | undefined): boolean => proc !== undefined && ORCA_NAME.test(proc.name)
  let app = byPid.get(workerPid)
  for (let parent = app && byPid.get(app.ppid); app && app.ppid > 1 && parent; parent = byPid.get(app.ppid)) {
    if (isOrca(app) && !isOrca(parent)) break
    app = parent
  }
  const hosts = procs.filter((proc) => isOrca(proc) && (proc.ppid <= 1 || !isOrca(byPid.get(proc.ppid)))).map((proc) => proc.pid)
  return [...new Set(app ? [app.pid, ...hosts] : hosts)]
}

const ORCA_NAME = /^orca\b/i

// ---- Plugin API reads ----

export type HostAgent = {
  terminalId: string | null
  title: string | null
  agent: string | null
  state: AgentState
  stateStartedAt: number
  sessionId?: string | null
  task?: { title: string } | null
}

export type WorkspaceView = { id: string; name: string; agents: HostAgent[]; terminals: { id: string; title?: string }[] }

export type SessionInfo = { title: string; createdAt: number | null; tokens: number; messages: number }

export type RowInput = {
  now: number
  idleMs: number
  workspaces: WorkspaceView[]
  terminals: Map<string, CliTerminal> | null
  sweep: Sweep | null
  children: Map<number, Proc[]> | null
  sessions: Map<string, SessionInfo>
  activity: (handle: string) => AgentActivity | undefined
}

export function buildRows(input: RowInput): PulseRow[] {
  const rows: PulseRow[] = []
  const seen = new Set<string>()
  for (const workspace of input.workspaces) {
    const agents = new Map<string, HostAgent>()
    for (const agent of workspace.agents) if (agent.terminalId) agents.set(agent.terminalId, agent)
    // terminal.list stops at 50 a workspace; agents past it still get a row.
    const handles = new Map<string, string | undefined>()
    for (const terminal of workspace.terminals) handles.set(terminal.id, terminal.title)
    for (const handle of agents.keys()) if (!handles.has(handle)) handles.set(handle, undefined)
    for (const [handle, terminalTitle] of handles) {
      if (seen.has(handle)) continue
      seen.add(handle)
      rows.push(buildRow(input, handle, workspace.name, terminalTitle, agents.get(handle)))
    }
  }
  rows.push(...chatRows(input, new Set(rows.map((row) => row.sessionId))))
  return rows
}

function buildRow(
  input: RowInput,
  handle: string,
  workspace: string,
  terminalTitle: string | undefined,
  agent: HostAgent | undefined
): PulseRow {
  const cli = input.terminals?.get(handle)
  const usage = cli?.ptyId ? input.sweep?.ptys.get(cli.ptyId) : undefined
  const tree = usage && input.children ? processTree(input.children, usage.pid) : null
  const session = agent?.sessionId ? input.sessions.get(agent.sessionId) : undefined
  const activity = input.activity(handle)
  const state = agent?.state ?? null
  const stateSince = agent?.stateStartedAt ?? null
  const lastOutputAt = cli?.lastOutputAt ?? null
  const quietSince = Math.max(lastOutputAt ?? 0, stateSince ?? 0)
  return {
    kind: 'terminal',
    handle,
    title: cleanTitle(agent?.title ?? terminalTitle ?? handle, workspace),
    workspace,
    agent: agent?.agent ?? cli?.agent ?? null,
    state,
    stateSince,
    task: agent?.task?.title ?? null,
    sessionId: agent?.sessionId ?? null,
    sessionStartedAt: session?.createdAt ?? null,
    tokens: session?.tokens ?? null,
    messages: session?.messages ?? null,
    lastOutputAt,
    pid: usage?.pid ?? null,
    cpu: usage?.cpu ?? null,
    memory: usage?.memory ?? null,
    processes: tree?.count ?? 0,
    top: tree?.top ?? [],
    subagents: activity?.subagents.slice() ?? [],
    tool: activity?.tool ? { ...activity.tool } : null,
    toolCalls: activity?.toolCalls ?? 0,
    idle: state === 'done' && quietSince > 0 && input.now - quietSince >= input.idleMs
  }
}

/** One row per agent chat whose session no terminal row shows. Orca's chat id is the agent's
 *  session id for some agents; for others the session is the one titled as the chat. Its status is
 *  the terminal-less agent `agents.list` gives for that session. A chat has nothing to close, so it
 *  is never idle. */
function chatRows(input: RowInput, shown: ReadonlySet<string | null>): PulseRow[] {
  const chats = input.sweep?.chats ?? []
  if (chats.length === 0) return []
  const byTitle = new Map<string, string>()
  for (const [id, session] of input.sessions) if (!byTitle.has(session.title)) byTitle.set(session.title, id)
  const agents = new Map<string, HostAgent>()
  for (const workspace of input.workspaces) {
    for (const agent of workspace.agents) if (!agent.terminalId && agent.sessionId) agents.set(agent.sessionId, agent)
  }
  const names = new Map(input.workspaces.map((workspace) => [workspace.id, workspace.name]))
  const rows: PulseRow[] = []
  for (const chat of chats) {
    const sessionId = input.sessions.has(chat.id) ? chat.id : chat.name !== null ? byTitle.get(chat.name) ?? null : null
    if (sessionId !== null && shown.has(sessionId)) continue
    const session = sessionId !== null ? input.sessions.get(sessionId) : undefined
    const agent = sessionId !== null ? agents.get(sessionId) : undefined
    const workspace = (chat.workspaceId !== null ? names.get(chat.workspaceId) : undefined) ?? chat.workspace?.replace(/ workspace$/i, '') ?? ''
    rows.push({
      kind: 'chat',
      handle: `chat:${chat.id}`,
      title: cleanTitle(chat.name ?? session?.title ?? 'Chat', workspace),
      workspace,
      agent: chat.agent ?? agent?.agent ?? null,
      state: agent?.state ?? null,
      stateSince: agent?.stateStartedAt ?? null,
      task: agent?.task?.title ?? null,
      sessionId,
      sessionStartedAt: session?.createdAt ?? null,
      tokens: session?.tokens ?? null,
      messages: session?.messages ?? null,
      lastOutputAt: null,
      pid: null,
      cpu: chat.cpu,
      memory: chat.memory,
      processes: 0,
      top: [],
      subagents: [],
      tool: null,
      toolCalls: 0,
      idle: false
    })
  }
  return rows
}

/** Agent CLIs prefix their titles with a glyph or spinner and may end them with the folder:
 *  `π - 🌱 SEED: Draft … - Workspaces` in workspace `Workspaces workspace` keeps `🌱 SEED: Draft …`. */
export function cleanTitle(title: string, workspace: string): string {
  const bare = title.replace(/^(?:[π✳\u2800-\u28FF]\s*)+(?:[-–>]\s+)?/u, '').trim() || title
  // The last " - " splits off the folder, which may itself hold hyphens (`todo-kanso`).
  const split = /^(.+) [-–] (.+)$/u.exec(bare)
  return split && workspace.toLowerCase().startsWith(split[2].trim().toLowerCase())
    ? split[1].trim()
    : bare
}

export function totalsOf(rows: readonly PulseRow[]): PulseTotals {
  const totals: PulseTotals = { agents: 0, working: 0, waiting: 0, idle: 0, subagents: 0, cpu: 0, memory: 0 }
  for (const row of rows) {
    if (row.state !== null) totals.agents++
    if (row.state === 'working') totals.working++
    if (row.state === 'blocked' || row.state === 'waiting') totals.waiting++
    if (row.idle) totals.idle++
    totals.subagents += row.subagents.length
    totals.cpu += row.cpu ?? 0
    totals.memory += row.memory ?? 0
  }
  return totals
}

/** An `agent.status.changed` event, applied between samples. */
export function applyStatus(
  snapshot: PulseSnapshot,
  event: { terminalId?: string; state: AgentState; receivedAt: number; title?: string }
): PulseSnapshot | null {
  const index = snapshot.rows.findIndex((row) => row.handle === event.terminalId)
  if (index < 0) return null
  const previous = snapshot.rows[index]
  const row: PulseRow = {
    ...previous,
    state: event.state,
    stateSince: previous.state === event.state ? previous.stateSince : event.receivedAt,
    title: event.title ? cleanTitle(event.title, previous.workspace) : previous.title,
    idle: event.state === 'done' && previous.idle
  }
  if (event.state === 'done') {
    row.subagents = []
    if (row.tool) row.tool = { ...row.tool, running: false }
  }
  const rows = snapshot.rows.slice()
  rows[index] = row
  return { ...snapshot, rows, totals: totalsOf(rows) }
}

// ---- Settings ----

export type PulseSettings = {
  sampleMs: number
  closeMethod: CloseMethod
  idleMs: number
  memoryAlertBytes: number
  waitingAlertMs: number
  showStrays: boolean
}

const HOUR = 3_600_000
const MINUTE = 60_000

export function readSettings(values: Record<string, unknown>): PulseSettings {
  return {
    sampleMs: clamp(values['sample.seconds'], 2, 60, 5) * 1000,
    closeMethod: values['close.method'] === 'focus' ? 'focus' : 'cli',
    idleMs: clamp(values['idle.hours'], 0.25, 720, 2) * HOUR,
    memoryAlertBytes: clamp(values['alert.memoryMB'], 0, 262_144, 2048) * 1024 * 1024,
    waitingAlertMs: clamp(values['alert.blockedMinutes'], 0, 1440, 10) * MINUTE,
    showStrays: values['outside.enabled'] !== false
  }
}

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback
}

// ---- Cadence ----

/** A panel counts as watching for this long after its last request. */
export const WATCH_TTL_MS = 30_000
/** How often to sample while no panel watches, unless the chosen interval is longer. */
export const IDLE_SAMPLE_MS = 30_000

/** `watchedAt` is 0 when no panel has ever asked. */
export function isWatched(now: number, watchedAt: number): boolean {
  return now - watchedAt < WATCH_TTL_MS
}

/** The wait before the next sample: the chosen interval while a panel watches, at least 30 s otherwise. */
export function nextSampleDelay({ now, watchedAt, sampleMs }: { now: number; watchedAt: number; sampleMs: number }): number {
  return isWatched(now, watchedAt) ? sampleMs : Math.max(IDLE_SAMPLE_MS, sampleMs)
}

// ---- Alerts and the status bar ----

export type Alert = { title: string; body: string }

/** What has been announced: a terminal over the RAM limit, a waiting episode by its start. */
export type AlertMemory = { memory: Set<string>; waiting: Set<string> }

/** New alerts since the last sample. Memory re-arms once it falls below 90% of the limit. */
export function alertsFor(
  rows: readonly PulseRow[],
  settings: PulseSettings,
  now: number,
  seen: AlertMemory
): Alert[] {
  const alerts: Alert[] = []
  const memoryLive = new Set<string>()
  const waitingLive = new Set<string>()
  for (const row of rows) {
    const limit = settings.memoryAlertBytes
    if (limit > 0 && row.memory !== null) {
      if (row.memory > limit) {
        memoryLive.add(row.handle)
        if (!seen.memory.has(row.handle)) {
          alerts.push({ title: `${row.title} uses ${formatBytes(row.memory)}`, body: `${row.workspace} · over ${formatBytes(limit)}` })
        }
      } else if (row.memory >= limit * 0.9 && seen.memory.has(row.handle)) {
        memoryLive.add(row.handle)
      }
    }
    const waiting = row.state === 'blocked' || row.state === 'waiting'
    if (settings.waitingAlertMs > 0 && waiting && row.stateSince !== null) {
      const key = `${row.handle}@${row.stateSince}`
      const waited = now - row.stateSince
      if (waited >= settings.waitingAlertMs) {
        waitingLive.add(key)
        if (!seen.waiting.has(key)) {
          alerts.push({ title: `${row.title} is waiting for you`, body: `${row.workspace} · ${formatDuration(waited)}` })
        }
      }
    }
  }
  seen.memory = memoryLive
  seen.waiting = waitingLive
  return alerts
}

export type StatusBarState = { text: string; tone: 'neutral' | 'accent' | 'warning' | 'danger'; tooltip: string }

/** Orca refuses a longer status bar tooltip, and one long line used to fail every sample. */
const MAX_TOOLTIP = 256

export function statusBarFor(snapshot: PulseSnapshot, settings: PulseSettings): StatusBarState {
  const { totals } = snapshot
  const overLimit = settings.memoryAlertBytes > 0 && snapshot.rows.some((row) => (row.memory ?? 0) > settings.memoryAlertBytes)
  const tone = overLimit ? 'danger' : totals.waiting > 0 ? 'warning' : totals.working > 0 ? 'accent' : 'neutral'
  const text = snapshot.error === null
    ? `${totals.working}/${totals.agents} · ${formatBytes(totals.memory)}`
    : `${totals.working}/${totals.agents} agents`
  const heaviest = snapshot.rows
    .filter((row) => row.memory !== null)
    .sort((a, b) => (b.memory ?? 0) - (a.memory ?? 0))
    .slice(0, 3)
    .map((row) => `${row.title}: ${formatBytes(row.memory ?? 0)}`)
  const lines = [
    `${totals.working} working, ${totals.waiting} waiting, ${totals.idle} idle of ${totals.agents} agents`,
    ...(totals.subagents > 0 ? [`${totals.subagents} subagents running`] : []),
    ...heaviest,
    ...(snapshot.strays.length > 0
      ? [`${snapshot.strays.length} agent${snapshot.strays.length === 1 ? '' : 's'} outside Orca: ${formatBytes(snapshot.strays.reduce((sum, stray) => sum + stray.memory, 0))}`]
      : []),
    ...(snapshot.error ? [snapshot.error] : [])
  ]
  const tooltip = lines.join('\n')
  return { text, tone, tooltip: tooltip.length <= MAX_TOOLTIP ? tooltip : `${tooltip.slice(0, MAX_TOOLTIP - 3)}...` }
}

// ---- JSON helpers ----

/** The orca CLI's `--json` envelope: null when `ok`, else its error message. */
export function cliFailure(output: unknown): string | null {
  if (field(output, 'ok') === true) return null
  const reason = field(field(output, 'error'), 'message')
  return typeof reason === 'string' ? reason : 'orca answered without ok'
}

const MAX_ERROR = 200

/** A failed command's stderr in one line: the line naming the error, as a Node stack trace has it,
 *  else the first; at most MAX_ERROR characters. '' for no output. */
export function errorLine(stderr: string): string {
  const lines = stderr.split('\n').map((line) => line.trim()).filter(Boolean)
  const line = lines.find((candidate) => /^\w*Error\b/.test(candidate)) ?? lines[0] ?? ''
  return line.length <= MAX_ERROR ? line : `${line.slice(0, MAX_ERROR - 3)}...`
}

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null && Object.hasOwn(value, key) ? Reflect.get(value, key) : undefined
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

function number(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}
