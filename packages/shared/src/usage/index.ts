/*
 * What pods and nodes have used of the CPU and the memory over the last hours. The supervisor asks the metrics of Kubernetes for it at
 * fixed times and keeps it in memory: metrics-server knows only the last measure
 */

/**
 * The CPU in cores and the memory in bytes, at each time of the history. null: not measured then
 */
export interface UsageSeries {
    cpu: (number | null)[]
    memory: (number | null)[]
}

export interface UsageHistory {
    /**
     * How often it was asked for, in milliseconds
     */
    every: number
    /**
     * The times, in milliseconds since 1970, oldest first. The same for all
     */
    at: number[]
    /**
     * By the name of the pod or the node
     */
    series: Record<string, UsageSeries>
}

/**
 * The sum of some, at each time: of the pods of a workload. null where none of them was measured
 */
export function sumOf(history: Pick<UsageHistory, 'at' | 'series'>, names: readonly string[]): UsageSeries {
    const all: UsageSeries[] = names.flatMap((name: string): UsageSeries[] => history.series[name] ? [history.series[name]] : [])
    const add = (of: keyof UsageSeries, at: number): number | null => all.reduce((sum: number | null, one: UsageSeries): number | null => one[of][at] === null || one[of][at] === undefined ? sum : (sum ?? 0) + one[of][at]!, null)
    return {cpu: history.at.map((_: number, i: number): number | null => add('cpu', i)), memory: history.at.map((_: number, i: number): number | null => add('memory', i))}
}

/**
 * A history and what came after it: the times after the last one it had
 */
export function joined(before: UsageHistory | undefined, after: UsageHistory, keep: number): UsageHistory {
    if (!before || before.every !== after.every) return after
    const last: number = before.at.at(-1) ?? 0
    const fresh: number = after.at.findIndex((at: number): boolean => at > last)
    if (fresh < 0) return before
    const at: number[] = [...before.at, ...after.at.slice(fresh)]
    const from: number = Math.max(0, at.findIndex((one: number): boolean => one >= (at.at(-1) ?? 0) - keep))
    const names: string[] = [...new Set([...Object.keys(before.series), ...Object.keys(after.series)])]
    const nulls = (count: number): null[] => new Array<null>(count).fill(null)
    const part = (of: keyof UsageSeries, name: string): (number | null)[] => [...before.series[name]?.[of] ?? nulls(before.at.length), ...after.series[name]?.[of].slice(fresh) ?? nulls(after.at.length - fresh)].slice(from)
    return {every: after.every, at: at.slice(from), series: Object.fromEntries(names.map((name: string): [string, UsageSeries] => [name, {cpu: part('cpu', name), memory: part('memory', name)}]))}
}
