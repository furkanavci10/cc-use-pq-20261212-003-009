import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, readdirSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Instrument } from '../instrument/reader.js'
import { Facade } from '../facade.js'
import { stable, stamp } from '../errors.js'

const tool = new Instrument()
after(() => tool.close())
const plan = {
  op: 'plan', key: 'wall', base: 0,
  plan: { wall: 'gate', width: 3, height: 2, pitch: 20, limit: 10, tolerance: 2 }
}
const scan = {
  name: 's1', start: [0, 1], direction: 'east',
  meter: 'A', zero: 1300, samples: [[1310, -1, 2], [1309, -1, 1]]
}
const add = {
  op: 'amend', key: 'add', base: 1,
  changes: [{ name: scan.name, replaces: null, scan }]
}

function folder(t) {
  const path = mkdtempSync(join(tmpdir(), 'ledger-'))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  return path
}

function setup(t) {
  const path = folder(t)
  const desk = new Facade(path, tool)
  desk.handle(plan)
  return { path, desk }
}

test('reopening recovers original process evidence, including the unmodified load base', t => {
  const { path, desk } = setup(t)
  const receipt = desk.handle(add)
  const request = { op: 'point', run: receipt.changes[0].current, seq: 1 }
  const before = desk.handle(request)
  desk.close()
  writeFileSync(join(path, 'unfinished.tmp'), 'torn')
  const next = new Facade(path, tool)
  assert.deepEqual(next.handle(request), before)
  assert.deepEqual(next.handle(add), receipt)
  assert.equal(next.handle({ op: 'log' }).data.length, 2)
  assert.throws(() => next.handle({ ...add, changes: [] }), /其他内容/)
  assert.throws(() => next.query({ op: 'verify', head: 'missing' }), /交接回执/)
  assert.equal(next.query({ op: 'verify', head: receipt.head }).data.runs, 1)
})

test('two processes claiming one page return a single committed measurement', async t => {
  const { path, desk } = setup(t)
  function send(command) {
    return new Promise((resolve, reject) => {
      const proc = spawn(process.execPath, ['cli.js', 'book', path])
      let output = ''
      proc.stdout.on('data', bytes => { output += bytes })
      proc.on('error', reject)
      proc.on('close', code => resolve({ code, ...JSON.parse(output) }))
      proc.stdin.end(JSON.stringify(command) + '\n')
    })
  }
  const pair = await Promise.all([send(add), send({ ...add, key: 'other' })])
  assert.equal(pair.filter(item => item.code === 0).length, 1)
  const lost = pair.find(item => item.code === 1)
  assert(['STALE', 'RACE'].includes(lost.error.code))
  const win = pair.find(item => item.code === 0)
  assert.equal(desk.query({ op: 'overview' }).head, win.value.head)
  assert.equal(desk.query({ op: 'verify' }).data.runs, 1)
  assert.equal(readdirSync(path).length, 2)
})

test('bad changes are rejected as a group', t => {
  const { desk } = setup(t)
  const original = add.changes[0]
  const broken = { ...original, name: 's2', scan: { ...scan, name: 's2', start: [2, 0] } }
  assert.throws(() => desk.submit({ ...add, changes: [original, broken] }), /范围/)
  assert.throws(() => desk.submit({ ...add, changes: [original, original] }), /反复/)
  assert.equal(desk.query({ op: 'overview' }).data.revisions, 0)
  const first = desk.handle(add)
  const replace = { ...add, key: 'again', base: 2 }
  assert.throws(() => desk.handle(replace), /被替换/)
  assert.throws(() => desk.handle({
    ...replace, changes: [{ ...original, replaces: 'unknown' }]
  }), /已变化/)
  assert.equal(desk.query({ op: 'log' }).head, first.head)
})

test('wall and sample boundaries are validated before acquisition', t => {
  const path = folder(t)
  const desk = new Facade(path, tool)
  const box = { x: 0, y: 0, w: 1, h: 1 }
  for (const openings of [[box, box], [{ ...box, w: 3, h: 2 }], [{ ...box, x: -1 }]]) {
    assert.throws(() => desk.handle({ ...plan, plan: { ...plan.plan, openings } }))
  }
  assert.equal(desk.query({ op: 'overview' }).at, 0)
  desk.handle(plan)
  const faults = [
    { samples: [[1, 2]] }, { samples: [[2, -2, 0]] }, { samples: [[3, 3, 4]] },
    { samples: [] }, { drop: [0, 0] }, { drop: [4] }, { zero: 0 },
    { direction: 'west' }, { direction: 'other' }, { meter: '../../bad' }
  ]
  for (const fault of faults) {
    const action = { ...add.changes[0], scan: { ...scan, ...fault } }
    assert.throws(() => desk.handle({ ...add, changes: [action] }))
  }
  assert.equal(desk.handle(add).at, 2)
})

test('valid JSON with a damaged reading is not a valid archive', t => {
  const { path, desk } = setup(t)
  desk.submit(add)
  const leaf = join(path, '0000000002.leaf')
  const page = JSON.parse(readFileSync(leaf, 'utf8'))
  page.body.evidence[0].events[0].value++
  writeFileSync(leaf, stable(page) + '\n')
  assert.throws(() => desk.query({ op: 'overview' }), /摘要/)
  page.hash = stamp(page.body)
  writeFileSync(leaf, stable(page) + '\n')
  assert.throws(() => desk.query({ op: 'verify' }), /历史裁决/)
})

test('previously recorded head detects loss of a complete tail', t => {
  const { desk, path } = setup(t)
  const receipt = desk.submit(add)
  unlinkSync(join(path, '0000000002.leaf'))
  assert.throws(() => desk.query({ op: 'verify', head: receipt.head }), /交接/)
  assert.equal(desk.query({ op: 'verify' }).data.pinned, false)
})

test('an interior gap prevents append and historical reads', t => {
  const { desk, path } = setup(t)
  desk.submit(add)
  unlinkSync(join(path, '0000000001.leaf'))
  assert.throws(() => desk.query({ op: 'overview', at: 1 }), /缺失/)
  assert.throws(() => desk.submit(add), /缺失/)
})

test('streaming CLI retains successes around bad commands and indicates failure', t => {
  const path = folder(t)
  const input = [
    JSON.stringify(plan), '{invalid', JSON.stringify(add),
    JSON.stringify({ op: 'overview' }), JSON.stringify({ op: 'unknown' })
  ].join('\n')
  const result = spawnSync(process.execPath, ['cli.js', 'book', path], { input, encoding: 'utf8' })
  assert.equal(result.status, 1)
  const rows = result.stdout.trim().split('\n').map(value => JSON.parse(value))
  assert.equal(rows.length, 5)
  assert.equal(rows[1].error.code, 'JSON')
  assert.equal(rows[2].value.at, 2)
  assert.equal(rows[3].value.data.revisions, 1)
  assert.equal(rows[4].error.code, 'QUERY')
})
