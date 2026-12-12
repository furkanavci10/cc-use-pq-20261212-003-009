import { position, cellKey, coordinates, inside } from './geometry.js'

function cross(observations) {
  const horizontal = observations.filter(o => o.axis === 'horizontal' && o.independent)
  const vertical = observations.filter(o => o.axis === 'vertical' && o.independent)
  for (const row of horizontal) {
    const column = vertical.find(other => row.meter !== other.meter)
    if (column) return [row.name, column.name]
  }
  return []
}

function classify(points, tolerance) {
  const usable = points.filter(p => p.usable)
  if (!usable.length) {
    return { state: points.length ? 'unreadable' : 'absent', range: null, pair: [] }
  }
  const values = usable.map(p => p.depth)
  const low = Math.min(...values)
  const high = Math.max(...values)
  const range = [low, high]
  const pair = cross(usable)
  if (high - low > tolerance) return { state: 'disputed', range, pair }
  if (!pair.length) return { state: 'single', range, pair }
  return { state: 'agreed', range, pair }
}

function place(entries) {
  const bins = new Map()
  for (const { scan, run, points } of entries) {
    for (const point of points) {
      const coords = position(scan, point.seq)
      const key = cellKey(coords.x, coords.y)
      if (!bins.has(key)) bins.set(key, [])
      bins.get(key).push({
        name: scan.name,
        meter: scan.meter,
        run: run.id,
        axis: coords.axis,
        seq: point.seq,
        depth: point.depth,
        reason: point.reason,
        usable: point.usable,
        independent: point.independent
      })
    }
  }
  return bins
}

export class Mosaic {
  #data = new Map()
  #plan
  #states = new Map()

  constructor(plan, openings, entries) {
    this.#plan = plan
    const bins = place(entries)
    for (const [x, y] of coordinates(plan)) {
      const key = cellKey(x, y)
      const points = bins.get(key) ?? []
      const result = openings.has(key)
        ? { state: 'opening', range: null, pair: [] }
        : classify(points, plan.tolerance)
      this.#data.set(key, { x, y, ...result, points })
      this.#states.set(result.state, 1 + (this.#states.get(result.state) ?? 0))
    }
  }

  at(x, y) {
    inside(this.#plan, x, y)
    return this.#data.get(cellKey(x, y))
  }

  cells() {
    return this.#data.values()
  }

  summary() {
    const wall = this.#data.size - (this.#states.get('opening') ?? 0)
    const proven = this.#states.get('agreed') ?? 0
    return {
      wall,
      proven,
      remaining: wall - proven,
      surface: wall * this.#plan.pitch ** 2,
      counts: Object.fromEntries(this.#states)
    }
  }

  gaps() {
    const spans = []
    let active
    for (const cell of this.cells()) {
      if (cell.state === 'opening' || cell.state === 'agreed') {
        active = null
        continue
      }
      const axes = [...new Set(cell.points.filter(o => o.independent).map(o => o.axis))].sort()
      const cause = cell.state
      const hint = diagnose(cause, axes, cell.points)
      if (active && active.y === cell.y && active.hint === hint && active.cause === cause) {
        active.end = cell.x
      } else {
        active = { y: cell.y, start: cell.x, end: cell.x, cause, hint }
        spans.push(active)
      }
    }
    return spans
  }
}

function diagnose(cause, axes, points) {
  if (cause === 'disputed') return 'reconcile'
  if (!axes.length) {
    if (points.some(p => ['conflict', 'gap', 'unbacked'].includes(p.reason))) return 'trace'
    return 'both-axes'
  }
  if (axes.length === 2) return 'different-meter'
  return axes[0] === 'horizontal' ? 'vertical' : 'horizontal'
}

export function changedCells(before, after) {
  const changes = []
  for (const next of after.cells()) {
    const old = before.at(next.x, next.y)
    if (old.state === next.state && String(old.range) === String(next.range) &&
        String(old.pair) === String(next.pair) &&
        old.points.map(p => p.run).join() === next.points.map(p => p.run).join()) continue
    changes.push({
      x: next.x, y: next.y,
      old: { state: old.state, range: old.range, pair: old.pair },
      current: { state: next.state, range: next.range, pair: next.pair },
      removed: old.points.filter(o => !next.points.some(p => p.run === o.run)),
      added: next.points.filter(o => !old.points.some(p => p.run === o.run))
    })
  }
  return changes
}
