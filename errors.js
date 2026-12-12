import { createHash } from 'node:crypto'

export class SurveyError extends Error {
  constructor(code, message, detail = {}) {
    super(message)
    this.code = code
    this.detail = detail
  }
}

export function ensure(predicate, code, message, detail) {
  if (!predicate) throw new SurveyError(code, message, detail)
}

export function shape(item, keys, optional = []) {
  ensure(item !== null && typeof item === 'object' && !Array.isArray(item),
    'FORM', '应提供对象')
  for (const name of keys) {
    ensure(Object.hasOwn(item, name), 'MISSING', '缺少字段', { name })
  }
  const allowed = new Set([...keys, ...optional])
  for (const name of Object.keys(item)) {
    ensure(allowed.has(name), 'FIELD', '多余字段', { name })
  }
}

export function number(n, min, max, field) {
  ensure(Number.isSafeInteger(n) && n >= min && n <= max, 'RANGE',
    '整数超出允许范围', { field, min, max, n })
  return n
}

export function token(s) {
  ensure(typeof s === 'string' && /^[a-zA-Z][a-zA-Z0-9_.-]{0,39}$/.test(s),
    'NAME', '编号应以英文字母起始')
  return s
}

export function sha(data) {
  return createHash('sha256').update(data).digest('hex')
}

export function stable(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']'
  const parts = Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + stable(value[k]))
  return '{' + parts.join(',') + '}'
}

export function stamp(value) {
  return sha(stable(value))
}
