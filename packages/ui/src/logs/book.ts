/**
 * One line of a log, and whose it is
 */
export interface LogLine {
    id: number
    /**
     * The index of the pod it came from, in the order they were opened
     */
    pod: number
    /**
     * In milliseconds; NaN when the line has no time of its own
     */
    at: number
    text: string
}

/**
 * Lines that are drawn together. A new version is another object: nothing else is drawn again
 */
export interface Chunk {
    id: number
    lines: LogLine[]
}

export interface Stamped {
    /**
     * The time as it was written down, to go on from
     */
    stamp: string
    at: number
    text: string
}

const STAMP: RegExp = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d+)?(Z|[+-]\d{2}:\d{2}) ?/

/**
 * Colours and cursor movements of a terminal have no meaning here
 */
// eslint-disable-next-line no-control-regex
const ESCAPES: RegExp = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g

/**
 * So much of one line is kept: some programs write a whole file into one
 */
const LONGEST: number = 8192

/**
 * Take the time off a line that was asked for with timestamps
 */
export function stamped(line: string): Stamped {
    const found: RegExpExecArray | null = STAMP.exec(line)
    const rest: string = (found ? line.slice(found[0].length) : line).replace(ESCAPES, '').replace(/\r$/, '')
    //What overwrites its own line shows the last state of it, as a terminal does
    const shown: string = rest.includes('\r') ? rest.slice(rest.lastIndexOf('\r') + 1) : rest
    return {
        stamp: found ? `${found[1]}${found[2] ?? ''}${found[3]}` : '',
        at: found ? Date.parse(`${found[1]}${(found[2] ?? '').slice(0, 4)}${found[3]}`) : NaN,
        text: shown.length > LONGEST ? `${shown.slice(0, LONGEST)} …` : shown
    }
}

/**
 * Cuts bytes into lines. A message ends anywhere, also in the middle of a character
 */
export class LineCutter {
    readonly #decoder: TextDecoder = new TextDecoder()

    #rest: string = ''

    public cut(bytes: ArrayBuffer | Uint8Array): string[] {
        const lines: string[] = `${this.#rest}${this.#decoder.decode(bytes, {stream: true})}`.split('\n')
        this.#rest = lines.pop()!
        //Without this a program that never ends a line fills the memory
        if (this.#rest.length > 4 * LONGEST) this.#rest = this.#rest.slice(0, 4 * LONGEST)
        return lines
    }

    /**
     * What is left when there is no more
     */
    public end(): string[] {
        const rest: string = this.#rest + this.#decoder.decode()
        this.#rest = ''
        return rest ? [rest] : []
    }
}

const PER_CHUNK: number = 100

/**
 * The lines of several logs in one, by their time. It holds a limited number of them: the oldest go first. While somebody
 * reads, new ones wait, so that nothing moves under the eyes
 */
export class LogBook {
    #chunks: Chunk[] = []

    #count: number = 0

    #next: number = 1

    #waiting: LogLine[] = []

    #dropped: number = 0

    #held: boolean = false

    #lost: boolean = false

    public readonly most: number

    public constructor(most: number) {
        this.most = most
    }

    public get chunks(): readonly Chunk[] {
        return this.#chunks
    }

    public get count(): number {
        return this.#count
    }

    /**
     * How many lines have come while it was held
     */
    public get waiting(): number {
        return this.#waiting.length + this.#dropped
    }

    /**
     * Whether older lines had to go
     */
    public get full(): boolean {
        return this.#lost
    }

    public hold(held: boolean): void {
        this.#held = held
        if (held) return
        const lines: LogLine[] = this.#waiting
        this.#waiting = []
        this.#dropped = 0
        this.#insert(lines)
        this.#trim()
    }

    public add(pod: number, lines: Stamped[]): void {
        const made: LogLine[] = lines.map(({at, text}: Stamped): LogLine => ({id: this.#next++, pod, at, text}))
        if (!this.#held) {
            this.#insert(made)
            this.#trim()
            return
        }
        this.#waiting.push(...made)
        const over: number = this.#waiting.length - this.most
        if (over <= 0) return
        this.#waiting.splice(0, over)
        this.#dropped += over
    }

    /**
     * Put older lines in, whoever is reading: they were asked for
     */
    public addEarlier(pod: number, lines: Stamped[]): void {
        this.#insert(lines.slice(-Math.max(0, this.most - this.#count)).map(({at, text}: Stamped): LogLine => ({id: this.#next++, pod, at, text})))
    }

    public all(): LogLine[] {
        return this.#chunks.flatMap((chunk: Chunk) => chunk.lines)
    }

    #insert(lines: LogLine[]): void {
        if (!lines.length) return
        this.#count += lines.length
        let last: number = -Infinity
        for (const line of lines) {
            //One without a time belongs to the one before it
            if (Number.isNaN(line.at)) line.at = last
            else last = line.at
        }
        if (lines.some((line: LogLine, i: number) => i > 0 && line.at < lines[i - 1].at)) lines.sort((one: LogLine, other: LogLine) => one.at - other.at || one.id - other.id)
        const end: number = this.#chunks.at(-1)?.lines.at(-1)?.at ?? -Infinity
        const late: number = lines.findIndex((line: LogLine) => line.at >= end)
        const next: Chunk[] = [...this.#chunks]
        for (const line of late < 0 ? lines : lines.slice(0, late)) {
            let at: number = next.length - 1
            while (at > 0 && next[at].lines[0].at > line.at) at--
            const before: LogLine[] = next[at].lines
            let place: number = before.length
            while (place > 0 && before[place - 1].at > line.at) place--
            next[at] = {...next[at], lines: before.toSpliced(place, 0, line)}
        }
        const tail: LogLine[] = late < 0 ? [] : lines.slice(late)
        for (let i: number = 0; i < tail.length;) {
            const open: Chunk | undefined = next.at(-1)
            if (!open || open.lines.length >= PER_CHUNK) {
                next.push({id: tail[i].id, lines: tail.slice(i, i + PER_CHUNK)})
                i += PER_CHUNK
            } else {
                const room: number = PER_CHUNK - open.lines.length
                next[next.length - 1] = {...open, lines: [...open.lines, ...tail.slice(i, i + room)]}
                i += room
            }
        }
        //Many late lines make one chunk long: it is cut, or every further one would draw all of it again
        this.#chunks = next.flatMap((chunk: Chunk): Chunk[] => {
            if (chunk.lines.length <= 2 * PER_CHUNK) return [chunk]
            return Array.from({length: Math.ceil(chunk.lines.length / PER_CHUNK)}, (_, i: number): Chunk => {
                const part: LogLine[] = chunk.lines.slice(i * PER_CHUNK, (i + 1) * PER_CHUNK)
                return {id: i ? part[0].id : chunk.id, lines: part}
            })
        })
    }

    #trim(): void {
        let first: number = 0
        while (this.#count - this.#chunks[first]?.lines.length >= this.most) this.#count -= this.#chunks[first++].lines.length
        if (!first) return
        this.#chunks = this.#chunks.slice(first)
        this.#lost = true
    }
}
