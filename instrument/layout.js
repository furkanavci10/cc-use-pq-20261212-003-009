import { ensure, sha } from '../errors.js'

function bounded(bytes, offset, length, purpose) {
  ensure(Number.isSafeInteger(offset) && Number.isSafeInteger(length) &&
    offset >= 0 && length >= 0 && offset <= bytes.length - length,
  'ELF_BOUNDS', '映像区域不完整', { purpose, offset, length })
  return bytes.subarray(offset, offset + length)
}

function u64(data, pos) {
  const value = Number(data.readBigUInt64LE(pos))
  ensure(Number.isSafeInteger(value), 'ELF_NUMBER', '映像数值越界')
  return value
}

function stringAt(pool, pos) {
  const end = pool.indexOf(0, pos)
  ensure(pos >= 0 && pos < pool.length && end >= pos,
    'ELF_STRING', '无效的映像字符串位置', { pos })
  return pool.toString('utf8', pos, end)
}

function sectionTable(bytes) {
  const header = bounded(bytes, 0, 64, 'header')
  ensure(header.subarray(0, 7).equals(Buffer.from([127, 69, 76, 70, 2, 1, 1])),
    'ELF_FORMAT', '需要小端 ELF64')
  ensure(header.readUInt16LE(16) === 3 && header.readUInt16LE(18) === 62,
    'ELF_TARGET', '需要 x86-64 位置无关程序')
  const offset = u64(header, 40)
  const width = header.readUInt16LE(58)
  const count = header.readUInt16LE(60)
  const poolId = header.readUInt16LE(62)
  ensure(width === 64 && count > 0 && poolId < count, 'ELF_TABLE', '段表缺失')
  const sections = []
  for (let index = 0; index < count; index++) {
    const entry = bounded(bytes, offset + width * index, width, 'section')
    const type = entry.readUInt32LE(4)
    const address = u64(entry, 16)
    const start = u64(entry, 24)
    const length = u64(entry, 32)
    sections.push({
      index,
      nameIndex: entry.readUInt32LE(0),
      type,
      executable: Boolean(entry.readUInt32LE(8) & 4),
      address,
      start,
      length,
      link: entry.readUInt32LE(40),
      stride: u64(entry, 56),
      data: type === 8 ? null : bounded(bytes, start, length, 'content')
    })
  }
  const strings = sections[poolId]
  ensure(strings.type === 3, 'ELF_NAMES', '段名表类型异常')
  for (const section of sections) section.name = stringAt(strings.data, section.nameIndex)
  return sections
}

function buildIdentity(sections) {
  const note = sections.find(s => s.name === '.note.gnu.build-id')
  ensure(note?.type === 7 && note.length >= 16, 'ELF_BUILD', '缺少构建标识')
  const data = note.data
  const width = data.readUInt32LE(4)
  ensure(data.readUInt32LE(0) === 4 && data.readUInt32LE(8) === 3 &&
    data.toString('ascii', 12, 16) === 'GNU\0' && width === 20,
  'ELF_NOTE', '未知构建标识格式')
  return bounded(data, 16, width, 'build-id').toString('hex')
}

function routines(sections) {
  const symbols = sections.find(s => s.type === 2)
  ensure(symbols?.stride === 24 && symbols.length % 24 === 0,
    'ELF_SYMBOLS', '测距程序需要完整的函数符号')
  const names = sections[symbols.link]
  ensure(names?.type === 3, 'ELF_NAMES', '符号名表缺失')
  const found = []
  for (let i = 0; i < symbols.length; i += symbols.stride) {
    const item = symbols.data.subarray(i, i + symbols.stride)
    if ((item[4] & 15) !== 2) continue
    const parent = sections[item.readUInt16LE(6)]
    const size = u64(item, 16)
    if (!parent?.executable || !size) continue
    const start = u64(item, 8)
    const file = start - parent.address + parent.start
    ensure(start >= parent.address && start + size <= parent.address + parent.length,
      'ELF_FUNCTION', '函数边界超出代码段')
    found.push({
      name: stringAt(names.data, item.readUInt32LE(0)),
      start,
      end: start + size,
      file
    })
  }
  return found.sort((a, b) => a.start - b.start)
}

export function readImage(bytes) {
  const sections = sectionTable(bytes)
  const functions = routines(sections)
  const recorder = functions.find(f => f.name === 'record')
  ensure(recorder, 'ELF_PROBE', '缺少现场记录点')
  const edges = []
  for (const routine of functions) {
    const length = routine.end - routine.start
    const body = bounded(bytes, routine.file, length, 'function')
    for (let i = 0; i + 5 <= length; i++) {
      if (body[i] !== 0xe8) continue
      const resume = routine.start + i + 5
      if (resume + body.readInt32LE(i + 1) !== recorder.start) continue
      edges.push({
        routine: routine.name,
        call: resume - 5,
        resume,
        file: routine.file + i,
        target: recorder.start
      })
    }
  }
  ensure(edges.length > 0, 'ELF_SITES', '没有找到测距现场')
  return {
    build: buildIdentity(sections),
    digest: sha(bytes),
    functions,
    edges
  }
}

export function resolveSite(layout, base, resume) {
  const offset = BigInt(resume) - BigInt(base)
  if (offset < 0 || offset > BigInt(Number.MAX_SAFE_INTEGER)) return null
  const candidates = layout.edges.filter(e => e.resume === Number(offset))
  return candidates.length === 1 ? candidates[0] : null
}
