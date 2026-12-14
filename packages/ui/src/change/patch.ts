import type {KubeObject} from 'shared/health'

/*
 * Changes of objects that other people and controllers change too. A change says exactly what it changes, and what was there
 * before: what somebody else did in the meantime is never overwritten in silence
 */

export interface PatchOperation {
    op: 'test' | 'add' | 'replace' | 'remove'
    path: string
    value?: unknown
}

/**
 * A step into an object: the name of a field, or the item of a list that has a name
 */
export type Step = string | { named: string }

/**
 * One place where two objects differ. undefined: there is nothing
 */
export interface Difference {
    path: string
    from?: unknown
    to?: unknown
}

export const same = (one: unknown, other: unknown): boolean => {
    if (Object.is(one, other)) return true
    if (typeof one !== 'object' || typeof other !== 'object' || !one || !other || Array.isArray(one) !== Array.isArray(other)) return false
    const keys: string[] = Object.keys(one)
    return keys.length === Object.keys(other).length && keys.every((key: string) => key in other && same((one as Record<string, unknown>)[key], (other as Record<string, unknown>)[key]))
}

const escape = (name: string): string => name.replaceAll('~', '~0').replaceAll('/', '~1')

/**
 * The value at a place, and the operations that make sure that the way there is still the same: a container that somebody put
 * in front would move all the others
 * @returns undefined when the way ends before the last step
 */
function walk(object: unknown, steps: Step[]): { path: string, guards: PatchOperation[], value: unknown, exists: boolean, parent: unknown } | undefined {
    let value: unknown = object
    let parent: unknown
    let path: string = ''
    let exists: boolean = true
    const guards: PatchOperation[] = []
    for (const step of steps) {
        if (!exists || typeof value !== 'object' || value === null) return undefined
        parent = value
        if (typeof step === 'string') {
            exists = Object.hasOwn(value, step)
            value = (value as Record<string, unknown>)[step]
            path += `/${escape(step)}`
            continue
        }
        const index: number = Array.isArray(value) ? (value as { name?: string }[]).findIndex((item) => item.name === step.named) : -1
        if (index < 0) return undefined
        value = (value as unknown[])[index]
        path += `/${index}`
        guards.push({op: 'test', path: `${path}/name`, value: step.named})
    }
    return {path, guards, value, exists, parent}
}

/**
 * The value at a place of an object
 */
export function valueAt(object: unknown, steps: Step[]): unknown {
    return walk(object, steps)?.value
}

/**
 * Put a value at a place: a test of the way and of the old value, then the change. undefined takes it away
 * @returns nothing when it is there already
 * @throws when the way to it does not exist
 */
export function put(object: KubeObject, steps: Step[], next: unknown): PatchOperation[] {
    const found = walk(object, steps)
    if (!found) throw new Error(`There is no ${steps.map((step: Step) => typeof step === 'string' ? step : step.named).join('.')}`)
    const {path, guards, value, exists} = found
    if (exists ? same(value, next) : next === undefined) return []
    if (!exists) return [...guards, {op: 'add', path, value: next}]
    return [...guards, {op: 'test', path, value}, next === undefined ? {op: 'remove', path} : {op: 'replace', path, value: next}]
}

/**
 * One place that shall be changed, with what was there when the person looked at it. undefined: nothing
 */
export interface Change {
    steps: Step[]
    from: unknown
    to: unknown
}

/**
 * What belongs together is changed as one: the environment of a container, its resources, a probe
 */
const isWhole = (steps: Step[]): boolean => {
    const [list, item] = steps.slice(-3)
    return (list === 'containers' || list === 'initContainers') && typeof item === 'object'
}

/**
 * The places to change so that one object becomes another. The items of a list are changed one by one as long as they are the
 * same, by their names, and in the same order; otherwise the list is changed as a whole
 */
export function changesBetween(from: unknown, to: unknown, steps: Step[] = []): Change[] {
    if (same(from, to)) return []
    if (typeof from !== 'object' || typeof to !== 'object' || !from || !to || Array.isArray(from) !== Array.isArray(to) || isWhole(steps)) return [{steps, from, to}]
    if (Array.isArray(from) && Array.isArray(to)) {
        const namesOf = (list: unknown[]): string => JSON.stringify(list.map((item: unknown) => (item as { name: string }).name))
        if (!named(from) || !named(to) || namesOf(from) !== namesOf(to)) return [{steps, from, to}]
        return from.flatMap((item: { name: string }, i: number) => changesBetween(item, to[i], [...steps, {named: item.name}]))
    }
    const keys: string[] = [...new Set([...Object.keys(from), ...Object.keys(to)])]
    return keys.flatMap((key: string) => changesBetween((from as Record<string, unknown>)[key], (to as Record<string, unknown>)[key], [...steps, key]))
}

/**
 * The patch that makes the changes in an object as it is now
 * @param conflict is called for a place where something else stands than the person has seen
 */
export function patchFor(object: KubeObject, changes: readonly Change[], conflict: (from: unknown, found: unknown) => never): PatchOperation[] {
    return changes.flatMap(({steps, from, to}: Change) => {
        const found: unknown = valueAt(object, steps)
        return same(found, from) ? put(object, steps, to) : conflict(from, found)
    })
}

/**
 * What every change raises, whoever made it
 */
const ALWAYS: ReadonlySet<string> = new Set(['status', 'metadata.resourceVersion', 'metadata.generation', 'metadata.managedFields', 'metadata.annotations.deployment.kubernetes.io/revision'])

const named = (list: unknown[]): boolean => list.length > 0 && list.every((item: unknown) => typeof (item as { name?: unknown } | null)?.name === 'string') && new Set(list.map((item: unknown) => (item as { name: string }).name)).size === list.length

/**
 * Where two objects differ. The items of a list are compared by their names where they have some
 * @param skip what always differs is left out
 */
export function differences(from: unknown, to: unknown, skip: boolean = false, path: string = ''): Difference[] {
    if (skip && ALWAYS.has(path) || same(from, to)) return []
    if (typeof from !== 'object' || typeof to !== 'object' || !from || !to || Array.isArray(from) !== Array.isArray(to)) return [{path, from, to}]
    const join = (name: string): string => path ? `${path}.${name}` : name
    if (Array.isArray(from) && Array.isArray(to)) {
        if (!named(from) || !named(to)) return [{path, from, to}]
        const by = (list: unknown[]): Map<string, unknown> => new Map((list as { name: string }[]).map((item) => [item.name, item]))
        const [before, after] = [by(from), by(to)]
        const names: string[] = [...new Set([...before.keys(), ...after.keys()])]
        const found: Difference[] = names.flatMap((name: string) => differences(before.get(name), after.get(name), skip, `${path}[${name}]`))
        //The same items in another order: for containers and their environment that is a change
        return found.length ? found : [{path, from: [...before.keys()].join(', '), to: [...after.keys()].join(', ')}]
    }
    const keys: string[] = [...new Set([...Object.keys(from), ...Object.keys(to)])]
    return keys.flatMap((key: string) => differences((from as Record<string, unknown>)[key], (to as Record<string, unknown>)[key], skip, join(key)))
}
