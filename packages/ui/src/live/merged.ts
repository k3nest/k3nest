/**
 * A list with one thing in it that has changed. A new operation comes first, as the newest is at the top; a new node last
 */
export function merged<T>(before: T[] | undefined, changed: T, key: (value: T) => string, place: 'first' | 'last'): T[] {
    const all: T[] = before ?? []
    if (all.some((each: T) => key(each) === key(changed))) return all.map((each: T) => key(each) === key(changed) ? changed : each)
    return place === 'first' ? [changed, ...all] : [...all, changed]
}
