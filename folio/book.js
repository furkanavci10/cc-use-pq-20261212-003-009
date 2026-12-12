import { validatePlan, validateScan } from '../survey/geometry.js'
import { Mosaic } from '../survey/mosaic.js'
import { Condition } from '../survey/condition.js'
import { inventory, attribute } from '../instrument/attribution.js'
import { ensure, shape, stamp, token, number, SurveyError } from '../errors.js'

function revision(action, active) {
  const name = action.name
  const existing = active.get(name)
  ensure(existing, 'NO_STRIP', '没有生效中的同名扫带', { name })
  ensure(existing.run.id === action.replaces, 'STALE_STRIP', '原始扫带已变化', { name })
  return existing
}

function validateChanges(cmd, plan, active) {
  shape(cmd, ['op', 'key', 'base', 'changes'])
  ensure(Array.isArray(cmd.changes) && cmd.changes.length &&
    cmd.changes.length <= 32, 'BATCH', '每次提交一至三十二条变更')
  const names = new Set()
  for (const action of cmd.changes) {
    shape(action, ['name', 'replaces', 'scan'])
    const name = token(action.name)
    ensure(!names.has(name), 'DUP_NAME', '同一批次不能反复改动同一带')
    names.add(name)
    if (action.replaces === null) {
      ensure(!active.has(name), 'OCCUPIED', '需要指定被替换的运行记录')
      ensure(action.scan !== null, 'NO_SCAN', '新增扫带缺少输入')
    } else {
      revision(action, active)
    }
    if (action.scan === null) continue
    validateScan(action.scan, plan)
    ensure(action.scan.name === name, 'STRIP_NAME', '输入编号与扫带名不符')
  }
}

export class Book {
  plan = null
  openings = null
  active = new Map()
  runs = new Map()
  editions = new Map()
  timeline = []
  #instrument
  #grid
  #condition

  constructor(instrument, pages) {
    this.#instrument = instrument
    for (const page of pages) {
      const { command, evidence, result, index } = page.body
      const restored = this.apply(command, evidence)
      ensure(stamp(restored.result) === stamp(result), 'REPLAY', '历史裁决无法复核', { index })
    }
  }

  get grid() {
    ensure(this.plan, 'NO_PLAN', '请先登记墙面')
    this.#grid ??= new Mosaic(this.plan, this.openings, this.active.values())
    return this.#grid
  }

  get condition() {
    this.#condition ??= new Condition(this.plan, this.grid)
    return this.#condition
  }

  #create(cmd) {
    shape(cmd, ['op', 'key', 'base', 'plan'])
    ensure(this.plan === null, 'PLAN_EXISTS', '墙面已登记')
    this.openings = validatePlan(cmd.plan)
    this.plan = cmd.plan
    return { wall: this.plan.wall, excluded: this.openings.size }
  }

  #amend(cmd, supplied, index) {
    ensure(this.plan, 'NO_PLAN', '请先登记墙面')
    validateChanges(cmd, this.plan, this.active)
    const count = cmd.changes.filter(action => action.scan !== null).length
    if (supplied !== undefined) {
      ensure(Array.isArray(supplied) && supplied.length === count,
        'RUN_COUNT', '扫带和运行记录数量不一致')
    }
    const evidence = []
    const changes = []
    const layout = this.#instrument.layout
    for (const action of cmd.changes) {
      const { scan, name, replaces } = action
      if (replaces !== null) {
        this.active.get(name).until = index
        this.active.delete(name)
      }
      if (!scan) {
        changes.push({ name, replaces, current: null })
        continue
      }
      const run = supplied === undefined
        ? this.#instrument.capture(scan)
        : supplied[evidence.length]
      ensure(typeof run?.id === 'string' && !this.runs.has(run.id),
        'RUN_ID', '重复或无效的运行身份')
      const points = attribute(scan, run, layout)
      const entry = { scan, run, points, since: index, until: null, replaces }
      this.active.set(name, entry)
      this.runs.set(run.id, entry)
      evidence.push(run)
      changes.push({ name, replaces, current: run.id, ...inventory(points) })
    }
    this.#grid = null
    this.#condition = null
    return { evidence, result: { changes, coverage: this.grid.summary() } }
  }

  #issue(cmd, index) {
    shape(cmd, ['op', 'key', 'base', 'edition', 'review'])
    token(cmd.edition)
    ensure(!this.editions.has(cmd.edition), 'EDITION', '版号已占用')
    const document = this.preview()
    ensure(cmd.review === document.review, 'STALE_REVIEW', '请按当前材料重新复核')
    ensure(document.condition.issuable, 'UNRESOLVED', '仍有争议或覆盖空缺', {
      count: document.condition.unresolved
    })
    this.editions.set(cmd.edition, { index, document })
    return { edition: cmd.edition, index, review: document.review }
  }

  preview() {
    const body = {
      plan: this.plan,
      coverage: this.grid.summary(),
      condition: this.condition.summary(),
      sources: [...this.active.values()].map(({ scan, run }) => ({
        name: scan.name, meter: scan.meter, run: run.id,
        build: run.build, observation: stamp(run)
      }))
    }
    return { ...body, review: stamp(body) }
  }

  apply(cmd, supplied) {
    shape(cmd, ['op', 'key', 'base'], ['changes', 'plan', 'edition', 'review'])
    token(cmd.key)
    const index = this.timeline.length + 1
    number(cmd.base, 0, Number.MAX_SAFE_INTEGER, 'base')
    ensure(cmd.base === index - 1, 'STALE', '册页位置已变化', { expected: index - 1 })
    let outcome
    if (cmd.op === 'plan') {
      outcome = { evidence: [], result: this.#create(cmd) }
    } else if (cmd.op === 'amend') {
      outcome = this.#amend(cmd, supplied, index)
    } else if (cmd.op === 'issue') {
      outcome = { evidence: [], result: this.#issue(cmd, index) }
    } else {
      throw new SurveyError('OP', '未知档案操作')
    }
    if (cmd.op !== 'amend' && supplied !== undefined) {
      ensure(Array.isArray(supplied) && !supplied.length, 'EXTRA', '非测量档页含多余现场')
    }
    this.timeline.push({ index, key: cmd.key, op: cmd.op, result: outcome.result })
    return outcome
  }
}
