/**
 * next, but with the parts that are equal to before taken from before: what did not change is not drawn again. For plain data
 */
export function share<T>(before: unknown, next: T): T {
    if (Object.is(before, next)) return next
    if (typeof before !== 'object' || typeof next !== 'object' || !before || !next || Array.isArray(before) !== Array.isArray(next)) return next
    const old = before as Record<string, unknown>
    const fresh = next as Record<string, unknown>
    const keys: string[] = Object.keys(fresh)
    let same: boolean = keys.length === Object.keys(old).length
    const result = (Array.isArray(next) ? [] : {}) as Record<string, unknown>
    for (const key of keys) {
        result[key] = share(old[key], fresh[key])
        if (!Object.is(result[key], old[key]) || !(key in old)) same = false
    }
    return (same ? before : result) as T
}
