import { Instrument } from './instrument/reader.js'
import { byCall, comparePoints } from './instrument/trail.js'
import { Volume } from './folio/volume.js'
import { Book } from './folio/book.js'
import { difference, show } from './folio/desk.js'
import { ensure, number, shape, stable, token } from './errors.js'

function receipt(page) {
  return {
    at: page.body.index,
    head: page.hash,
    ...page.body.result
  }
}

export class Facade {
  #volume
  #instrument
  #owned

  constructor(directory, instrument) {
    this.#volume = new Volume(directory)
    this.#owned = !instrument
    this.#instrument = instrument ?? new Instrument()
  }

  submit(command) {
    token(command?.key)
    const current = this.#volume.read()
    const existing = current.pages.find(p => p.body.command.key === command.key)
    if (existing) {
      ensure(stable(command) === stable(existing.body.command),
        'KEY_USED', '此操作编号已有其他内容')
      return receipt(existing)
    }
    const book = new Book(this.#instrument, current.pages)
    const { evidence, result } = book.apply(command)
    return receipt(this.#volume.append(current, command, evidence, result))
  }

  query(request) {
    ensure(request && typeof request === 'object', 'QUERY', '需要查询对象')
    const { at, head, ...query } = request
    const snapshot = this.#volume.read(at, head)
    const book = new Book(this.#instrument, snapshot.pages)
    let data
    switch (query.op) {
      case 'diff': {
        shape(query, ['op', 'from'])
        const index = number(query.from, 1, snapshot.size, 'from')
        const old = new Book(this.#instrument, snapshot.pages.slice(0, index))
        data = difference(old, book)
        break
      }
      case 'layout':
        shape(query, ['op'])
        data = this.#instrument.layout
        break
      case 'byCall':
        data = byCall(this.#instrument.layout, book, query)
        break
      case 'contrast':
        data = comparePoints(book, query)
        break
      case 'verify':
        shape(query, ['op'])
        data = {
          pinned: head !== undefined,
          pages: snapshot.size,
          runs: book.runs.size,
          editions: [...book.editions.keys()],
          build: this.#instrument.layout.build
        }
        break
      default:
        data = show(book, query)
    }
    return { at: snapshot.size, head: snapshot.head, data }
  }

  handle(request) {
    if (['plan', 'amend', 'issue'].includes(request?.op)) return this.submit(request)
    return this.query(request)
  }

  close() {
    if (this.#owned) this.#instrument.close()
  }
}
