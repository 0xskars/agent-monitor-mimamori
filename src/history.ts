// Rolling RAM and CPU tracks, kept by the worker and mirrored by each open panel: every sample of
// the last 15 minutes, and one average per minute for the last three hours.
import { AGENT_SERIES, isAgentRow, TOTAL_SERIES, type PulseHistory, type PulseSnapshot, type Series, type Track } from './protocol'

export const MINUTE = 60_000
/** How long every sample is kept. */
export const RECENT_SPAN = 15 * MINUTE
/** How long minute averages are kept. */
export const MINUTES_SPAN = 3 * 60 * MINUTE

/** Appends one sample per measured terminal, for every terminal together and for the agents
 *  alone; drops terminals that are gone. */
export function recordSample(history: PulseHistory, snapshot: PulseSnapshot): void {
  const live = new Set<string>([TOTAL_SERIES, AGENT_SERIES])
  let agentCpu = 0
  let agentMemory = 0
  for (const row of snapshot.rows) {
    if (row.cpu === null || row.memory === null) continue
    live.add(row.handle)
    push(history, row.handle, snapshot.at, row.cpu, row.memory)
    if (isAgentRow(row)) {
      agentCpu += row.cpu
      agentMemory += row.memory
    }
  }
  if (snapshot.error === null) {
    push(history, TOTAL_SERIES, snapshot.at, snapshot.totals.cpu, snapshot.totals.memory)
    push(history, AGENT_SERIES, snapshot.at, agentCpu, agentMemory)
  }
  for (const key of Object.keys(history)) if (!live.has(key)) delete history[key]
}

function push(history: PulseHistory, key: string, at: number, cpu: number, memory: number): void {
  const track = (history[key] ??= { recent: emptySeries(), minutes: emptySeries(), count: 0 })
  const { recent, minutes } = track
  if (recent.at.length > 0 && recent.at[recent.at.length - 1] >= at) return
  append(recent, at, cpu, memory)
  trim(recent, at - RECENT_SPAN)
  const minute = at - (at % MINUTE)
  const last = minutes.at.length - 1
  if (last >= 0 && minutes.at[last] === minute) {
    const count = track.count
    minutes.cpu[last] = (minutes.cpu[last] * count + cpu) / (count + 1)
    minutes.memory[last] = (minutes.memory[last] * count + memory) / (count + 1)
    track.count = count + 1
  } else {
    append(minutes, minute, cpu, memory)
    track.count = 1
    trim(minutes, minute - MINUTES_SPAN)
  }
}

function emptySeries(): Series {
  return { at: [], cpu: [], memory: [] }
}

function append(series: Series, at: number, cpu: number, memory: number): void {
  series.at.push(at)
  series.cpu.push(cpu)
  series.memory.push(memory)
}

/** Drops the samples at or before `oldest`. */
function trim(series: Series, oldest: number): void {
  let drop = 0
  while (drop < series.at.length && series.at[drop] <= oldest) drop++
  if (drop === 0) return
  series.at.splice(0, drop)
  series.cpu.splice(0, drop)
  series.memory.splice(0, drop)
}
