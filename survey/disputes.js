import { ensure, shape, token } from '../errors.js'

function origin(point) {
  return {
    name: point.name,
    meter: point.meter,
    axis: point.axis,
    run: point.run,
    seq: point.seq,
    depth: point.depth,
    reason: point.reason
  }
}

// Keep a bounded set of witnesses even if many lines meet at the same cell.
function divergence(cell, tolerance) {
  let nearest
  let farthest
  const valid = []
  const withheld = []
  for (const point of cell.points) {
    if (!point.usable) {
      withheld.push(origin(point))
      continue
    }
    valid.push(point)
    if (!nearest || point.depth > nearest.depth) nearest = point
    if (!farthest || point.depth < farthest.depth) farthest = point
  }
  const spread = nearest.depth - farthest.depth
  const outside = valid.filter(point =>
    nearest.depth - point.depth > tolerance ||
    point.depth - farthest.depth > tolerance)
  const compatible = valid.filter(point =>
    nearest.depth - point.depth <= tolerance &&
    point.depth - farthest.depth <= tolerance)
  return {
    x: cell.x,
    y: cell.y,
    spread,
    over: spread - tolerance,
    maximum: origin(nearest),
    minimum: origin(farthest),
    involved: outside.map(origin),
    common: compatible.map(origin),
    withheld
  }
}

export function conflicts(book, request) {
  shape(request, ['op'], ['meter'])
  if (request.meter !== undefined) token(request.meter)
  const affected = []
  const strips = new Map()
  for (const cell of book.grid.cells()) {
    if (cell.state !== 'disputed') continue
    const detail = divergence(cell, book.plan.tolerance)
    if (request.meter && !detail.involved.some(p => p.meter === request.meter)) continue
    affected.push(detail)
    for (const point of detail.involved) {
      const { run, name, meter } = point
      if (!strips.has(run)) strips.set(run, { run, name, meter, seq: [], maximum: 0 })
      const record = strips.get(run)
      record.seq.push(point.seq)
      record.maximum = Math.max(record.maximum, detail.over)
    }
  }
  const runs = [...strips.values()]
  for (const row of runs) row.seq.sort((a, b) => a - b)
  affected.sort((a, b) => b.over - a.over || a.y - b.y || a.x - b.x)
  return { affected, runs }
}

function sampleRole(point, cell) {
  if (cell.state === 'opening') return 'outside'
  if (!point.usable) return 'rejected'
  if (cell.state === 'disputed') return 'disputed'
  if (!point.independent) return 'assisted'
  if (cell.pair.includes(point.name)) return 'witness'
  return 'other'
}

function makeStats(meter) {
  return {
    meter,
    lines: [],
    observations: 0,
    roles: {},
    paths: new Map(),
    missing: 0,
    conflicts: 0
  }
}

function addPath(stats, observation, cell) {
  if (observation.status === 'lost') {
    stats.missing++
    return
  }
  if (observation.status === 'conflict') {
    stats.conflicts++
    return
  }
  const { call, routine } = observation.site
  if (!stats.paths.has(call)) {
    stats.paths.set(call, { routine, call, count: 0, coordinates: new Set() })
  }
  const path = stats.paths.get(call)
  path.count++
  path.coordinates.add(cell.x + ',' + cell.y)
}

export function fieldReport(book, request) {
  shape(request, ['op'], ['meter'])
  if (request.meter !== undefined) token(request.meter)
  const stats = new Map()
  for (const entry of book.active.values()) {
    const { name, meter } = entry.scan
    if (request.meter && meter !== request.meter) continue
    if (!stats.has(meter)) stats.set(meter, makeStats(meter))
    stats.get(meter).lines.push(name)
  }
  ensure(!request.meter || stats.size, 'METER', '没有该仪器参与的在用扫带')
  for (const cell of book.grid.cells()) {
    for (const point of cell.points) {
      const group = stats.get(point.meter)
      if (!group) continue
      const role = sampleRole(point, cell)
      group.roles[role] = (group.roles[role] ?? 0) + 1
      group.observations++
      const trace = book.runs.get(point.run).points[point.seq]
      addPath(group, trace.pick, cell)
      addPath(group, trace.measure, cell)
    }
  }
  return [...stats.values()].map(group => ({
    ...group,
    lines: group.lines.sort(),
    paths: [...group.paths.values()].map(path => ({
      routine: path.routine,
      call: path.call,
      hits: path.count,
      distinctCells: path.coordinates.size
    })).sort((a, b) => a.call - b.call)
  }))
}
