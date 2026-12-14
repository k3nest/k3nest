import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import {LineCutter, LogBook, stamped, type Chunk, type LogLine, type Stamped} from '../logs/book.ts'
import {followOne, readEarlier, type FollowState, type LogQuestion, type LogReader} from '../logs/follow.ts'

const line = (second: number, text: string = `line ${second}`): Stamped => ({stamp: '', at: second * 1000, text})

const texts = (book: LogBook): string[] => book.all().map(({text}: LogLine) => text)

describe('the lines of a log', () => {
    it('are cut right wherever a message ends', () => {
        const bytes: Uint8Array = new TextEncoder().encode('one\n处理 请求\n\nend')
        for (let size: number = 1; size < 8; size++) {
            const cutter: LineCutter = new LineCutter()
            const found: string[] = []
            for (let i: number = 0; i < bytes.length; i += size) found.push(...cutter.cut(bytes.slice(i, i + size)))
            assert.deepEqual([...found, ...cutter.end()], ['one', '处理 请求', '', 'end'])
        }
    })

    it('lose their time and their colours, and keep the rest', () => {
        assert.deepEqual(stamped('2026-12-14T08:00:00.123456789Z \u001b[31mERROR\u001b[0m no disk'), {stamp: '2026-12-14T08:00:00.123456789Z', at: Date.parse('2026-12-14T08:00:00.123Z'), text: 'ERROR no disk'})
        assert.equal(stamped('2026-12-14T08:00:00Z  two spaces').text, ' two spaces')
        assert.equal(stamped('2026-12-14T08:00:00Z 10%\r50%\r100%').text, '100%')
        assert.ok(Number.isNaN(stamped('no time at all').at))
    })

    it('never fill the memory, not even as one line without an end', () => {
        const cutter: LineCutter = new LineCutter()
        for (let i: number = 0; i < 100; i++) cutter.cut(new Uint8Array(65536).fill(120))
        assert.ok(cutter.end()[0].length < 40_000)
        assert.ok(stamped('x'.repeat(100_000)).text.length < 9000)
    })
})

describe('the book of several logs', () => {
    it('sorts them by their time, whoever comes first', () => {
        const book: LogBook = new LogBook(1000)
        book.add(0, [line(1), line(3), line(5)])
        book.add(1, [line(2, 'b2'), line(4, 'b4'), line(6, 'b6')])
        assert.deepEqual(texts(book), ['line 1', 'b2', 'line 3', 'b4', 'line 5', 'b6'])
    })

    it('keeps a line without a time behind the one before it', () => {
        const book: LogBook = new LogBook(1000)
        book.add(0, [line(1), {stamp: '', at: NaN, text: '  at somewhere'}, line(2)])
        assert.deepEqual(texts(book), ['line 1', '  at somewhere', 'line 2'])
    })

    it('holds a limited number, and drops the oldest', () => {
        const book: LogBook = new LogBook(1000)
        for (let i: number = 0; i < 50; i++) book.add(0, Array.from({length: 100}, (_, j: number) => line(i * 100 + j)))
        assert.ok(book.count <= 1100 && book.count >= 900 && book.full)
        assert.equal(book.count, book.all().length)
        assert.equal(texts(book).at(-1), 'line 4999')
    })

    it('moves nothing while somebody reads, and drops what waits too long', () => {
        const book: LogBook = new LogBook(200)
        book.add(0, [line(1)])
        book.hold(true)
        const before: readonly Chunk[] = book.chunks
        book.add(0, Array.from({length: 500}, (_, i: number) => line(i + 2)))
        assert.equal(book.chunks, before)
        assert.equal(book.waiting, 500)
        book.hold(false)
        assert.equal(book.waiting, 0)
        assert.equal(texts(book).at(-1), 'line 501')
        assert.ok(book.count <= 300)
    })

    it('draws only the chunk again that changed', () => {
        const book: LogBook = new LogBook(1000)
        book.add(0, Array.from({length: 350}, (_, i: number) => line(i)))
        const before: readonly Chunk[] = book.chunks
        book.add(0, [line(351)])
        assert.deepEqual(book.chunks.map((chunk: Chunk, i: number) => chunk === before[i]), [true, true, true, false])
    })
})

describe('following', () => {
    const at = (second: number, text: string): string => `2026-12-14T08:00:${String(second).padStart(2, '0')}.5Z ${text}`

    it('goes on after the last line when the connection breaks, without saying anything twice', async () => {
        const asked: LogQuestion[] = []
        const stop: AbortController = new AbortController()
        const reader: LogReader = {
            read: async () => [],
            follow: async (question, take) => {
                asked.push(question)
                //Going on begins at a whole second: the last lines come again
                if (asked.length === 1) take([at(1, 'a'), at(2, 'b')])
                else {
                    take([at(1, 'a'), at(2, 'b'), at(3, 'c')])
                    stop.abort()
                }
            }
        }
        const book: LogBook = new LogBook(100)
        const states: FollowState[] = []
        await followOne(reader, {namespace: 'shop', pod: 'web-1', container: 'web', tail: 500}, 0, book, (state) => states.push(state), () => undefined, stop.signal)
        assert.deepEqual(texts(book), ['a', 'b', 'c'])
        assert.deepEqual([asked[0].tail, asked[0].since, asked[1].tail, asked[1].since], [500, undefined, undefined, '2026-12-14T08:00:02.5Z'])
        assert.ok(states.some(({state}) => state === 'waiting'))
    })

    it('reads the lines before those that are there', async () => {
        const reader: LogReader = {read: async ({tail = 0}) => [1, 2, 3, 4, 5].slice(-tail).map((second: number) => at(second, `l${second}`)), follow: async () => undefined}
        const found: Stamped[] = await readEarlier(reader, {namespace: 'shop', pod: 'web-1', container: 'web'}, 2, 2, Date.parse('2026-12-14T08:00:04.5Z'), new AbortController().signal)
        assert.deepEqual(found.map(({text}) => text), ['l2', 'l3'])
    })
})
