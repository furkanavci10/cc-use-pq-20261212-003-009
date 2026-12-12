import { cellKey, neighbours, bounds } from './geometry.js'
import { ensure, stamp } from '../errors.js'

function band(cell, limit) {
  if (cell.state === 'opening') return 'void'
  if (cell.state !== 'agreed') return 'pending'
  if (cell.range[0] >= limit) return 'raised'
  if (cell.range[1] <= -limit) return 'hollow'
  if (cell.range[1] >= limit || cell.range[0] <= -limit) return 'border'
  return 'flat'
}

function zone(cells, kind, pitch, tags) {
  const footprint = cells.map(c => [c.x, c.y])
  const boundary = new Set()
  let faces = 0
  let peak = 0
  let minVolume = 0
  let maxVolume = 0
  const contributors = new Set()
  for (const { x, y, range, pair } of cells) {
    for (const [u, v] of neighbours(x, y)) {
      const key = cellKey(u, v)
      const adjacent = tags.get(key)
      if (adjacent === kind) continue
      faces++
      if (adjacent === 'pending' || adjacent === 'border') boundary.add(key)
    }
    for (const name of pair) contributors.add(name)
    const depths = range.map(Math.abs)
    peak = Math.max(peak, ...depths)
    minVolume += Math.min(...depths) * pitch ** 2
    maxVolume += Math.max(...depths) * pitch ** 2
  }
  return {
    id: stamp([kind, footprint]),
    kind,
    footprint,
    bounds: bounds(cells),
    area: cells.length * pitch ** 2,
    perimeter: faces * pitch,
    volume: [minVolume, maxVolume],
    peak,
    contributors: [...contributors].sort(),
    uncertainEdges: [...boundary].sort(),
    contained: boundary.size === 0
  }
}

function connected(seed, kind, tags, visited, grid) {
  const queue = [seed]
  visited.add(cellKey(seed.x, seed.y))
  for (let i = 0; i < queue.length; i++) {
    const cell = queue[i]
    for (const [x, y] of neighbours(cell.x, cell.y)) {
      const key = cellKey(x, y)
      if (visited.has(key) || tags.get(key) !== kind) continue
      visited.add(key)
      queue.push(grid.at(x, y))
    }
  }
  return queue.sort((a, b) => a.y - b.y || a.x - b.x)
}

export class Condition {
  #tags = new Map()
  #regions = []
  #counts = {}
  #border = []

  constructor(plan, grid) {
    const visited = new Set()
    for (const cell of grid.cells()) {
      const kind = band(cell, plan.limit)
      this.#tags.set(cellKey(cell.x, cell.y), kind)
      this.#counts[kind] = (this.#counts[kind] ?? 0) + 1
      if (kind === 'border') this.#border.push([cell.x, cell.y])
    }
    for (const cell of grid.cells()) {
      const key = cellKey(cell.x, cell.y)
      const kind = this.#tags.get(key)
      if (visited.has(key) || !['raised', 'hollow'].includes(kind)) continue
      const cells = connected(cell, kind, this.#tags, visited, grid)
      this.#regions.push(zone(cells, kind, plan.pitch, this.#tags))
    }
  }

  label(x, y) {
    return this.#tags.get(cellKey(x, y))
  }

  region(id) {
    const found = this.#regions.find(z => z.id === id)
    ensure(found, 'REGION', '此版没有指定区域', { id })
    return found
  }

  summary() {
    const pending = this.#counts.pending ?? 0
    const border = this.#border.length
    return {
      counts: this.#counts,
      border: this.#border,
      unresolved: pending + border,
      issuable: pending + border === 0,
      regions: this.#regions
    }
  }
}

export function compareRegions(first, second) {
  const byPoint = new Map()
  for (const region of first.regions) {
    for (const pt of region.footprint) byPoint.set(cellKey(...pt), region)
  }
  const related = []
  const oldHits = new Map()
  const newHits = new Map()
  for (const current of second.regions) {
    const counts = new Map()
    for (const pt of current.footprint) {
      const old = byPoint.get(cellKey(...pt))
      if (old?.kind !== current.kind) continue
      counts.set(old.id, 1 + (counts.get(old.id) ?? 0))
    }
    newHits.set(current.id, counts.size)
    for (const [id, cells] of counts) {
      related.push({ before: id, after: current.id, cells })
      oldHits.set(id, 1 + (oldHits.get(id) ?? 0))
    }
  }
  const retired = first.regions.filter(z => !oldHits.has(z.id)).map(z => z.id)
  const appeared = second.regions.filter(z => !newHits.get(z.id)).map(z => z.id)
  return {
    related,
    retired,
    appeared,
    split: [...oldHits].filter(([, n]) => n > 1).map(([id]) => id),
    joined: [...newHits].filter(([, n]) => n > 1).map(([id]) => id)
  }
}
