import type {KubeObject} from 'shared/health'
import {stringify} from 'yaml'

/**
 * How much an AI is given at once, in characters. More would only fill what it can keep in mind
 */
export const MOST: number = 60000

/**
 * Cut a text that is too long, and say so
 * @param text
 * @param hint how to get less
 * @param end whether its end counts, as with a log
 */
export function clipped(text: string, hint: string, end: boolean = false): string {
    if (text.length <= MOST) return text
    return end ? `[${text.length - MOST} characters before this are left out: ${hint}]\n${text.slice(-MOST)}` : `${text.slice(0, MOST)}\n[${text.length - MOST} more characters are left out: ${hint}]`
}

const APPLIED: string = 'kubectl.kubernetes.io/last-applied-configuration'

/**
 * An object without what only fills the page, and without the values of a Secret: those are for nobody who sends them on to somebody else
 * @param object
 */
export function shown(object: KubeObject): KubeObject {
    const {managedFields: _managed, ...metadata} = object.metadata as KubeObject['metadata'] & { managedFields?: unknown }
    const {[APPLIED]: applied, ...annotations} = metadata.annotations ?? {}
    const plain: KubeObject = {...object, metadata: {...metadata, ...metadata.annotations ? {annotations: annotations} : {}}}
    void applied
    if (object.kind !== 'Secret') return plain
    //Other annotations may hold a value as well
    const {annotations: _all, ...named} = plain.metadata
    const hidden = (values: unknown, size: (value: string) => number): Record<string, string> => Object.fromEntries(Object.entries((values ?? {}) as Record<string, string>).map(([key, value]): [string, string] => [key, `<hidden, ${size(String(value))} bytes>`]))
    return {
        ...plain, metadata: named, ...object.data ? {data: hidden(object.data, (value: string): number => Buffer.from(value, 'base64').length)} : {}, ...object.stringData ? {stringData: hidden(object.stringData, (value: string): number => Buffer.byteLength(value))} : {}
    }
}

/**
 * YAML as Kubernetes reads it
 */
export const yamlOf = (value: unknown): string => stringify(value, {version: '1.1', lineWidth: 0, aliasDuplicateObjects: false})

/**
 * What Kubernetes answers to who wants a list as kubectl prints it
 */
export interface KubeTable {
    kind: 'Table'
    metadata?: { continue?: string, remainingItemCount?: number }
    columnDefinitions: { name: string, priority?: number }[]
    rows?: { cells: unknown[], object?: { metadata?: { namespace?: string } } }[]
}

/**
 * A table as kubectl prints it
 * @param table
 * @param named whether its rows are of many namespaces
 */
export function textOfTable({columnDefinitions, rows = [], metadata}: KubeTable, named: boolean): string {
    if (!rows.length) return 'Nothing found.'
    const shown: number[] = columnDefinitions.flatMap(({priority}, i: number): number[] => priority ? [] : [i])
    const lines: string[][] = [
        [...named ? ['NAMESPACE'] : [], ...shown.map((i: number): string => columnDefinitions[i].name.toUpperCase())],
        ...rows.map(({cells, object}): string[] => [...named ? [object?.metadata?.namespace ?? ''] : [], ...shown.map((i: number): string => String(cells[i] ?? ''))])
    ]
    const widths: number[] = lines[0].map((_: string, i: number): number => Math.max(...lines.map((line: string[]): number => line[i].length)))
    const text: string = lines.map((line: string[]): string => line.map((cell: string, i: number): string => i === line.length - 1 ? cell : cell.padEnd(widths[i])).join('   ')).join('\n')
    return metadata?.continue ? `${text}\n[There are more${metadata.remainingItemCount ? `, about ${metadata.remainingItemCount}` : ''}: narrow it with a namespace or a selector, or raise the limit]` : text
}
