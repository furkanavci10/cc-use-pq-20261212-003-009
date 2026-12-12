import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { readImage } from './layout.js'
import { ensure, number, stamp } from '../errors.js'

const source = fileURLToPath(new URL('../fixtures/gauge.c', import.meta.url))

function launch(program, args, input) {
  const result = spawnSync(program, args, {
    input, encoding: 'utf8', maxBuffer: 2 ** 22, timeout: 12000
  })
  ensure(result.status === 0 && !result.error, 'PROCESS', '自建测距程序运行失败', {
    status: result.status, reason: result.error?.message ?? result.stderr.slice(-500)
  })
  return result.stdout
}

function address(s) {
  ensure(/^[0-9a-f]{1,16}$/.test(s), 'POINTER', '无效运行地址')
  return '0x' + s
}

function decimal(s) {
  ensure(/^-?(0|[1-9][0-9]{0,9})$/.test(s), 'WIRE_NUMBER', '测距行包含无效数字')
  return Number(s)
}

export function parseTranscript(text, count) {
  const lines = text.trimEnd().split('\n')
  const header = lines.shift().split(' ')
  ensure(header.length === 4 && header[0] === 'LIME1' && decimal(header[3]) === count,
    'WIRE_HEADER', '测距响应头错误')
  const pid = number(decimal(header[1]), 1, 2 ** 31, 'pid')
  const base = address(header[2])
  ensure(lines.pop() === 'END ' + count && lines.length === count * 2,
    'WIRE_END', '测距响应未完整结束')
  const events = []
  for (const line of lines) {
    const parts = line.split(' ')
    ensure(parts.length === 5, 'WIRE_ROW', '现场列数不符')
    const [seq, ret, kind, value, aux] = parts
    events.push({
      seq: decimal(seq),
      resume: address(ret),
      kind: decimal(kind),
      value: decimal(value),
      aux: decimal(aux)
    })
  }
  return { pid, base, events }
}

export function inputFor(scan) {
  return [
    [scan.zero, scan.samples.length],
    ...scan.samples
  ].map(row => row.join(' ')).join('\n') + '\n'
}

export class Instrument {
  #dir
  #file
  #layout

  constructor() {
    this.#dir = mkdtempSync(join(tmpdir(), 'lime-'))
    this.#file = join(this.#dir, 'gauge')
    try {
      const version = launch('gcc', ['-dumpfullversion']).trim()
      ensure(version === '12.2.0', 'COMPILER', '需要 GCC 12.2.0')
      launch('gcc', [
        '-std=c11', '-O0', '-Wall', '-Wextra', '-Werror',
        '-fPIE', '-pie', '-fno-optimize-sibling-calls',
        '-Wl,--build-id=sha1', source, '-ldl', '-o', this.#file
      ])
      this.#layout = readImage(readFileSync(this.#file))
    } catch (error) {
      this.close()
      throw error
    }
  }

  get layout() {
    return structuredClone(this.#layout)
  }

  get executable() {
    return this.#file
  }

  capture(scan) {
    const wire = inputFor(scan)
    const result = launch(this.#file, [], wire)
    const run = parseTranscript(result, scan.samples.length)
    const excluded = new Set(scan.drop ?? [])
    const events = run.events.flatMap((event, i) =>
      excluded.has(i) ? [] : [{ ...event, index: i }])
    return {
      id: randomUUID(),
      build: this.#layout.build,
      digest: this.#layout.digest,
      request: stamp(scan),
      base: run.base,
      pid: run.pid,
      events
    }
  }

  close() {
    if (!this.#dir) return
    rmSync(this.#dir, { recursive: true, force: true })
    this.#dir = null
  }
}
