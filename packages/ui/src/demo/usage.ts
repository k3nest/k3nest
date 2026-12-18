import {quantityOf, type KubeObject} from 'shared/health'
import type {UsageHistory, UsageSeries} from 'shared/usage'

const EVERY: number = 30_000

const COUNT: number = 720

/**
 * A number of its own for each name, so that each line has its own shape, and the same one each time
 */
function seedOf(name: string): number {
    let hash: number = 7
    for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) % 100_003
    return hash / 100_003
}

/**
 * Made up: the last hours of things whose usage of now is known, waving around it. Nothing before a thing began
 */
export function madeHistory(now: number, measures: ReadonlyMap<string, { cpu: number, memory: number, since?: number }>, since?: number): UsageHistory {
    const end: number = Math.floor(now / EVERY) * EVERY
    const times: number[] = Array.from({length: COUNT}, (_: unknown, i: number) => end - (COUNT - 1 - i) * EVERY)
    const from: number = since === undefined ? 0 : times.findIndex((at: number) => at > since)
    const at: number[] = from < 0 ? [] : times.slice(from)
    const series: Record<string, UsageSeries> = {}
    for (const [name, {cpu, memory, since: began}] of measures) {
        const seed: number = seedOf(name)
        const wave = (i: number, depth: number): number => 1 + depth * (Math.sin(i / 37 + seed * 9) * .6 + Math.sin(i / 6 + seed * 31) * .3 + Math.sin(i * 1.7 + seed * 97) * .1)
        const index = (time: number): number => COUNT - 1 - (end - time) / EVERY
        const values = (base: number, depth: number): (number | null)[] => at.map((time: number) => began !== undefined && time < began ? null : Math.max(0, base * wave(index(time), depth) / wave(COUNT - 1, depth)))
        series[name] = {cpu: values(cpu, .45), memory: values(memory, .12)}
    }
    return {every: EVERY, at, series}
}

/**
 * What the metrics of the sample say of each pod now, with the time it began
 */
export function podMeasures(metrics: readonly KubeObject[], pods: readonly KubeObject[]): Map<string, { cpu: number, memory: number, since?: number }> {
    return new Map(metrics.map(({metadata, containers = []}: KubeObject) => {
        const all = containers as { usage?: { cpu?: string, memory?: string } }[]
        const began: string | undefined = pods.find((pod: KubeObject) => pod.metadata.name === metadata.name)?.metadata.creationTimestamp
        return [metadata.name, {
            cpu: all.reduce((sum: number, {usage}) => sum + (quantityOf(usage?.cpu) ?? 0), 0), memory: all.reduce((sum: number, {usage}) => sum + (quantityOf(usage?.memory) ?? 0), 0),
            ...began ? {since: Date.parse(began)} : {}
        }]
    }))
}
