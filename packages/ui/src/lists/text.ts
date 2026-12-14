import type {KubeObject} from 'shared/health'
import {parseAllDocuments, stringify, type Document} from 'yaml'
import {OPTIONS} from '../create/pieces.ts'

/**
 * The order in which everybody writes and reads an object. The rest comes after it as it is
 */
const FIRST: readonly string[] = ['apiVersion', 'kind', 'metadata', 'type', 'spec', 'data', 'stringData', 'rules', 'status']

/**
 * An object as YAML, in which what Kubernetes would read as something else has quotes: the text yes is true without them
 * @param managed with who has written which field
 */
export function textOf(object: KubeObject, managed: boolean): string {
    const {managedFields, ...metadata} = object.metadata as KubeObject['metadata'] & { managedFields?: unknown }
    const whole: Record<string, unknown> = {...object, metadata: managed && managedFields ? {...metadata, managedFields} : metadata}
    const rank = (key: string): number => FIRST.includes(key) ? FIRST.indexOf(key) : FIRST.length - 1.5
    return stringify(Object.fromEntries(Object.entries(whole).sort(([one], [other]) => rank(one) - rank(other))), {...OPTIONS, lineWidth: 0, aliasDuplicateObjects: false})
}

/**
 * An object as a person gets it to edit: without what only the cluster writes
 */
export function editable(object: KubeObject): string {
    const {status, ...rest} = object
    void status
    return textOf(rest as KubeObject, false)
}

export type Fault = { what: 'syntax', line?: number, text: string } | { what: 'other' | 'identity' }

const identity = ({apiVersion, kind, metadata}: KubeObject): string => JSON.stringify([apiVersion, kind, metadata?.name, metadata?.namespace])

/**
 * The object in a text that a person has edited, read as Kubernetes would
 * @param text
 * @param base the object it was made of: it has to stay the same one
 */
export function editedOf(text: string, base: KubeObject): { object: KubeObject } | { fault: Fault } {
    const documents = parseAllDocuments(text, OPTIONS) as Document[]
    const whole: Document[] = (Array.isArray(documents) ? documents : []).filter((document: Document) => document.errors.length || document.contents !== null && document.toJS() !== null)
    const error = whole.flatMap((document: Document) => document.errors)[0]
    if (error) return {fault: {what: 'syntax', line: error.linePos?.[0].line, text: error.message.split('\n')[0].replace(/ at line \d+, column \d+:?$/, '')}}
    const object: unknown = whole.length === 1 ? whole[0].toJS() : undefined
    if (typeof object !== 'object' || !object || Array.isArray(object) || typeof (object as Partial<KubeObject>).metadata !== 'object') return {fault: {what: 'other'}}
    const next = object as KubeObject
    if (identity(next) !== identity(base)) return {fault: {what: 'identity'}}
    const {managedFields} = base.metadata as { managedFields?: unknown }
    const {status, ...rest} = next
    void status
    return {object: {...rest, metadata: {...next.metadata, ...managedFields ? {managedFields} : {}}} as KubeObject}
}
