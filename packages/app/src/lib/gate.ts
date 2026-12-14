/**
 * Lets only a few through at a time, and only a few more wait
 */
export class Gate {
    #inside: number = 0

    readonly #waiting: Set<() => void> = new Set()

    /**
     * @param places
     * @param queue how many may wait
     * @param patience how long they wait, in milliseconds
     */
    constructor(protected readonly places: number, protected readonly queue: number, protected readonly patience: number) {
    }

    /**
     * Do something once there is a place
     * @param task
     * @returns its result; undefined when there was no place in time, and it was not done
     */
    public async pass<T extends {}>(task: () => Promise<T>): Promise<T | undefined> {
        if (this.#inside < this.places) this.#inside++
        else if (!await this.#wait()) return undefined
        try {
            return await task()
        } finally {
            //The place goes to the next one directly, so that nobody takes it in between
            const [next] = this.#waiting
            if (next) next()
            else this.#inside--
        }
    }

    #wait(): Promise<boolean> {
        if (this.#waiting.size >= this.queue) return Promise.resolve(false)
        return new Promise((resolve: (entered: boolean) => void): void => {
            const enter = (): void => {
                clearTimeout(timer)
                this.#waiting.delete(enter)
                resolve(true)
            }
            const timer: NodeJS.Timeout = setTimeout((): void => {
                this.#waiting.delete(enter)
                resolve(false)
            }, this.patience)
            this.#waiting.add(enter)
        })
    }
}
