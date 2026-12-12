import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { Instrument } from './instrument/reader.js'
import { Facade } from './facade.js'
import { tour } from './demo.js'

function errorInfo(error) {
  return {
    code: error.code ?? (error instanceof SyntaxError ? 'JSON' : 'FAILED'),
    message: error.message,
    detail: error.detail
  }
}

async function send(payload) {
  const ready = process.stdout.write(JSON.stringify(payload) + '\n')
  if (!ready) await once(process.stdout, 'drain')
}

async function run(directory) {
  const desk = new Facade(directory)
  const reader = createInterface({ input: process.stdin, crlfDelay: Infinity })
  let line = 0
  try {
    for await (const raw of reader) {
      line++
      if (!raw.trim()) continue
      let value
      try {
        value = desk.handle(JSON.parse(raw))
      } catch (error) {
        process.exitCode = 1
        await send({ line, error: errorInfo(error) })
        continue
      }
      await send({ line, value })
    }
  } finally {
    reader.close()
    desk.close()
  }
}

async function main(args) {
  const [verb, folder] = args
  if (verb === 'demo' && args.length === 1) return send(tour())
  if (verb === 'book' && args.length === 2) return run(folder)
  if (verb === 'build' && args.length === 1) {
    const instrument = new Instrument()
    try {
      const { build, digest, edges } = instrument.layout
      await send({ build, digest, edges })
    } finally {
      instrument.close()
    }
    return
  }
  throw new Error('用法：node cli.js build | demo | book 目录')
}

main(process.argv.slice(2)).catch(error => {
  console.error(JSON.stringify(errorInfo(error)))
  process.exitCode = 1
})
