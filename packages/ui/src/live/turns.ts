/**
 * Lets only a few things happen at once, the most urgent first. A browser opens six connections to a host, and k3nest answers
 * forty requests of a session at a time
 */
export class Turns {
    readonly #waiting: { rank: number, go: () => void }[] = []

    #free: number

    public constructor(most: number) {
        this.#free = most
    }

    /**
     * Do something when it is its turn
     * @param rank a smaller one goes first
     */
    public async take<T>(rank: number, act: () => Promise<T>): Promise<T> {
        if (this.#free > 0) this.#free--
        else await new Promise<void>((resolve: () => void) => {
            const at: number = this.#waiting.findIndex((other) => other.rank > rank)
            this.#waiting.splice(at < 0 ? this.#waiting.length : at, 0, {rank, go: resolve})
        })
        try {
            return await act()
        } finally {
            const next = this.#waiting.shift()
            if (next) next.go()
            else this.#free++
        }
    }
}

/**
 * For what the pages read
 */
export const reading: Turns = new Turns(5)
