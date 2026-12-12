import { resolveSite } from './layout.js'
import { ensure, stamp } from '../errors.js'

const sites = new Map([
  [11, 'first_echo'], [12, 'back_echo'], [13, 'weak_echo'], [14, 'no_return'],
  [21, 'distance'], [22, 'overflow'], [23, 'obscured']
])

function predict(sample, previous, zero) {
  const [first, back, strength] = sample
  let raw = -1
  let method = 14
  let context = previous.raw
  if (strength && Math.max(first, back) >= 0) {
    if (strength === 1) {
      method = 13
      if (!previous.weak && previous.raw !== -1) {
        const candidates = [first, back].filter(v => v >= 0)
        const distance = v => Math.abs(v - previous.raw)
        candidates.sort((a, b) => distance(a) - distance(b))
        if (distance(candidates[0]) <= 5) raw = candidates[0]
      }
    } else if (first === -1) {
      method = 12
      raw = back
      context = -1
    } else {
      method = 11
      raw = first
      context = back
    }
  }
  const difference = zero - raw
  const clipped = Math.abs(difference) > 1000
  const kind = raw < 0 ? 23 : clipped ? 22 : 21
  const value = raw < 0 ? 0 : Math.max(-1000, Math.min(1000, difference))
  return {
    state: { raw, weak: strength === 1 },
    pick: { kind: method, value: raw, aux: context },
    measure: { kind, value, aux: raw }
  }
}

function checkEvent(event, expected, seq, layout, base) {
  if (!event) return { status: 'lost' }
  const site = resolveSite(layout, base, event.resume)
  const errors = []
  if (!site) errors.push('unmapped')
  else if (site.routine !== sites.get(expected.kind)) errors.push('branch')
  if (event.seq !== seq) errors.push('serial')
  if (event.kind !== expected.kind) errors.push('kind')
  if (event.value !== expected.value) errors.push('value')
  if (event.aux !== expected.aux) errors.push('context')
  return {
    status: errors.length ? 'conflict' : 'seen',
    errors,
    site,
    event
  }
}

function indexEvents(run, count) {
  const events = new Map()
  let last = -1
  for (const row of run.events) {
    ensure(Number.isSafeInteger(row.index) && row.index > last && row.index < count * 2,
      'EVENT_ORDER', '重复、越界或逆序的观察')
    ensure(typeof row.resume === 'string' && /^0x[0-9a-f]{1,16}$/.test(row.resume),
      'EVENT_PC', '观察地址非法')
    events.set(row.index, row)
    last = row.index
  }
  return events
}

export function attribute(scan, run, layout) {
  ensure(run.request === stamp(scan), 'SOURCE', '现场与扫带输入不一致')
  ensure(run.digest === layout.digest && run.build === layout.build,
    'BUILD', '现场构建与本机仪器不一致')
  ensure(typeof run.base === 'string' && /^0x[0-9a-f]{1,16}$/.test(run.base),
    'BASE', '装载基址非法')
  const events = indexEvents(run, scan.samples.length)
  const points = []
  let previous = { raw: -1, weak: false }
  let reliable = false
  for (const [seq, sample] of scan.samples.entries()) {
    const prediction = predict(sample, previous, scan.zero)
    const pick = checkEvent(events.get(2 * seq), prediction.pick, seq, layout, run.base)
    const measure = checkEvent(events.get(2 * seq + 1), prediction.measure, seq, layout, run.base)
    const weak = prediction.pick.kind === 13
    const states = [pick.status, measure.status]
    let reason = 'direct'
    if (states.includes('conflict')) reason = 'conflict'
    else if (states.includes('lost')) reason = 'gap'
    else if (weak && !reliable && prediction.state.raw >= 0) reason = 'unbacked'
    else if (measure.event.kind === 23) reason = 'blind'
    else if (measure.event.kind === 22) reason = 'clipped'
    else if (weak) reason = 'assisted'
    else if (pick.event.kind === 12) reason = 'secondary'
    const usable = ['direct', 'secondary', 'assisted'].includes(reason)
    points.push({
      seq, reason, usable, pick, measure,
      depth: usable ? measure.event.value : null,
      independent: usable && !weak
    })
    previous = prediction.state
    reliable = usable && !weak
  }
  return points
}

export function inventory(points) {
  const reasons = {}
  const calls = new Map()
  let usable = 0
  for (const point of points) {
    reasons[point.reason] = (reasons[point.reason] ?? 0) + 1
    if (point.usable) usable++
    for (const sample of [point.pick, point.measure]) {
      if (sample.status !== 'seen') continue
      const { call, routine } = sample.site
      if (!calls.has(call)) calls.set(call, { call, routine, hits: 0 })
      calls.get(call).hits++
    }
  }
  return {
    observed: points.length,
    usable,
    reasons,
    calls: [...calls.values()].sort((a, b) => a.call - b.call)
  }
}
