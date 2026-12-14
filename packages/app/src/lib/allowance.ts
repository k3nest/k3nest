import {steady} from './clock.js'

interface Window {
    /**
     * When it ends
     */
    readonly until: number
    taken: number
    /**
     * Those that were too many
     */
    over: number
}

/**
 * So much of each kind within a window of time, and a count of what was too much. For what anybody can cause: it must neither
 * fill a disk, nor hide something else behind it
 */
export class Allowance {
    readonly #windows: Map<string, Window> = new Map()

    /**
     * What was too much in windows that have ended, by kind
     */
    #over: Map<string, number> = new Map()

    /**
     * @param limit
     * @param length of the window, in milliseconds
     * @param kinds how many are told apart at the same time: the others share one
     */
    constructor(protected readonly limit: number, protected readonly length: number = 60000, protected readonly kinds: number = 2000) {
    }

    /**
     * Take one
     * @param kind
     * @param limit for this kind, if it is another one
     * @returns whether there was one left
     */
    public take(kind: string, limit: number = this.limit): boolean {
        const now: number = steady()
        const key: string = this.#windows.has(kind) || this.#windows.size < this.kinds ? kind : ''
        let window: Window | undefined = this.#windows.get(key)
        if (window && window.until <= now) {
            this.#end(key, window)
            window = undefined
        }
        if (!window) this.#windows.set(key, window = {until: now + this.length, taken: 0, over: 0})
        if (window.taken < limit) {
            window.taken++
            return true
        }
        window.over++
        return false
    }

    /**
     * What was too much in the windows that have ended. It is told once
     * @param all also in those that have not ended
     */
    public settle(all: boolean = false): { kind: string, over: number }[] {
        const now: number = steady()
        for (const [kind, window] of this.#windows) if (all || window.until <= now) this.#end(kind, window)
        if (!this.#over.size) return []
        const settled: Map<string, number> = this.#over
        this.#over = new Map()
        return [...settled].map(([kind, over]: [string, number]): { kind: string, over: number } => ({kind: kind, over: over}))
    }

    #end(kind: string, window: Window): void {
        this.#windows.delete(kind)
        if (window.over) this.#over.set(kind, (this.#over.get(kind) ?? 0) + window.over)
    }
}
