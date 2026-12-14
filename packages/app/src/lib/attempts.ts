import {steady} from './clock.js'

/**
 * A guess that has begun. Exactly one of its methods is called, once its outcome is known
 */
export interface Attempt {
    failed(): void

    /**
     * Also forgets the failures before it
     */
    succeeded(): void

    /**
     * It was no guess: nothing was checked, or the failures before it must not be forgotten
     */
    dropped(): void
}

interface Entry {
    /**
     * When the failures that count happened
     */
    failures: number[]
    pending: number
}

/**
 * Counts wrong guesses by a key, in memory. Those under way count as failures until their outcome is known, so that many at
 * once get no further than one after the other
 */
export class Attempts {
    readonly #entries: Map<string, Entry> = new Map()

    /**
     * @param limit the failures allowed within the window
     * @param window in milliseconds
     * @param keys how many keys are remembered: the oldest are forgotten, as anybody can invent new ones
     * @param now a clock that nobody can set: with the one on the wall, an account would stay closed for as long as that was
     * wrong
     */
    constructor(protected readonly limit: number, protected readonly window: number = 15 * 60000, protected readonly keys: number = 10000, protected readonly now: () => number = steady) {
    }

    /**
     * Begin a guess
     * @param key
     * @returns the seconds to wait when there were too many
     */
    public begin(key: string): Attempt | number {
        const now: number = this.now()
        const entry: Entry = this.#entries.get(key) ?? {failures: [], pending: 0}
        entry.failures = entry.failures.filter((time: number): boolean => now - time < this.window)
        if (entry.failures.length + entry.pending >= this.limit) return Math.max(1, Math.ceil(((entry.failures[0] ?? now) + this.window - now) / 1000))
        entry.pending++
        //The most recent is last
        this.#entries.delete(key)
        this.#entries.set(key, entry)
        this.#forget()
        let open: boolean = true
        const end = (outcome: () => void): void => {
            if (!open) return
            open = false
            entry.pending--
            outcome()
            if (!entry.pending && !entry.failures.length && this.#entries.get(key) === entry) this.#entries.delete(key)
        }
        return {
            failed: (): void => end((): void => void entry.failures.push(this.now())),
            succeeded: (): void => end((): void => void (entry.failures = [])),
            dropped: (): void => end((): void => undefined)
        }
    }

    /**
     * Drop what no longer counts, from the oldest on, and whatever is too much
     */
    #forget(): void {
        for (const [key, entry] of this.#entries) {
            const last: number = entry.failures.at(-1) ?? -Infinity
            if (this.#entries.size <= this.keys && (entry.pending || this.now() - last < this.window)) return
            if (!entry.pending) this.#entries.delete(key)
        }
    }
}
