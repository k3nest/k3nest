import type {KubeObject} from 'shared/health'
import {LineCounter, parseAllDocuments, type Document} from 'yaml'

/**
 * One object that shall be made, as it is sent
 */
export interface Piece {
    apiVersion: string
    kind: string
    /**
     * Or the beginning of it, when Kubernetes finds the rest
     */
    name: string
    /**
     * Where it says it belongs. Without one it goes where the person is
     */
    namespace?: string
    /**
     * Where it begins in the text
     */
    line?: number
    body: string
    type: 'application/json' | 'application/yaml'
    object: KubeObject
}

/**
 * Why a part of a text is no object
 */
export interface Fault {
    line?: number
    what: 'syntax' | 'noKind' | 'noName' | 'empty' | 'large' | 'unread'
    text?: string
}

/**
 * Kubernetes reads YAML as it was before 2009: 0644 is a number with the base 8, and yes is true. What it does not know of
 * those days is left out here as well: 12:30:45 is no number, and a date stays a text
 */
export const OPTIONS = {version: '1.1', customTags: (tags: unknown[]) => (tags as { tag?: string, format?: string }[]).filter(({tag, format}) => format !== 'TIME' && tag !== 'tag:yaml.org,2002:timestamp')} as object

function pieceOf(object: unknown, line: number | undefined, text: string | undefined): Piece | Fault {
    const {apiVersion, kind, metadata} = (object ?? {}) as Partial<KubeObject> & { apiVersion?: unknown, kind?: unknown }
    if (typeof apiVersion !== 'string' || typeof kind !== 'string' || !apiVersion || !kind) return {line, what: 'noKind'}
    const {name, generateName, namespace} = (metadata ?? {}) as { name?: unknown, generateName?: unknown, namespace?: unknown }
    const called: unknown = name ?? generateName
    if (typeof called !== 'string' || !called) return {line, what: 'noName', text: kind}
    return {
        apiVersion, kind, name: name === undefined ? `${called}*` : called, ...typeof namespace === 'string' && namespace ? {namespace} : {}, ...line === undefined ? {} : {line},
        ...text === undefined ? {body: JSON.stringify(object), type: 'application/json'} : {body: text, type: 'application/yaml'}, object: object as KubeObject
    }
}

function homeless(object: unknown): unknown {
    const {metadata, ...rest} = (object ?? {}) as Partial<KubeObject>
    if (!metadata || typeof metadata !== 'object') return object
    const {namespace, ...left} = metadata
    void namespace
    return {...rest, metadata: left}
}

/**
 * The namespaces that objects say they belong to
 */
export const namespacesIn = (pieces: readonly Piece[]): string[] => [...new Set(pieces.flatMap(({namespace}: Piece) => namespace ?? []))].sort()

/**
 * The objects in a text, each with its own part of it. That part is sent as it was typed, and Kubernetes reads it: here it is
 * read only to know what it is. The objects of a List are sent one by one
 * @param text
 * @param moved whether the namespaces it names are left out, so that everything goes where the person says. The namespaces
 * themselves are left out then, too
 */
export function piecesOf(text: string, moved: boolean = false): { pieces: Piece[], faults: Fault[] } {
    const counter: LineCounter = new LineCounter()
    const documents = parseAllDocuments(text, {...OPTIONS, lineCounter: counter}) as Document[]
    const found: (Piece | Fault)[] = (Array.isArray(documents) ? documents : []).flatMap((document: Document): (Piece | Fault)[] => {
        const [error] = document.errors
        if (error) return [{line: error.linePos?.[0].line, what: 'syntax', text: error.message.split('\n')[0].replace(/ at line \d+, column \d+:?$/, '')}]
        const [start, , end] = document.range ?? [0, 0, text.length]
        //A comment above belongs to the object, and does not say where it begins
        const line: number = counter.linePos((document.contents as { range?: [number, number, number] } | null)?.range?.[0] ?? start).line
        let object: unknown
        try {
            object = document.toJS()
        } catch (failure) {
            return [{line, what: 'syntax', text: (failure as Error).message}]
        }
        //Between two marks there may be nothing, or only a comment
        if (object === null || object === undefined) return []
        const {kind, items} = (object ?? {}) as { kind?: unknown, items?: unknown }
        if (typeof kind === 'string' && kind.endsWith('List') && Array.isArray(items)) return items.map((item: unknown) => pieceOf(moved ? homeless(item) : item, line, undefined))
        if (moved && (object as KubeObject).metadata?.namespace !== undefined) {
            //Only this line goes: everything else stays as it was typed, also what YAML reads in its own way
            document.deleteIn(['metadata', 'namespace'])
            return [pieceOf(homeless(object), line, document.toString({lineWidth: 0}))]
        }
        return [pieceOf(object, line, text.slice(start, end))]
    })
    const pieces: Piece[] = found.filter((one): one is Piece => 'body' in one && !(moved && one.kind === 'Namespace'))
    const faults: Fault[] = found.filter((one): one is Fault => 'what' in one)
    return {pieces, faults: faults.length || pieces.length ? faults : [{what: 'empty'}]}
}

/**
 * An object that was put together here
 */
export const pieceFrom = (object: KubeObject): Piece => pieceOf(object, undefined, undefined) as Piece

const RANK: Record<string, number> = {Namespace: 0, CustomResourceDefinition: 1}

/**
 * In the order in which they can be made: what others need to be there comes first, the rest as it was written
 */
export function inOrder(pieces: readonly Piece[]): Piece[] {
    return pieces.toSorted((one: Piece, other: Piece) => (RANK[one.kind] ?? 2) - (RANK[other.kind] ?? 2))
}

/**
 * Whether an object can only be made after another one of the same order: its namespace, or its kind
 */
export function waitsFor(piece: Piece, namespace: string | undefined, others: readonly Piece[]): boolean {
    return others.some((other: Piece) => {
        if (other.kind === 'Namespace') return other.name === namespace && piece !== other
        if (other.kind !== 'CustomResourceDefinition') return false
        const {group, names} = (other.object.spec ?? {}) as { group?: string, names?: { kind?: string } }
        return names?.kind === piece.kind && piece.apiVersion.split('/')[0] === group
    })
}
