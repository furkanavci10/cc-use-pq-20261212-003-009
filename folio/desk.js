import { conflicts, fieldReport } from '../survey/disputes.js'
import { token, number, ensure, shape } from '../errors.js'
import { position, inside } from '../survey/geometry.js'
import { inventory } from '../instrument/attribution.js'
import { changedCells } from '../survey/mosaic.js'
import { compareRegions } from '../survey/condition.js'

function identity(entry) {
  return {
    name: entry.scan.name,
    meter: entry.scan.meter,
    since: entry.since,
    until: entry.until,
    replaces: entry.replaces,
    id: entry.run.id,
    pid: entry.run.pid,
    base: entry.run.base,
    build: entry.run.build
  }
}

function pointReport(entry, index) {
  number(index, 0, entry.points.length - 1, 'index')
  const location = position(entry.scan, index)
  const detail = entry.points[index]
  return {
    ...identity(entry),
    ...location,
    input: entry.scan.samples[index],
    zero: entry.scan.zero,
    ...detail
  }
}

function locate(book, id) {
  const entry = book.runs.get(id)
  ensure(entry, 'RUN', '当前档页尚无此记录')
  return entry
}

function lineSummary(entry) {
  const start = position(entry.scan, 0)
  const end = position(entry.scan, entry.points.length - 1)
  return {
    ...identity(entry), start, end,
    ...inventory(entry.points)
  }
}

function scanHistory(book, name) {
  token(name)
  const revisions = []
  for (const entry of book.runs.values()) {
    if (entry.scan.name === name) revisions.push(lineSummary(entry))
  }
  ensure(revisions.length, 'STRIP', '未找到扫带')
  return revisions
}

function showCell(book, x, y) {
  const cell = book.grid.at(x, y)
  const sources = cell.points.map(p => pointReport(locate(book, p.run), p.seq))
  return {
    x, y,
    state: cell.state,
    range: cell.range,
    pair: cell.pair,
    label: book.condition.label(x, y),
    sources
  }
}

function showRegion(book, id) {
  const region = book.condition.region(id)
  const runs = new Map()
  for (const [x, y] of region.footprint) {
    for (const point of book.grid.at(x, y).points) {
      if (!runs.has(point.run)) {
        const entry = locate(book, point.run)
        runs.set(point.run, {
          ...identity(entry),
          witnesses: [],
          supporting: [],
          rejected: []
        })
      }
      const item = runs.get(point.run)
      if (point.independent) item.witnesses.push(point.seq)
      else if (point.usable) item.supporting.push(point.seq)
      else item.rejected.push(point.seq)
    }
  }
  return { region, runs: [...runs.values()] }
}

export function overview(book) {
  return {
    wall: book.plan?.wall ?? null,
    revisions: book.runs.size,
    active: [...book.active.values()].map(lineSummary),
    coverage: book.plan ? book.grid.summary() : null,
    condition: book.plan ? book.condition.summary() : null,
    editions: [...book.editions.keys()]
  }
}

export function show(book, query) {
  switch (query.op) {
    case 'overview':
    case 'preview':
    case 'gaps':
    case 'log':
      shape(query, ['op'])
      if (query.op === 'log') return book.timeline
      if (query.op === 'gaps') return book.grid.gaps()
      if (query.op === 'preview') return book.preview()
      return overview(book)
    case 'conflicts':
      return conflicts(book, query)
    case 'meters':
      return fieldReport(book, query)
    case 'point':
      shape(query, ['op', 'run', 'seq'])
      return pointReport(locate(book, query.run), query.seq)
    case 'history':
      shape(query, ['op', 'name'])
      return scanHistory(book, query.name)
    case 'cell':
      shape(query, ['op', 'x', 'y'])
      return showCell(book, query.x, query.y)
    case 'region':
      shape(query, ['op', 'id'])
      return showRegion(book, query.id)
    case 'edition': {
      shape(query, ['op', 'edition'])
      const issued = book.editions.get(query.edition)
      ensure(issued, 'EDITION', '指定版本尚未签发')
      return issued
    }
    case 'section':
      return section(book, query)
    default:
      ensure(false, 'QUERY', '未知查询')
  }
}

function section(book, query) {
  shape(query, ['op', 'x', 'y', 'axis', 'length'])
  const { x, y, axis, length } = query
  ensure(['horizontal', 'vertical'].includes(axis), 'AXIS', '无效剖面轴')
  ensure(book.plan, 'NO_PLAN', '请先登记墙面')
  inside(book.plan, x, y)
  number(length, 1, 256, 'length')
  const profiles = []
  const holes = []
  let active = null
  let skipped = null
  for (let n = 0; n < length; n++) {
    const u = x + (axis === 'horizontal' ? n : 0)
    const v = y + (axis === 'vertical' ? n : 0)
    const cell = book.grid.at(u, v)
    if (cell.state !== 'agreed') {
      active = null
      if (skipped?.reason === cell.state) skipped.end = n
      else {
        skipped = { start: n, end: n, reason: cell.state }
        holes.push(skipped)
      }
      continue
    }
    skipped = null
    if (active === null) {
      active = { start: n, end: n, points: [], extremes: null }
      profiles.push(active)
    }
    active.end = n
    const [low, high] = cell.range
    const [min, max] = active.extremes ?? [low, high]
    active.extremes = [Math.min(min, low), Math.max(max, high)]
    active.points.push({
      x: u, y: v,
      distance: n * book.plan.pitch,
      range: cell.range,
      label: book.condition.label(u, v)
    })
  }
  return { profiles, holes }
}

export function difference(before, after) {
  ensure(before.plan && after.plan, 'NO_PLAN', '只能对照登记后的档页')
  const changes = changedCells(before.grid, after.grid)
  const states = {}
  const reclassified = []
  for (const cell of changes) {
    const transition = cell.old.state + '/' + cell.current.state
    states[transition] = (states[transition] ?? 0) + 1
    const from = before.condition.label(cell.x, cell.y)
    const to = after.condition.label(cell.x, cell.y)
    if (from !== to) reclassified.push({ x: cell.x, y: cell.y, from, to })
  }
  return {
    changes,
    states,
    reclassified,
    continuity: compareRegions(before.condition.summary(), after.condition.summary())
  }
}
