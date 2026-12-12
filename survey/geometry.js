import { shape, number, token, ensure } from '../errors.js'

const vectors = new Map([
  ['east', [1, 0]], ['west', [-1, 0]],
  ['south', [0, 1]], ['north', [0, -1]]
])

export function cellKey(x, y) {
  return x + ',' + y
}

export function position(scan, seq) {
  const [dx, dy] = vectors.get(scan.direction)
  return {
    x: scan.start[0] + dx * seq,
    y: scan.start[1] + dy * seq,
    axis: dx === 0 ? 'vertical' : 'horizontal'
  }
}

export function inside(plan, x, y) {
  number(x, 0, plan.width - 1, 'x')
  number(y, 0, plan.height - 1, 'y')
}

export function validatePlan(plan) {
  shape(plan, ['wall', 'width', 'height', 'pitch', 'limit', 'tolerance'], ['openings'])
  token(plan.wall)
  number(plan.width, 1, 256, 'width')
  number(plan.height, 1, 256, 'height')
  number(plan.pitch, 1, 1000, 'pitch')
  number(plan.limit, 1, 1000, 'limit')
  number(plan.tolerance, 0, 100, 'tolerance')
  const seen = new Set()
  ensure(plan.openings === undefined || Array.isArray(plan.openings), 'OPENINGS', '洞口格式错误')
  for (const box of plan.openings ?? []) {
    shape(box, ['x', 'y', 'w', 'h'])
    inside(plan, box.x, box.y)
    number(box.w, 1, plan.width - box.x, 'w')
    number(box.h, 1, plan.height - box.y, 'h')
    for (let x = box.x; x < box.x + box.w; x++) {
      for (let y = box.y; y < box.y + box.h; y++) {
        const key = cellKey(x, y)
        ensure(!seen.has(key), 'OVERLAP', '洞口重复', { key })
        seen.add(key)
      }
    }
  }
  ensure(seen.size < plan.width * plan.height, 'EMPTY', '没有可测墙体')
  return seen
}

export function validateScan(scan, plan) {
  shape(scan, ['name', 'meter', 'direction', 'start', 'zero', 'samples'], ['drop'])
  token(scan.name)
  token(scan.meter)
  ensure(vectors.has(scan.direction), 'DIRECTION', '未知方向')
  ensure(Array.isArray(scan.start) && scan.start.length === 2, 'START', '需要起点坐标')
  inside(plan, ...scan.start)
  number(scan.zero, 1, 65000, 'zero')
  ensure(Array.isArray(scan.samples) && scan.samples.length > 0 && scan.samples.length <= 256,
    'SAMPLES', '扫带长度不合法')
  const end = position(scan, scan.samples.length - 1)
  inside(plan, end.x, end.y)
  for (const triple of scan.samples) {
    ensure(Array.isArray(triple) && triple.length === 3, 'ECHO', '每点需要双回波和质量')
    number(triple[0], -1, 65535, 'first')
    number(triple[1], -1, 65535, 'back')
    number(triple[2], 0, 2, 'strength')
  }
  if (scan.drop !== undefined) {
    ensure(Array.isArray(scan.drop), 'DROP', '缺帧列表不合法')
    const unique = new Set(scan.drop)
    ensure(unique.size === scan.drop.length, 'DUP_DROP', '缺帧位置重复')
    for (const n of unique) number(n, 0, scan.samples.length * 2 - 1, 'drop')
  }
}

export function* coordinates(plan) {
  for (let y = 0; y < plan.height; y++) {
    for (let x = 0; x < plan.width; x++) yield [x, y]
  }
}

export function neighbours(x, y) {
  return [[x - 1, y], [x, y - 1], [x + 1, y], [x, y + 1]]
}

export function bounds(cells) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const { x, y } of cells) {
    minX = Math.min(minX, x)
    maxX = Math.max(maxX, x)
    minY = Math.min(minY, y)
    maxY = Math.max(maxY, y)
  }
  return { minX, minY, maxX, maxY }
}
