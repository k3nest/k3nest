import {parseAllDocuments} from 'yaml'
import {OPTIONS} from '../create/pieces.ts'

export interface Resource {
    apiVersion: string
    kind: string
    name: string
    namespace?: string
}

/**
 * The objects a chart makes, as far as its manifests can be read, sorted by kind and name
 */
export function resourcesIn(manifest: string): Resource[] {
    const all: Resource[] = parseAllDocuments(manifest, OPTIONS).flatMap((document): Resource[] => {
        const value = (document as { toJS?: () => unknown }).toJS?.() as { apiVersion?: string, kind?: string, metadata?: { name?: string, namespace?: string } } | null | undefined
        if (!value || typeof value !== 'object' || !value.kind || !value.metadata?.name) return []
        return [{apiVersion: value.apiVersion ?? '', kind: value.kind, name: value.metadata.name, ...value.metadata.namespace ? {namespace: value.metadata.namespace} : {}}]
    })
    return all.sort((one: Resource, other: Resource) => one.kind.localeCompare(other.kind) || one.name.localeCompare(other.name))
}

/**
 * Whether what somebody has typed is what helm takes as values: nothing, or names with values
 */
export function wrongValues(text: string): string | undefined {
    const [first, second] = parseAllDocuments(text, OPTIONS) as { errors: { message: string }[], toJS: () => unknown }[]
    if (second) return 'several'
    if (!first) return undefined
    if (first.errors.length) return first.errors[0].message.split('\n')[0]
    const value: unknown = first.toJS()
    return value === null || value === undefined || typeof value === 'object' && !Array.isArray(value) ? undefined : 'kind'
}
