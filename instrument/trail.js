import { position } from '../survey/geometry.js'
import { ensure, number, shape, token } from '../errors.js'

function edgeFor(layout, call) {
  number(call, 0, Number.MAX_SAFE_INTEGER, 'call')
  const edge = layout.edges.find(item => item.call === call)
  ensure(edge, 'CALL', '需要记录点的调用指令偏移')
  return edge
}

function hit(entry, point, book) {
  const { x, y } = position(entry.scan, point.seq)
  const active = entry.until === null
  return {
    run: entry.run.id,
    name: entry.scan.name,
    seq: point.seq,
    x, y,
    active,
    reason: point.reason,
    label: active ? book.condition.label(x, y) : null,
    role: active ? book.grid.at(x, y).pair.includes(entry.scan.name) : false
  }
}

export function byCall(layout, book, query) {
  shape(query, ['op', 'call'], ['meter', 'past'])
  const edge = edgeFor(layout, query.call)
  if (query.meter !== undefined) token(query.meter)
  if (query.past !== undefined) ensure(typeof query.past === 'boolean', 'FLAG', 'past 需要布尔值')
  const hits = []
  const uncertain = []
  let misses = 0
  const pick = ['first_echo', 'weak_echo', 'back_echo', 'no_return'].includes(edge.routine)
  const entries = query.past ? book.runs.values() : book.active.values()
  for (const entry of entries) {
    if (query.meter && entry.scan.meter !== query.meter) continue
    for (const point of entry.points) {
      const observation = pick ? point.pick : point.measure
      if (observation.status !== 'seen') uncertain.push(hit(entry, point, book))
      else if (observation.site.call === edge.call) hits.push(hit(entry, point, book))
      else misses++
    }
  }
  return { edge, hits, uncertain, misses }
}

function locatePoint(book, ref) {
  shape(ref, ['run', 'seq'])
  const entry = book.runs.get(ref.run)
  ensure(entry, 'RUN', '找不到现场')
  number(ref.seq, 0, entry.points.length - 1, 'seq')
  return { entry, point: entry.points[ref.seq] }
}

function pointSignature(entry, index) {
  const point = entry.points[index]
  return [point.pick, point.measure].map(s => ({
    status: s.status,
    routine: s.site?.routine,
    call: s.site?.call,
    value: s.event?.value,
    aux: s.event?.aux
  }))
}

export function comparePoints(book, query) {
  shape(query, ['op', 'a', 'b'])
  const a = locatePoint(book, query.a)
  const b = locatePoint(book, query.b)
  ensure(a.entry.run.build === b.entry.run.build, 'CROSS_BUILD', '两次采集构建不一致')
  const sides = [a, b].map(({ entry, point }) => ({
    at: position(entry.scan, point.seq),
    input: entry.scan.samples[point.seq],
    previous: point.seq ? pointSignature(entry, point.seq - 1) : null,
    evidence: pointSignature(entry, point.seq),
    depth: point.depth,
    reason: point.reason
  }))
  const differences = []
  let incomplete = false
  for (const i of [0, 1]) {
    const left = sides[0].evidence[i]
    const right = sides[1].evidence[i]
    if (left.status !== 'seen' || right.status !== 'seen') {
      incomplete = true
      continue
    }
    if (left.call !== right.call) differences.push({ stage: i, field: 'call' })
    if (left.value !== right.value) differences.push({ stage: i, field: 'value' })
    if (left.aux !== right.aux) differences.push({ stage: i, field: 'aux' })
  }
  const comparable = sides.every(s => s.depth !== null)
  return {
    sides,
    differences,
    incomplete,
    sameDepth: comparable ? sides[0].depth === sides[1].depth : null,
    samePath: incomplete ? null : !differences.some(d => d.field === 'call')
  }
}
