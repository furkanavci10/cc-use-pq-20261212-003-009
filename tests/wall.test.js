import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Facade } from '../facade.js'
import { Instrument } from '../instrument/reader.js'
import { tour } from '../demo.js'

const instrument = new Instrument()
after(() => instrument.close())

function create(t, custom = {}) {
  const path = mkdtempSync(join(tmpdir(), 'plaster-'))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  const survey = new Facade(path, instrument)
  const plan = {
    wall: 'alley', width: 3, height: 2, limit: 10,
    tolerance: 2, pitch: 20, ...custom
  }
  survey.submit({ op: 'plan', base: 0, key: 'survey', plan })
  return survey
}

function strip(name, meter, direction, start, values, drop = []) {
  const samples = values.map(value => Array.isArray(value) ? value : [1500 - value, -1, 2])
  return { name, direction, meter, start, samples, drop, zero: 1500 }
}

function grid(depths) {
  const rows = depths.map((values, y) => strip('r' + y, 'h', 'east', [0, y], values))
  const columns = depths[0].map((_, x) =>
    strip('c' + x, 'v', 'south', [x, 0], depths.map(row => row[x])))
  return [...rows, ...columns]
}

function amend(s, scans, base = 1, key = 'field') {
  return s.submit({
    op: 'amend', key, base,
    changes: scans.map(scan => ({ name: scan.name, replaces: null, scan }))
  })
}

function get(s, op, params = {}) {
  return s.query({ op, ...params }).data
}

test('a lost crossing cannot be issued; a new observation closes only its actual gap', t => {
  const s = create(t)
  const scans = grid([[14, 14, 0], [0, 12, -15]])
  scans[3].drop = [1]
  const field = amend(s, scans)
  assert.equal(field.coverage.proven, 5)
  const old = get(s, 'preview')
  const before = get(s, 'gaps')
  assert.equal(old.condition.issuable, false)
  assert.deepEqual(before, [{ y: 0, start: 1, end: 1, cause: 'single', hint: 'vertical' }])
  assert.equal(old.condition.regions.find(r => r.kind === 'raised').contained, false)
  const issue = { op: 'issue', key: 'sign', base: 2, edition: 'first', review: old.review }
  assert.throws(() => s.submit(issue), /争议/)
  const replaces = field.changes[3].current
  const scan = { ...scans[3], drop: [] }
  const fixed = s.submit({
    op: 'amend', base: 2, key: 'repair', changes: [{ name: scan.name, replaces, scan }]
  })
  assert.equal(fixed.coverage.remaining, 0)
  const fresh = get(s, 'preview')
  assert.notEqual(fresh.review, old.review)
  assert.throws(() => s.submit({ ...issue, base: 3 }), /重新复核/)
  const signed = s.submit({ ...issue, base: 3, review: fresh.review })
  assert.equal(signed.at, 4)
  const diff = get(s, 'diff', { from: 2 })
  assert.equal(diff.continuity.joined.length, 1)
  assert.equal(diff.reclassified.length, 1)
  assert.deepEqual(diff.reclassified[0], { x: 1, y: 0, from: 'pending', to: 'raised' })
  assert.equal(get(s, 'history', { name: 'c1' })[0].until, 3)
  assert.deepEqual(get(s, 'edition', { edition: 'first' }).document, fresh)
  assert.deepEqual(get(s, 'preview', { at: 2 }), old)
})

test('wall voids split profiles and do not join diagonal or opposite signs', t => {
  const s = create(t, { openings: [{ x: 1, y: 0, w: 1, h: 1 }] })
  const field = amend(s, grid([[10, 10, 10], [-10, 10, -10]]))
  assert.equal(field.coverage.surface, 2000)
  assert.equal(field.coverage.wall, 5)
  const preview = get(s, 'preview')
  assert.equal(preview.condition.regions.length, 5)
  assert.equal(preview.condition.counts.void, 1)
  assert.equal(preview.condition.counts.raised, 3)
  for (const region of preview.condition.regions) {
    assert.equal(region.area, 400)
    assert.equal(region.perimeter, 80)
    assert.deepEqual(region.volume, [4000, 4000])
    assert.equal(region.contained, true)
  }
  const section = get(s, 'section', { x: 0, y: 0, axis: 'horizontal', length: 3 })
  assert.equal(section.profiles.length, 2)
  assert.deepEqual(section.holes, [{ start: 1, end: 1, reason: 'opening' }])
  assert.equal(section.profiles[1].points[0].distance, 40)
  const report = get(s, 'meters', { meter: 'h' })[0]
  assert.equal(report.roles.outside, 1)
  assert.equal(report.roles.witness, 5)
  assert.equal(report.observations, 6)
})

test('independence requires a distinct instrument on the other axis', t => {
  const s = create(t, { height: 1 })
  const scans = [
    strip('r', 'A', 'west', [2, 0], [0, 1, 3]),
    strip('rr', 'B', 'east', [0, 0], [3]),
    strip('cc', 'A', 'south', [1, 0], [1])
  ]
  amend(s, scans)
  assert.equal(get(s, 'cell', { x: 0, y: 0 }).state, 'single')
  assert.equal(get(s, 'cell', { x: 1, y: 0 }).state, 'single')
  const gaps = get(s, 'gaps')
  assert.deepEqual(gaps.map(g => g.hint), ['vertical', 'different-meter', 'vertical'])
  const source = get(s, 'cell', { x: 0, y: 0 }).sources[0]
  assert.equal(source.seq, 2)
  assert.equal(source.depth, 3)
  amend(s, [strip('v', 'B', 'north', [1, 0], [1])], 2, 'extra')
  assert.equal(get(s, 'cell', { x: 1, y: 0 }).state, 'agreed')
})

