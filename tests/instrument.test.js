import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { Instrument, parseTranscript, inputFor } from '../instrument/reader.js'
import { readImage, resolveSite } from '../instrument/layout.js'
import { attribute, inventory } from '../instrument/attribution.js'

const tool = new Instrument()
after(() => tool.close())
const layout = tool.layout
const line = {
  name: 'sill', meter: 'A', direction: 'east', start: [0, 0],
  zero: 1500,
  samples: [
    [1480, 1440, 2], [1450, 1482, 1], [1483, -1, 1],
    [-1, 1490, 2], [-1, -1, 0], [300, -1, 2], [2600, -1, 2]
  ]
}

test('PIE load addresses resolve to real return edges and the expected symbols', () => {
  const bytes = readFileSync(tool.executable)
  assert.equal(bytes.readUInt16LE(16), 3)
  assert.equal(layout.build.length, 40)
  assert.equal(layout.digest.length, 64)
  assert.equal(layout.edges.length, 7)
  const recorder = layout.functions.find(s => s.name === 'record')
  for (const site of layout.edges) {
    assert.equal(site.target, recorder.start)
    assert.equal(bytes[site.file], 232)
    assert.equal(site.resume + bytes.readInt32LE(site.file + 1), recorder.start)
    const symbol = layout.functions.find(s => s.name === site.routine)
    assert(symbol.start <= site.call)
    assert(site.resume <= symbol.end)
  }
  const run = tool.capture(line)
  for (const event of run.events) {
    const site = resolveSite(layout, run.base, event.resume)
    assert.equal(site.resume - site.call, 5)
    assert.equal(resolveSite(layout, run.base, BigInt(event.resume) + 1n), null)
  }
  assert.equal(resolveSite(layout, run.base, 1n), null)
})

test('the same compiled image has reproducible identity across builds', () => {
  const second = new Instrument()
  try {
    assert.deepEqual(second.layout, layout)
    const first = tool.capture(line)
    const another = second.capture(line)
    assert.notEqual(first.id, another.id)
    assert.deepEqual(inventory(attribute(line, first, layout)),
      inventory(attribute(line, another, second.layout)))
  } finally {
    second.close()
  }
})

test('reference, weak echo, secondary and both clipping directions', () => {
  const run = tool.capture(line)
  const points = attribute(line, run, layout)
  assert.deepEqual(points.map(p => p.depth), [20, 18, null, 10, null, null, null])
  assert.deepEqual(points.map(p => p.reason), [
    'direct', 'assisted', 'blind', 'secondary', 'blind', 'clipped', 'clipped'
  ])
  assert.equal(points[1].pick.event.aux, 1480)
  assert.equal(points[1].independent, false)
  assert.equal(points[2].pick.site.routine, 'weak_echo')
  assert.equal(points[3].independent, true)
  assert.equal(points[5].measure.event.value, 1000)
  assert.equal(points[6].measure.event.value, -1000)
  assert.equal(inventory(points).usable, 3)
  assert.equal(inventory(points).calls.length, 7)
})

test('same weak input has different effects after different predecessors', () => {
  const collect = (prior, sample) => {
    const scan = { ...line, samples: [prior, sample] }
    return attribute(scan, tool.capture(scan), layout)[1]
  }
  const probe = [1498, 1502, 1]
  const near = collect([1500, -1, 2], probe)
  const far = collect([1490, -1, 2], probe)
  assert.equal(near.depth, 2)
  assert.equal(far.depth, null)
  assert.equal(near.pick.site.call, far.pick.site.call)
  assert.notEqual(near.measure.site.call, far.measure.site.call)
  assert.equal(collect([1507, -1, 2], probe).depth, -2)
  assert.equal(collect([1508, -1, 2], probe).reason, 'blind')
})

