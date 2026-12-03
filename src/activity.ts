// What each agent is doing right now, from Orca's agent.tool.before/after hooks: the tool it runs
// and the subagents it started with a tool call that has not returned yet.
import type { JsonValue } from 'orca/worker'
import type { Subagent, ToolActivity } from './protocol'

export type ToolEvent = { terminalId?: string; tool: string; input: JsonValue; callId?: string }

export type AgentActivity = { subagents: Subagent[]; tool: ToolActivity | null; toolCalls: number }

/** Tool names agents use to start a subagent: Claude Code `Task`/`Agent`, omp and OpenCode
 *  `task`, Codex `spawn_agent`. */
const SUBAGENT_TOOLS: Record<string, true> = {
  task: true,
  agent: true,
  spawn_agent: true,
  subagent: true,
  dispatch_agent: true,
  launch_agent: true
}

const LABEL_LENGTH = 80
/** Agents choose what they report, so keep what one terminal can pile up bounded. */
const MAX_SUBAGENTS = 32

export class ActivityTracker {
  #byTerminal = new Map<string, AgentActivity>()
  #anonymous = 0

  before(event: ToolEvent, now: number): void {
    if (!event.terminalId) return
    const activity = this.#activity(event.terminalId)
    const tool = clip(event.tool)
    activity.tool = { name: tool, at: now, running: true }
    if (SUBAGENT_TOOLS[tool.toLowerCase()] !== true) return
    const call = event.callId ?? `anonymous-${++this.#anonymous}`
    subagentLabels(event.input, tool).forEach((label, index) => {
      activity.subagents.push({ id: `${call}#${index}`, tool, label, startedAt: now })
    })
    if (activity.subagents.length > MAX_SUBAGENTS) activity.subagents.splice(0, activity.subagents.length - MAX_SUBAGENTS)
  }

  after(event: ToolEvent, now: number): void {
    if (!event.terminalId) return
    const activity = this.#activity(event.terminalId)
    const tool = clip(event.tool)
    activity.tool = { name: tool, at: now, running: false }
    activity.toolCalls++
    if (SUBAGENT_TOOLS[tool.toLowerCase()] !== true) return
    // Without a call id, the oldest call of the same tool is the one that returned.
    const first = event.callId
      ? `${event.callId}#`
      : activity.subagents.find((subagent) => subagent.tool === tool)?.id.replace(/#\d+$/, '#')
    if (first) activity.subagents = activity.subagents.filter((subagent) => !subagent.id.startsWith(first))
  }

  /** The agent finished its turn, so no tool call of it is still running. */
  settle(terminalId: string): void {
    const activity = this.#byTerminal.get(terminalId)
    if (!activity) return
    activity.subagents = []
    if (activity.tool) activity.tool.running = false
  }

  get(terminalId: string): AgentActivity | undefined {
    return this.#byTerminal.get(terminalId)
  }

  /** Forgets terminals that no longer exist. */
  retain(terminalIds: ReadonlySet<string>): void {
    for (const id of this.#byTerminal.keys()) if (!terminalIds.has(id)) this.#byTerminal.delete(id)
  }

  #activity(terminalId: string): AgentActivity {
    let activity = this.#byTerminal.get(terminalId)
    if (!activity) {
      activity = { subagents: [], tool: null, toolCalls: 0 }
      this.#byTerminal.set(terminalId, activity)
    }
    return activity
  }
}

/** One label per subagent the call starts: omp's `task` takes a `tasks` list, the others one. */
export function subagentLabels(input: JsonValue, tool: string): string[] {
  if (!isObject(input)) return [tool]
  if (Array.isArray(input.tasks) && input.tasks.length > 0) {
    return input.tasks
      .slice(0, MAX_SUBAGENTS)
      .map((task, index) => (isObject(task) ? describe(task) : null) ?? `${tool} ${index + 1}`)
  }
  return [describe(input) ?? tool]
}

function describe(value: { [key: string]: JsonValue }): string | null {
  for (const key of ['description', 'name', 'id', 'subagent_type', 'agent', 'prompt', 'task', 'message']) {
    const field = value[key]
    if (typeof field !== 'string') continue
    const line = field.trim().split('\n', 1)[0]
    if (line) return clip(line)
  }
  return null
}

function clip(text: string): string {
  return text.length > LABEL_LENGTH ? `${text.slice(0, LABEL_LENGTH - 1)}…` : text
}

function isObject(value: JsonValue): value is { [key: string]: JsonValue } {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
