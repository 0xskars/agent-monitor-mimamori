// The contract between the worker and the panel.
export type AgentState = 'working' | 'blocked' | 'waiting' | 'done'

export type ProcessInfo = { pid: number; name: string; cpu: number; memory: number }

/** A subagent an agent started with a tool call that has not returned yet. */
export type Subagent = { id: string; tool: string; label: string; startedAt: number }

export type ToolActivity = { name: string; at: number; running: boolean }

/** One Orca terminal, usually running an agent, or an agent chat Orca runs without a terminal. */
export type PulseRow = {
  /** A chat has no terminal to show or close, nor processes of its own to list. */
  kind: 'terminal' | 'chat'
  handle: string
  title: string
  workspace: string
  agent: string | null
  /** Null for a terminal with no agent status. */
  state: AgentState | null
  stateSince: number | null
  /** The orchestration task the agent was dispatched with. */
  task: string | null
  sessionId: string | null
  sessionStartedAt: number | null
  tokens: number | null
  messages: number | null
  lastOutputAt: number | null
  /** The terminal's process; null when Orca's resource sweep did not reach it. */
  pid: number | null
  /** Percent of one core, the whole process tree. */
  cpu: number | null
  /** Bytes, the whole process tree. */
  memory: number | null
  /** Processes under the terminal's shell, the agent included. */
  processes: number
  /** The busiest of those processes, at most three. */
  top: ProcessInfo[]
  subagents: Subagent[]
  tool: ToolActivity | null
  toolCalls: number
  idle: boolean
}

export type PulseTotals = {
  agents: number
  working: number
  waiting: number
  idle: number
  subagents: number
  cpu: number
  memory: number
}

export type PulseSnapshot = {
  at: number
  rows: PulseRow[]
  totals: PulseTotals
  /** Orca itself, outside its terminals; null without a resource sweep. */
  app: { cpu: number; memory: number } | null
  /** The whole machine, for comparison: CPU as a percent of every core (null until the second
   *  sample), memory in use and installed (null without a resource sweep). */
  machine: { cpu: number | null; memory: { used: number; total: number } | null }
  /** Why metrics are missing, when they are. */
  error: string | null
  closeMethod: CloseMethod
  /** Logical CPU cores; every `cpu` is a percent of one core, as Activity Monitor counts. */
  cores: number
  /** Agent CLIs running outside Orca; empty when that is turned off or `ps` is unavailable. */
  strays: Stray[]
}

/** An agent CLI running outside Orca: in another terminal app, a multiplexer, or left behind. */
export type Stray = {
  pid: number
  agent: string
  /** The app it runs in, such as `tmux` or `Terminal`; null when nothing hosts it any more. */
  host: string | null
  startedAt: number
  /** The process and everything under it. */
  cpu: number
  memory: number
  processes: number
}

export type CloseMethod = 'cli' | 'focus'

/** Samples oldest first, all the same length as `at`. */
export type Series = { at: number[]; cpu: number[]; memory: number[] }

/** One terminal's charts: every sample of the last 15 minutes, and one average per minute (`at` is
 *  where the minute starts) for the last three hours. `count` is how many samples the newest minute holds. */
export type Track = { recent: Series; minutes: Series; count: number }

/** Per terminal handle, plus `TOTAL_SERIES` for every terminal together and `AGENT_SERIES` for the
 *  terminals running an agent. */
export type PulseHistory = Record<string, Track>

export const TOTAL_SERIES = '*'
export const AGENT_SERIES = '*agents'

/** A terminal running an agent, as the panel's Agents scope counts it; the rest are plain shells. */
export function isAgentRow(row: Pick<PulseRow, 'state' | 'agent'>): boolean {
  return row.state !== null || row.agent !== null
}

export type CloseResult = { closed: string[]; failed: { handle: string; error: string }[] }

/** How this copy reached Orca, as its own path tells: `installed` from Orca's plugin directory or
 *  Git, `folder` from a folder on this machine, `dev` run from its source folder. */
export type InstallKind = 'installed' | 'folder' | 'dev'

/** `version` is the shipped orca-plugin.json's. */
export type VersionInfo = { version: string; install: InstallKind }

export type UpdateFailure = 'offline' | 'timeout' | 'rate-limited' | 'not-found' | 'malformed' | 'http'

/** One check against the latest stable GitHub release: `newer` means that release is newer than this
 *  copy, `ahead` that this copy is newer than any release. */
export type UpdateCheck =
  | { state: 'current' | 'newer' | 'ahead'; current: string; latest: string; checkedAt: number }
  | { state: 'failed'; reason: UpdateFailure; status: number | null; retryAt: number | null; checkedAt: number }

declare module 'orca' {
  interface PluginRequests {
    'pulse.watch': { output: { ok: true } }
    'pulse.get': { output: { snapshot: PulseSnapshot | null; history: PulseHistory } }
    'pulse.sample': { output: PulseSnapshot }
    'pulse.close': { input: { handles: string[] }; output: CloseResult }
    'pulse.focus': { input: { handle: string }; output: { focused: boolean } }
    'pulse.quit': { input: { pid: number }; output: { quit: boolean } }
    'pulse.version': { output: VersionInfo }
    'pulse.checkUpdate': { output: UpdateCheck }
  }
  interface PluginPanelEvents {
    'pulse.snapshot': PulseSnapshot
  }
}
