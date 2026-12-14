const LINE_FEED: number = 0x0a

/**
 * Cuts a stream of bytes at its line feeds. Nothing is decoded: a character cut in two by a packet stays whole
 */
export class Lines {
    #parts: Buffer[] = []

    #length: number = 0

    /**
     * @param longest in bytes
     */
    constructor(protected readonly longest: number) {
    }

    /**
     * The lines completed by this chunk, without their line feeds and without the empty ones
     * @param chunk
     * @throws RangeError when a line is longer than allowed
     */
    public push(chunk: Buffer): Buffer[] {
        const lines: Buffer[] = []
        let start: number = 0
        for (let end: number = chunk.indexOf(LINE_FEED); end >= 0; end = chunk.indexOf(LINE_FEED, start)) {
            this.add(chunk.subarray(start, end))
            start = end + 1
            if (this.#length) lines.push(this.#parts.length === 1 ? this.#parts[0] : Buffer.concat(this.#parts))
            this.#parts = []
            this.#length = 0
        }
        this.add(chunk.subarray(start))
        return lines
    }

    protected add(part: Buffer): void {
        this.#length += part.length
        if (this.#length > this.longest) throw new RangeError('The line is too long')
        if (part.length) this.#parts.push(part)
    }
}
