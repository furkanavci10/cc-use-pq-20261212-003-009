import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Facade } from './facade.js'
import { ensure } from './errors.js'

function strip(name, direction, start, depths, drop = []) {
  return {
    name, direction, start, meter: direction === 'east' ? 'mast' : 'tripod',
    zero: 1500,
    samples: depths.map(d => [1500 - d, -1, 2]),
    drop
  }
}

export function tour() {
  const folder = mkdtempSync(join(tmpdir(), 'lane-'))
  let desk
  try {
    desk = new Facade(folder)
    const plan = {
      wall: 'alley', width: 3, height: 2, pitch: 50, limit: 10, tolerance: 2,
      openings: [{ x: 2, y: 1, w: 1, h: 1 }]
    }
    desk.submit({ op: 'plan', key: 'wall', base: 0, plan })
    const scans = [
      strip('upper', 'east', [0, 0], [12, 14, 0]),
      strip('lower', 'east', [0, 1], [13, -12, 3]),
      strip('left', 'north', [0, 1], [12, 13]),
      strip('middle', 'north', [1, 1], [-11, 14], [3]),
      strip('right', 'north', [2, 1], [0, 1])
    ]
    const changes = scans.map(scan => ({ name: scan.name, scan, replaces: null }))
    const start = desk.submit({ op: 'amend', base: 1, key: 'field', changes })
    const before = desk.query({ op: 'gaps' }).data
    const missing = desk.query({ op: 'cell', x: 1, y: 0 }).data
    const original = start.changes[3].current
    const scan = strip('middle', 'north', [1, 1], [-11, 14])
    const fixed = desk.submit({
      op: 'amend', base: 2, key: 'repeat',
      changes: [{ name: scan.name, scan, replaces: original }]
    })
    const comparison = desk.query({ op: 'diff', from: 2 }).data
    const preview = desk.query({ op: 'preview' }).data
    const issue = desk.submit({
      op: 'issue', key: 'publish', edition: 'spring', base: 3, review: preview.review
    })
    desk.close()
    desk = new Facade(folder)
    const audit = desk.query({ op: 'verify', head: issue.head })
    const final = desk.query({ op: 'edition', edition: 'spring' }).data
    const raised = final.document.condition.regions.find(zone => zone.kind === 'raised')
    ensure(start.coverage.remaining === 1 && fixed.coverage.remaining === 0 &&
      raised.area === 7500 && audit.data.runs === 6,
    'TOUR', '复核结果不一致')
    return { before, missing, comparison, final, audit }
  } finally {
    desk?.close()
    rmSync(folder, { recursive: true, force: true })
  }
}
