import { mkdirSync, readdirSync, openSync, closeSync, fsyncSync,
  readFileSync, writeFileSync, linkSync, unlinkSync, lstatSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { ensure, stamp, stable, number, SurveyError } from '../errors.js'

function filename(index) {
  return String(index).padStart(10, '0') + '.leaf'
}

function syncDirectory(path) {
  const fd = openSync(path, 'r')
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

function readLeaf(path, index, parent) {
  const stat = lstatSync(path)
  ensure(stat.isFile() && stat.size <= 32 * 1024 * 1024,
    'LEAF_FILE', '档页必须是普通文件且不超过 32 MiB')
  const bytes = readFileSync(path, 'utf8')
  let leaf
  try {
    leaf = JSON.parse(bytes)
  } catch {
    throw new SurveyError('LEAF_JSON', '档页无法解析', { index })
  }
  ensure(leaf?.body?.version === 1 && leaf.body.index === index &&
    leaf.body.parent === parent, 'CHAIN', '档页顺序或前序不匹配', { index })
  ensure(leaf.hash === stamp(leaf.body) && stable(leaf) + '\n' === bytes,
    'DAMAGED', '档页内容与摘要不符', { index })
  return leaf
}

function stage(path, text) {
  const fd = openSync(path, 'wx', 0o600)
  try {
    writeFileSync(fd, text, 'utf8')
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

export class Volume {
  #path

  constructor(path) {
    mkdirSync(path, { recursive: true })
    ensure(lstatSync(path).isDirectory(), 'VOLUME', '需要实体档案目录')
    this.#path = path
  }

  read(at, expectedHead) {
    const names = readdirSync(this.#path).filter(s => s.endsWith('.leaf')).sort()
    const limit = at === undefined ? names.length : number(at, 0, names.length, 'at')
    const pages = []
    let hash = null
    const keys = new Set()
    for (const [i, name] of names.entries()) {
      const index = i + 1
      ensure(name === filename(index), 'PAGE_GAP', '档页缺失或编号异常', { index })
      const leaf = readLeaf(join(this.#path, name), index, hash)
      const key = leaf.body.command.key
      ensure(!keys.has(key), 'REPEATED_KEY', '档案含重复请求', { key })
      keys.add(key)
      hash = leaf.hash
      if (index <= limit) pages.push(leaf)
    }
    const head = pages.at(-1)?.hash ?? null
    if (expectedHead !== undefined) {
      ensure(expectedHead === head, 'REFERENCE', '与另存的交接回执不符')
    }
    return { pages, head, size: limit }
  }

  append(snapshot, command, evidence, result) {
    const index = snapshot.size + 1
    const body = {
      version: 1,
      index,
      parent: snapshot.head,
      command,
      evidence,
      result
    }
    const hash = stamp(body)
    const page = { body, hash }
    const text = stable(page) + '\n'
    ensure(Buffer.byteLength(text) <= 32 * 1024 * 1024, 'LARGE', '单次提交过大')
    const temp = join(this.#path, randomUUID() + '.tmp')
    const target = join(this.#path, filename(index))
    stage(temp, text)
    try {
      linkSync(temp, target)
      syncDirectory(this.#path)
      return page
    } catch (e) {
      if (e.code !== 'EEXIST') throw e
      const winner = readLeaf(target, index, snapshot.head)
      if (stable(winner.body.command) === stable(command)) return winner
      throw new SurveyError('RACE', '其他提交已先行，请核对最新档页')
    } finally {
      unlinkSync(temp)
    }
  }
}
