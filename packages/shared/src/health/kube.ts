import type {KubeObject} from './types.js'

export const MINUTE: number = 60_000

/**
 * A condition in the status of an object
 */
export interface Condition {
    type: string
    status: string
    reason?: string
    message?: string
    lastTransitionTime?: string
    lastUpdateTime?: string
}

/**
 * Find a condition in the status of an object
 * @param object
 * @param type
 */
export function conditionOf(object: KubeObject, type: string): Condition | undefined {
    const conditions: Condition[] | undefined = object.status?.conditions
    return conditions?.find((condition: Condition): boolean => condition.type === type)
}

/**
 * A time as a number. NaN, which is neither before nor after anything, when there is none
 * @param time ISO 8601
 */
export function timeOf(time: string | null | undefined): number {
    return time ? Date.parse(time) : NaN
}

/**
 * A time as Kubernetes writes it, to the second
 * @param time
 */
export function isoOf(time: number): string {
    return `${new Date(time).toISOString().slice(0, 19)}Z`
}

/**
 * The time the object was made
 * @param object
 */
export function createdOf(object: KubeObject): string | undefined {
    return object.metadata.creationTimestamp
}

/**
 * The later of two times, of which either may be missing
 * @param a
 * @param b
 */
export function later(a: string | undefined, b: string | undefined): string | undefined {
    if (!a || !b) return a ?? b
    return timeOf(b) > timeOf(a) ? b : a
}

/**
 * The earlier of two times, of which either may be missing
 * @param a
 * @param b
 */
export function earlier(a: string | undefined, b: string | undefined): string | undefined {
    if (!a || !b) return a ?? b
    return timeOf(b) < timeOf(a) ? b : a
}

/**
 * The order of names: by character code, so that it is the same in every browser and language
 * @param a
 * @param b
 */
export function byName(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0
}

/**
 * An object that another one belongs to
 */
export interface Owner {
    kind: string
    name: string
}

/**
 * The object that made this one and looks after it
 * @param object
 */
export function controllerOf(object: KubeObject): Owner | undefined {
    const owners: (Owner & { controller?: boolean })[] = object.metadata.ownerReferences ?? []
    return owners.find((owner: { controller?: boolean }): boolean => owner.controller === true) ?? owners[0]
}

/**
 * The key of an object in an index
 * @param namespace
 * @param name
 */
export function keyOf(namespace: string | undefined, name: string): string {
    return `${namespace ?? ''}/${name}`
}

const UNITS: Record<string, number> = {
    n: 1e-9, u: 1e-6, m: 1e-3, k: 1e3, M: 1e6, G: 1e9, T: 1e12, P: 1e15, E: 1e18,
    Ki: 2 ** 10, Mi: 2 ** 20, Gi: 2 ** 30, Ti: 2 ** 40, Pi: 2 ** 50, Ei: 2 ** 60
}

/**
 * A quantity as Kubernetes writes it, such as 250m, 12345n, 128Mi or 1e3, as a number
 * @param quantity
 */
export function quantityOf(quantity: string | number | null | undefined): number | undefined {
    const [, amount, unit] = String(quantity ?? '').match(/^([+-]?[\d.]+(?:[eE][+-]?\d+)?)([numkMGTPE]|[KMGTPE]i)?$/) ?? []
    const value: number = Number(amount) * (unit ? UNITS[unit] ?? NaN : 1)
    return Number.isFinite(value) ? value : undefined
}
