import type {Reason} from 'shared'
import {reasonOf} from '../api/http'
import {LogBook, stamped, type LogLine} from './book'
import {followOne, readEarlier, type FollowState, type LogReader, type LogSource} from './follow'

/**
 * How many logs may be followed at the same time: k3nest allows sixteen for a session
 */
export const MOST_LOGS: number = 16

/**
 * How many of the last lines of each are read first, and how many earlier ones at a time
 */
const FIRST: number = 500

export interface Followed extends LogSource {
    key: string
    index: number
    state: FollowState
}

const keyOf = ({pod, container}: LogSource): string => `${pod}/${container}`

/**
 * Some logs that are read together, for as long as somebody looks at them
 */
export class LogSession {
    public readonly book: LogBook

    #all: Map<string, Followed> = new Map()

    #version: number = 0

    #timer: ReturnType<typeof setTimeout> | undefined

    readonly #stop: AbortController = new AbortController()

    readonly #listeners: Set<() => void> = new Set()

    /**
     * @param reader
     * @param most how many lines are held
     * @param previous the containers before the ones of now: they are read once
     */
    public constructor(protected readonly reader: LogReader, most: number, protected readonly previous: boolean) {
        this.book = new LogBook(most)
    }

    public get followed(): Followed[] {
        return [...this.#all.values()]
    }

    public subscribe = (listener: () => void): (() => void) => {
        this.#listeners.add(listener)
        return () => this.#listeners.delete(listener)
    }

    public version = (): number => this.#version

    /**
     * Follow these, too. What is followed already goes on, also when its pod is gone: its last lines say why
     */
    public open(sources: LogSource[]): void {
        for (const source of sources) {
            const key: string = keyOf(source)
            if (this.#all.has(key) || this.#all.size >= MOST_LOGS && !this.#leave()) continue
            const one: Followed = {...source, key, index: this.#all.size ? Math.max(...this.followed.map(({index}: Followed) => index)) + 1 : 0, state: {state: 'opening'}}
            this.#all.set(key, one)
            if (this.previous || source.ended) void this.#readOnce(one)
            else void followOne(this.reader, {...source, tail: FIRST}, one.index, this.book, (state: FollowState) => this.#state(key, state), this.#soon, this.#stop.signal)
        }
        this.#soon()
    }

    public hold(held: boolean): void {
        this.book.hold(held)
        this.#tell()
    }

    /**
     * Read the lines before those that are there, of every log
     * @returns whether there were any
     */
    public async earlier(): Promise<boolean> {
        const lines: LogLine[] = this.book.all()
        const before: number = this.book.count
        await Promise.all(this.followed.map(async (one: Followed) => {
            const mine: LogLine[] = lines.filter(({pod}: LogLine) => pod === one.index)
            const found = await readEarlier(this.reader, one, mine.length, FIRST, mine[0]?.at ?? Infinity, this.#stop.signal).catch(() => [])
            this.book.addEarlier(one.index, found)
        }))
        this.#tell()
        return this.book.count > before
    }

    public close(): void {
        this.#stop.abort()
        clearTimeout(this.#timer)
    }

    /**
     * Forget a log that can say no more, to make room for one that does
     */
    #leave(): boolean {
        const gone: Followed | undefined = this.followed.find(({state}: Followed) => state.state === 'refused')
        return !!gone && this.#all.delete(gone.key)
    }

    async #readOnce(one: Followed): Promise<void> {
        try {
            this.book.add(one.index, (await this.reader.read({...one, tail: 2 * FIRST, previous: this.previous}, this.#stop.signal)).map(stamped))
            this.#state(one.key, {state: 'live'})
        } catch (error) {
            const reason: Reason = reasonOf(error)
            if (!this.#stop.signal.aborted) this.#state(one.key, {state: 'refused', reason})
        }
    }

    #state(key: string, state: FollowState): void {
        const one: Followed | undefined = this.#all.get(key)
        if (!one || one.state.state === state.state && one.state.reason?.code === state.reason?.code) return
        this.#all.set(key, {...one, state})
        this.#soon()
    }

    /**
     * A program may write thousands of lines in a second. They are drawn together
     */
    readonly #soon = (): void => {
        this.#timer ??= setTimeout(this.#tell, 100)
    }

    readonly #tell = (): void => {
        clearTimeout(this.#timer)
        this.#timer = undefined
        this.#version++
        for (const listener of [...this.#listeners]) listener()
    }
}
