import {stringify} from 'yaml'
import type {KubeObject} from 'shared/health'
import {OPTIONS} from '../create/pieces.ts'
import type {Kind} from '../data/kinds.ts'

/**
 * A part of the description of a kind, as its definition gives it
 */
interface Schema {
    type?: string
    default?: unknown
    enum?: unknown[]
    minimum?: number
    required?: string[]
    properties?: Record<string, Schema>
    'x-kubernetes-int-or-string'?: boolean
}

interface Version {
    name: string
    schema?: { openAPIV3Schema?: Schema }
}

const DEEP: number = 8

/**
 * What stands where a value is wanted: the one Kubernetes would take by itself, the first that is allowed, or an empty one, which
 * the trial then complains about
 */
function valueOf(schema: Schema, depth: number): unknown {
    if (schema.default !== undefined) return schema.default
    if (schema.enum?.length) return schema.enum[0]
    if (schema.type === 'object' || schema.properties) return requiredOf(schema, depth + 1)
    if (schema.type === 'array') return []
    if (schema.type === 'boolean') return false
    if (schema.type === 'integer' || schema.type === 'number' || schema['x-kubernetes-int-or-string']) return schema.minimum ?? 1
    return ''
}

function requiredOf({required = [], properties = {}}: Schema, depth: number): Record<string, unknown> {
    if (depth > DEEP) return {}
    return Object.fromEntries(required.flatMap((name: string): [string, unknown][] => properties[name] ? [[name, valueOf(properties[name], depth)]] : []))
}

/**
 * What a new object of a kind begins as: what its definition requires, and nothing else. Without the definition there is only its head
 */
export function skeletonOf({group, version, kind}: Pick<Kind, 'group' | 'version' | 'kind'>, definition: KubeObject | undefined): string {
    const schema: Schema | undefined = (definition?.spec?.versions as Version[] | undefined)?.find(({name}: Version) => name === version)?.schema?.openAPIV3Schema
    const spec: Schema | undefined = schema?.properties?.spec
    const {apiVersion, kind: known, metadata, spec: wanted, status, ...others} = schema ? requiredOf(schema, 0) : {}
    void [apiVersion, known, metadata, wanted, status]
    const object: object = {apiVersion: `${group}/${version}`, kind, metadata: {name: ''}, ...others, ...spec || !schema ? {spec: spec ? requiredOf(spec, 1) : {}} : {}}
    return stringify(object, {...OPTIONS, lineWidth: 0})
}

/**
 * The fields a kind has and that are not required, so that one need not look for their names elsewhere
 */
export function optionalOf({version}: Pick<Kind, 'version'>, definition: KubeObject | undefined): string[] {
    const spec: Schema | undefined = (definition?.spec?.versions as Version[] | undefined)?.find(({name}: Version) => name === version)?.schema?.openAPIV3Schema?.properties?.spec
    return Object.keys(spec?.properties ?? {}).filter((name: string) => !spec!.required?.includes(name)).sort()
}
