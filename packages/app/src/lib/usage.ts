import type {UsageHistory, UsageSeries} from 'shared/usage'

export interface Measure {
    cpu: number
    memory: number
}

/**
 * The history of some things, kept for a while: one time line for all, and the numbers of each at those times
 */
export class UsageRing {
    readonly #at: number[] = []

    readonly #series: Map<string, UsageSeries> = new Map()

    /**
     * @param keep how long, in milliseconds
     */
    public constructor(protected readonly keep: number) {
    }

    /**
     * What was measured at a time. What is not said was not measured then; what is older than the time it is kept goes
     */
    public add(at: number, measured: ReadonlyMap<string, Measure>): void {
        this.#at.push(at)
        for (const [name, series] of this.#series) {
            const one: Measure | undefined = measured.get(name)
            series.cpu.push(one?.cpu ?? null)
            series.memory.push(one?.memory ?? null)
        }
        const before: null[] = new Array<null>(this.#at.length - 1).fill(null)
        for (const [name, {cpu, memory}] of measured) if (!this.#series.has(name)) this.#series.set(name, {cpu: [...before, cpu], memory: [...before, memory]})
        const old: number = this.#at.findIndex((one: number): boolean => one > at - this.keep)
        if (old <= 0) return
        this.#at.splice(0, old)
        for (const [name, series] of this.#series) {
            series.cpu.splice(0, old)
            series.memory.splice(0, old)
            if (series.cpu.every((value: number | null): boolean => value === null)) this.#series.delete(name)
        }
    }

    /**
     * The history of those a test lets through, since a time
     * @param since the last time that is known already; without: all
     */
    public history(every: number, wanted: (name: string) => boolean, since?: number): UsageHistory {
        const from: number = since === undefined ? 0 : this.#at.findIndex((one: number): boolean => one > since)
        const start: number = from < 0 ? this.#at.length : from
        const series: Record<string, UsageSeries> = {}
        for (const [name, {cpu, memory}] of this.#series) {
            if (!wanted(name)) continue
            const part: UsageSeries = {cpu: cpu.slice(start), memory: memory.slice(start)}
            if (part.cpu.some((value: number | null): boolean => value !== null)) series[name] = part
        }
        return {every: every, at: this.#at.slice(start), series: series}
    }
}