test('loss does not fabricate a witness for a dependent weak return', () => {
  const scan = { ...line, drop: [1, 6] }
  const run = tool.capture(scan)
  assert.equal(run.events.length, 12)
  const points = attribute(scan, run, layout)
  assert.equal(points[0].measure.status, 'lost')
  assert.equal(points[1].reason, 'unbacked')
  assert.equal(points[1].depth, null)
  assert.equal(points[3].reason, 'gap')
  assert.equal(points[3].measure.status, 'seen')
  assert.equal(inventory(points).usable, 0)
})

test('an authentic address from another branch is insufficient', () => {
  const run = tool.capture(line)
  run.events[0].resume = run.events[6].resume
  const wrong = attribute(line, run, layout)[0]
  assert.equal(wrong.reason, 'conflict')
  assert.deepEqual(wrong.pick.errors, ['branch'])
  run.events[0].resume = '0x11'
  run.events[0].aux++
  run.events[0].value++
  const changed = attribute(line, run, layout)[0]
  assert.deepEqual(changed.pick.errors, ['unmapped', 'value', 'context'])
  assert.equal(changed.usable, false)
})

test('run identity and order are independently checked', () => {
  const run = tool.capture(line)
  assert.throws(() => attribute({ ...line, meter: 'B' }, run, layout), /输入/)
  assert.throws(() => attribute(line, { ...run, digest: '00' }, layout), /构建/)
  assert.throws(() => attribute(line, { ...run, base: '0' }, layout), /基址/)
  const duplicate = { ...run, events: [run.events[0], ...run.events] }
  assert.throws(() => attribute(line, duplicate, layout), /重复/)
  run.events.reverse()
  assert.throws(() => attribute(line, run, layout), /逆序/)
})

test('truncation, wrong architecture and missing ELF sections fail closed', () => {
  const bytes = readFileSync(tool.executable)
  for (const length of [0, 31, 63, 100, bytes.length - 1]) {
    assert.throws(() => readImage(bytes.subarray(0, length)))
  }
  const altered = Buffer.from(bytes)
  altered[4] = 1
  assert.throws(() => readImage(altered), /ELF64/)
  altered.set(bytes)
  altered[18] = 0
  assert.throws(() => readImage(altered), /x86/)
  altered.set(bytes)
  altered.writeUInt16LE(0, 60)
  assert.throws(() => readImage(altered), /段表/)
  altered.set(bytes)
  altered.writeBigUInt64LE(2n ** 63n, 40)
  assert.throws(() => readImage(altered), /越界/)
})

test('short or damaged transport is never treated as a clean end', () => {
  const result = spawnSync(tool.executable, [], { input: inputFor(line), encoding: 'utf8' })
  assert.equal(result.status, 0)
  const wire = result.stdout
  assert.equal(parseTranscript(wire, 7).events.length, 14)
  assert.throws(() => parseTranscript(wire, 8), /响应头/)
  assert.throws(() => parseTranscript(wire.replace('END 7', ''), 7), /完整/)
  assert.throws(() => parseTranscript(wire.replace('LIME1', 'LIME2'), 7), /响应头/)
  assert.throws(() => parseTranscript(wire.replace(' 11 ', ' abc '), 7), /数字/)
  const short = spawnSync(tool.executable, [], { input: '1500 2\n1400 -1 2\n' })
  assert.equal(short.status, 3)
})

test('all quality and sentinel combinations agree with the independent observer', () => {
  const samples = []
  for (const a of [-1, 0, 500, 1499, 1501, 2500, 65535]) {
    for (const b of [-1, 0, 1500, 2500, 65535]) {
      for (const strength of [0, 1, 2]) samples.push([a, b, strength])
    }
  }
  const scan = { ...line, samples }
  const points = attribute(scan, tool.capture(scan), layout)
  for (const point of points) {
    assert.equal(point.pick.status, 'seen')
    assert.equal(point.measure.status, 'seen')
    if (point.usable) assert(Math.abs(point.depth) <= 1000)
  }
  assert(points.some(p => p.depth === 1000))
  assert(points.some(p => p.depth === -1000))
})