test('weak points can contradict a pair but cannot form it', t => {
  const s = create(t, { height: 1 })
  const weak = strip('aux', 'extra', 'east', [0, 0], [13, [1487, -1, 1]])
  const rows = grid([[13, 5, 1]])
  amend(s, [...rows, weak])
  const cell = get(s, 'cell', { x: 1, y: 0 })
  assert.equal(cell.state, 'disputed')
  assert.deepEqual(cell.range, [5, 13])
  assert.equal(cell.sources.at(-1).reason, 'assisted')
  const dispute = get(s, 'conflicts', { meter: 'extra' })
  assert.equal(dispute.affected.length, 1)
  assert.equal(dispute.affected[0].over, 6)
  assert.equal(dispute.affected[0].maximum.name, 'aux')
  assert.equal(dispute.affected[0].involved.length, 3)
  assert.equal(get(s, 'conflicts', { meter: 'absent' }).affected.length, 0)
})

test('an interval touching the limit from below remains unresolved', t => {
  const s = create(t, { height: 1 })
  const scans = grid([[9, -9, 10]])
  scans[1].samples[0][0] = 1490
  scans[2].samples[0][0] = 1510
  scans[3].samples[0][0] = 1488
  amend(s, scans)
  const preview = get(s, 'preview')
  assert.equal(preview.coverage.remaining, 0)
  assert.deepEqual(preview.condition.border, [[0, 0], [1, 0]])
  assert.equal(preview.condition.issuable, false)
  const region = preview.condition.regions[0]
  assert.deepEqual(region.volume, [4000, 4800])
  assert.equal(region.peak, 12)
  assert.deepEqual(region.uncertainEdges, ['1,0'])
  const view = get(s, 'region', { id: region.id })
  assert.equal(view.runs.length, 2)
  assert.deepEqual(view.runs[0].witnesses, [2])
})

test('lookup distinguishes the same measured value from equal execution paths', t => {
  const s = create(t, { height: 1 })
  const first = strip('front', 'A', 'east', [0, 0], [10, 10, 10])
  const back = strip('back', 'B', 'west', [2, 0],
    [[-1, 1490, 2], [-1, 1490, 2], [-1, 1490, 2]], [2])
  const receipt = amend(s, [first, back])
  const a = { run: receipt.changes[0].current, seq: 0 }
  const b = { run: receipt.changes[1].current, seq: 2 }
  const report = get(s, 'contrast', { a, b })
  assert.equal(report.sameDepth, true)
  assert.equal(report.samePath, false)
  const missing = get(s, 'contrast', { a, b: { ...b, seq: 1 } })
  assert.equal(missing.sameDepth, null)
  assert.equal(missing.incomplete, true)
  const call = get(s, 'point', b).pick.site.call
  const paths = get(s, 'byCall', { call })
  assert.equal(paths.hits.length, 2)
  assert.equal(paths.misses, 3)
  assert.equal(paths.uncertain.length, 1)
  assert.equal(paths.uncertain[0].x, 1)
  assert.throws(() => get(s, 'byCall', { call: call + 1 }), /偏移/)
  const stats = get(s, 'meters', { meter: 'B' })[0]
  assert.equal(stats.missing, 1)
  assert.equal(stats.paths.find(p => p.call === call).distinctCells, 2)
})

test('retiring a strip can split one connected observation into two', t => {
  const s = create(t, { height: 1 })
  const page = amend(s, grid([[10, 10, 10]]))
  const initial = get(s, 'preview')
  const zone = initial.condition.regions[0]
  assert.equal(zone.perimeter, 160)
  assert.equal(zone.area, 1200)
  const receipt = s.submit({ op: 'issue', edition: 'original', base: 2, key: 'i', review: initial.review })
  const mid = page.changes[2].current
  const call = get(s, 'point', { run: mid, seq: 0 }).pick.site.call
  const action = { name: 'c1', replaces: mid, scan: null }
  s.submit({ op: 'amend', key: 'remove', base: 3, changes: [action] })
  const diff = get(s, 'diff', { from: 3 })
  assert.deepEqual(diff.continuity.split, [zone.id])
  assert.equal(diff.changes[0].removed[0].name, 'c1')
  assert.equal(get(s, 'byCall', { call, past: true }).hits.length, 6)
  assert.equal(get(s, 'byCall', { call }).hits.length, 5)
  assert.equal(get(s, 'overview').condition.issuable, false)
  assert.equal(get(s, 'edition', { edition: 'original' }).document.review, receipt.review)
  assert.equal(get(s, 'verify', { at: 3, head: receipt.head }).pinned, true)
})

test('tour measures the expected physical footprint after restart', () => {
  const result = tour()
  assert.equal(result.missing.state, 'single')
  assert.equal(result.audit.data.pinned, true)
  assert.equal(result.audit.data.pages, 4)
  assert.equal(result.final.document.condition.regions.length, 2)
  assert.equal(result.final.document.condition.regions[0].area, 7500)
})
