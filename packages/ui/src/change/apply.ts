import type {KubeObject} from 'shared/health'
import type {Patch} from './orders'
import type {PatchOperation} from './patch'

function merge(target: unknown, patch: unknown): unknown {
    if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) return patch
    const result: Record<string, unknown> = {...(target && typeof target === 'object' && !Array.isArray(target) ? target as object : {})}
    for (const [name, value] of Object.entries(patch)) {
        if (value === null) delete result[name]
        else result[name] = merge(result[name], value)
    }
    return result
}

/**
 * What an object is after a patch. The API does this itself: it is for the demonstration and the tests
 * @throws when a test fails, or a place is not there
 */
export function applied(object: KubeObject, patch: Patch): KubeObject {
    if (patch.type === 'application/merge-patch+json') return merge(object, patch.body) as KubeObject
    const result: KubeObject = structuredClone(object)
    for (const {op, path, value} of patch.body as PatchOperation[]) {
        const names: string[] = path.split('/').slice(1).map((name: string) => name.replaceAll('~1', '/').replaceAll('~0', '~'))
        const last: string = names.pop()!
        const parent = names.reduce((at: unknown, name: string) => (at as Record<string, unknown> | undefined)?.[name], result as unknown) as Record<string, unknown> | undefined
        if (!parent || typeof parent !== 'object' || op !== 'add' && !(last in parent)) throw new Error(`There is nothing at ${path}`)
        if (op === 'test') {
            if (JSON.stringify(parent[last]) !== JSON.stringify(value)) throw new Error(`The test of ${path} failed`)
        } else if (op === 'remove') delete parent[last]
        else if (op === 'add' && Array.isArray(parent)) parent.splice(Number(last), 0, value)
        else parent[last] = structuredClone(value)
    }
    return result
}
