import {DESCRIPTION, LAYER_LABEL} from 'shared/health'

/*
 * What the forms for all kinds of objects have in common: how labels and numbers are typed, and what is wrong with them
 */

export interface Pair {
    name: string
    value: string
}

export const isOurs = (name: string): boolean => name === LAYER_LABEL || /^(kubectl|deployment|autoscaling)\.kubernetes\.io\/|^deprecated\.|^meta\.helm\.sh\/|^k3nest\.dev\//.test(name)

/**
 * The labels or annotations a person looks after. Those that programs write are left out, and stay
 */
export const pairsOf = (map: Record<string, string> | undefined): Pair[] => Object.entries(map ?? {}).filter(([name]) => !isOurs(name)).map(([name, value]) => ({name, value}))

export const kept = (map: Record<string, string> | undefined): number => Object.keys(map ?? {}).filter((name: string) => isOurs(name) && name !== LAYER_LABEL && name !== DESCRIPTION).length

export const filled = (pairs: Pair[]): Pair[] => pairs.filter(({name, value}: Pair) => name.trim() || value)

export function mapOf(before: Record<string, string> | undefined, pairs: Pair[]): Record<string, string> | undefined {
    const next: Record<string, string> = {...Object.fromEntries(Object.entries(before ?? {}).filter(([name]) => isOurs(name))), ...Object.fromEntries(filled(pairs).map(({name, value}: Pair) => [name.trim(), value]))}
    return Object.keys(next).length ? next : undefined
}

export const text = (value: unknown): string => value === undefined || value === null ? '' : String(value)

export const numeric = (value: string): number | string | undefined => !value.trim() ? undefined : /^\d+$/.test(value.trim()) ? Number(value) : value.trim()

/**
 * Put a value at a place of an object, and make the way to it. undefined takes it away
 */
export function setAt<T>(object: T, path: readonly string[], value: unknown): T {
    const [name, ...rest] = path
    const before = (object ?? {}) as Record<string, unknown>
    const next: unknown = rest.length ? before[name] === undefined && value === undefined ? undefined : setAt(before[name], rest, value) : value
    if (next === undefined) {
        const {[name]: gone, ...others} = before
        void gone
        return others as T
    }
    return {...before, [name]: next} as T
}

/**
 * The number of the last key: each new thing in an editor gets one of its own
 */
let count: number = 0

export const newKey = (): string => `+${++count}`

export const selects = (selector: Record<string, string> | undefined, labels: Record<string, string> | undefined): boolean => !!selector && Object.keys(selector).length > 0 && Object.entries(selector).every(([name, value]) => labels?.[name] === value)

export const bare = <T extends { origin?: unknown }>(list: readonly T[]): Omit<T, 'origin'>[] => list.map(({origin, ...rest}: T) => {
    void origin
    return rest
})

export type Part = 'basic' | 'containers' | 'storage' | 'advanced' | 'network'

export type Problem = 'required' | 'name' | 'port' | 'quantity' | 'variable' | 'twice' | 'mount' | 'number' | 'share' | 'host' | 'path' | 'nodePort' | 'unknownService' | 'noMount' | 'selector' | 'unportable' | 'call' | 'either' | 'loop'

/**
 * A problem of a field: <part>|<which one>|<field>
 */
export type Problems = Record<string, Problem>

export const NAME: RegExp = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/

/**
 * An amount as Kubernetes writes it
 */
export const QUANTITY: RegExp = /^(\d+(?:\.\d+)?)(m|k|M|G|T|Ki|Mi|Gi|Ti)?$/

/**
 * The name of an environment variable
 */
export const VARIABLE: RegExp = /^[A-Za-z_][\w.-]*$/

export const LABEL: RegExp = /^([a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?\/)?[A-Za-z0-9]([\w.-]{0,61}[A-Za-z0-9])?$/
export const LABEL_VALUE: RegExp = /^([A-Za-z0-9]([\w.-]{0,61}[A-Za-z0-9])?)?$/
export const HOST: RegExp = /^(\*\.)?[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/

export const isPort = (value: string): boolean => /^\d{1,5}$/.test(value.trim()) && Number(value) >= 1 && Number(value) <= 65535
export const isPortName = (value: string): boolean => /^(?=.*[a-z])[a-z0-9]([a-z0-9-]{0,13}[a-z0-9])?$/.test(value.trim())

/**
 * What is wrong with names that have values
 * @param label values of labels have rules of their own
 */
export function judgePairs(all: readonly Pair[], label: boolean, say: (row: string, problem: Problem) => void): void {
    all.forEach(({name, value}: Pair, i: number) => {
        if (!name.trim()) {
            if (value) say(String(i), 'required')
        } else if (!LABEL.test(name.trim()) || label && !LABEL_VALUE.test(value.trim())) say(String(i), 'variable')
        else if (all.findIndex((each: Pair) => each.name.trim() === name.trim()) !== i) say(String(i), 'twice')
    })
}
