// SVG paths for the panel's charts. Each point sits where its time falls between the frame's start
// and end, so a chart scrolls like a time window instead of stretching.

export type Frame = { width: number; height: number; start: number; end: number }

/** The values at the bottom and top edges. */
export type Scale = { min: number; max: number }

type Point = [x: number, y: number]

function points(at: readonly number[], values: readonly number[], scale: Scale, frame: Frame): Point[] {
  const duration = frame.end - frame.start || 1
  const top = 1
  const span = frame.height - top - 1
  const range = scale.max - scale.min || 1
  return values.map((value, index) => {
    const level = (Math.min(Math.max(value, scale.min), scale.max) - scale.min) / range
    return [round(((at[index] - frame.start) / duration) * frame.width), round(top + span - level * span)]
  })
}

export function linePath(at: readonly number[], values: readonly number[], scale: Scale, frame: Frame): string {
  if (values.length === 0) return ''
  const line = points(at, values, scale, frame)
  if (line.length === 1) line.unshift([round(line[0][0] - 1), line[0][1]])
  return line.map(([x, y], index) => `${index === 0 ? 'M' : 'L'}${x} ${y}`).join(' ')
}

/** The line closed down to the bottom edge, for a filled area under it. */
export function areaPath(at: readonly number[], values: readonly number[], scale: Scale, frame: Frame): string {
  const line = linePath(at, values, scale, frame)
  if (!line) return ''
  const first = line.slice(1, line.indexOf(' '))
  const last = points(at, values, scale, frame).at(-1)?.[0] ?? frame.width
  return `${line} L${last} ${frame.height} L${first} ${frame.height} Z`
}

/** From zero to a round ceiling, for load such as CPU. */
export function fromZero(values: readonly number[], floor: number): Scale {
  return { min: 0, max: niceMax(values, floor) }
}

/** Around the values, so a level that barely moves (memory) still shows its changes. At least
 *  `minRange` tall, so noise is not blown up into peaks. */
export function around(values: readonly number[], minRange: number): Scale {
  if (values.length === 0) return { min: 0, max: minRange }
  const low = Math.min(...values)
  const high = Math.max(...values)
  const pad = Math.max((high - low) * 0.25, (minRange - (high - low)) / 2, 0)
  const min = Math.max(0, low - pad)
  return { min, max: Math.max(high + pad, min + minRange) }
}

/** A round ceiling above the largest value, so the scale does not jitter every sample. */
export function niceMax(values: readonly number[], floor: number): number {
  const peak = Math.max(floor, ...values)
  const magnitude = 10 ** Math.floor(Math.log10(peak))
  for (const step of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) {
    if (step * magnitude >= peak) return step * magnitude
  }
  return 10 * magnitude
}

function round(value: number): number {
  return Math.round(value * 10) / 10
}
