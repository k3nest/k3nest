/**
 * What a list is narrowed down by. Both go to the API as they were typed: it alone knows which fields a kind has for this, and says
 * so
 */
export interface Selecting {
    labelSelector?: string
    fieldSelector?: string
}

/**
 * Another condition for the fields that has to hold as well
 */
export const andField = (...terms: (string | undefined)[]): { fieldSelector?: string } => {
    const all: string[] = terms.filter((term: string | undefined): term is string => !!term)
    return all.length ? {fieldSelector: all.join(',')} : {}
}

/**
 * A label as a selector asks for it
 */
export const termOf = (key: string, value: string): string => `${key}=${value}`

/**
 * The same where there is little room: the domain before a key is the same for many, and what follows it says what the label is
 */
export const shortOf = (key: string, value: string): string => `${key.includes('/') ? `…/${key.slice(key.indexOf('/') + 1)}` : key}${value ? `=${value}` : ''}`

/**
 * A selector that asks for this label as well
 */
export function withLabel(selector: string | undefined, key: string, value: string): string {
    const term: string = termOf(key, value)
    const before: string = selector?.trim() ?? ''
    //A comma may also stand between the values of "in (a, b)": what is cut in two there is never equal to a whole term
    return !before ? term : before.split(',').some((each: string) => each.trim() === term) ? before : `${before},${term}`
}

/**
 * What Kubernetes writes by itself says least to a reader
 */
const MADE: RegExp = /^(pod-template-hash|controller-revision-hash|pod-template-generation|controller-uid|job-name|statefulset\.kubernetes\.io\/pod-name|apps\.kubernetes\.io\/pod-index|batch\.kubernetes\.io\/.*)$/

/**
 * The labels in the order in which they are shown, as there is room for a few only
 */
export function labelsInOrder(labels: Readonly<Record<string, string>> | undefined): [key: string, value: string][] {
    const all: [string, string][] = Object.entries(labels ?? {})
    return [...all.filter(([key]) => !MADE.test(key)), ...all.filter(([key]) => MADE.test(key))]
}

/**
 * A cell of a table of the API. A column of a kind somebody added may be a list, which comes as JSON
 */
export function cellText(cell: unknown): string {
    if (cell === null || cell === undefined) return ''
    const text: string = String(cell)
    if (!/^\[.*\]$/.test(text)) return text
    try {
        const all: unknown = JSON.parse(text)
        return Array.isArray(all) && all.every((each: unknown) => typeof each !== 'object') ? all.join(', ') : text
    } catch {
        return text
    }
}
