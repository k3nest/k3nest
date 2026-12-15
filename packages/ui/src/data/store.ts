import {useEffect, useMemo, useRef, useState, useSyncExternalStore} from 'react'
import type {NodeView, Operation} from 'shared'
import type {Permission} from 'shared/access'
import type {Attention, Grouping, Layout, NamespaceOverview} from 'shared/health'
import {isOver, saidOf, stateOf, type NodeState} from '../nodes/state'
import type {Followed, ListSpec, ListState} from './list'
import {unreachable} from './unreachable'
import type {Doing, Snapshot, Source, Trouble} from './model'

let source: Source = unreachable

/**
 * Before anything is drawn: the source of the demonstration, or the one that talks to the supervisor
 */
export function setSource(next: Source): void {
    source = next
}

/**
 * The source, to give it orders
 */
export function orders(): Source {
    return source
}

const subscribe = (listener: () => void): (() => void) => source.subscribe(listener)

/**
 * A part of what every page may show. read has to give the same object as long as nothing changed in it
 */
export function useSnapshot<T>(read: (snapshot: Snapshot) => T): T {
    return useSyncExternalStore(subscribe, () => read(source.snapshot()), () => read(unreachable.snapshot()))
}

/**
 * The namespace that the page is about: it is loaded, and followed for as long as the page is open
 */
export function useNamespace(name: string, grouping?: Grouping): NamespaceOverview | undefined | null {
    useWanted(name ? `namespace:${name}` : undefined)
    return useKnown(name, grouping)
}

/**
 * What is known of a namespace without asking for more: for what stands beside the page
 */
export function useKnown(name: string, grouping?: Grouping): NamespaceOverview | undefined | null {
    return useSyncExternalStore(subscribe, () => source.namespace(name, grouping), () => undefined)
}

/**
 * The layers of a namespace, also of one that is not open
 */
export function useLayout(namespace: string): Layout {
    return useSyncExternalStore(subscribe, () => source.layout(namespace), () => unreachable.layout(''))
}

/**
 * Keep something loaded while a component is there
 */
export function useWanted(what: 'nodes' | 'all' | `namespace:${string}` | undefined): void {
    useEffect(() => {
        if (!what) return
        return source.open(what === 'nodes' || what === 'all' ? what : {namespace: what.slice('namespace:'.length)})
    }, [what])
}

/**
 * What could not be loaded, and why
 */
export function useTrouble(namespace?: string): Trouble {
    return useSyncExternalStore(subscribe, () => source.trouble(namespace), () => unreachable.trouble())
}

const nodesOf = (snapshot: Snapshot): NodeView[] => snapshot.nodes
const operationsOf = (snapshot: Snapshot): Operation[] => snapshot.operations

export function useNodes(): NodeView[] {
    return useSnapshot(nodesOf)
}

const RANK: Record<Operation['state'], number> = {waiting: 0, interrupted: 1, failed: 1, running: 2, cancelling: 2, queued: 3, succeeded: 4, cancelled: 5}

/**
 * The operations, the one that needs a person most first
 */
export function useOperations(): Operation[] {
    const all: Operation[] = useSnapshot(operationsOf)
    return useMemo(() => all.toSorted((one: Operation, other: Operation) => RANK[one.state] - RANK[other.state] || other.createdAt.localeCompare(one.createdAt)), [all])
}

/**
 * The first value that is not undefined, kept: for what is chosen when a page opens and must not change while it is open
 */
export function useFirst<T>(value: T | undefined): T | undefined {
    const first = useRef<T | undefined>(undefined)
    if (first.current === undefined && value !== undefined) first.current = value
    return first.current
}

/**
 * Whether an order would arrive. Without the API nothing of the cluster can be changed, without k3nest nothing at all
 */
export function useReachable(what: 'cluster' | 'nodes'): boolean {
    const state: string = useSnapshot(linkStateOf)
    return state === 'up' || what === 'nodes' && state === 'api'
}

const linkStateOf = (snapshot: Snapshot): string => snapshot.link.state

const attentionOf = (snapshot: Snapshot): Attention[] | undefined => snapshot.cluster?.attention

/**
 * How each node is, from everybody who knows something of it: the supervisor, its operations, the cluster
 */
export function useNodeStates(): Map<string, NodeState> {
    const nodes: NodeView[] = useNodes()
    const operations: Operation[] = useOperations()
    const attention: Attention[] | undefined = useSnapshot(attentionOf)
    return useMemo(() => {
        const said: Map<string, Attention> = saidOf(attention)
        return new Map(nodes.map((node: NodeView) => {
            const operation: Operation | undefined = operations.find((each: Operation) => each.id === node.operation)
            return [node.name, stateOf(node, operation && isOver(operation) ? undefined : operation, said.get(node.name))]
        }))
    }, [nodes, operations, attention])
}

const rightsOf = (snapshot: Snapshot): Record<string, boolean> => snapshot.rights

/**
 * Whether this person may change the workloads of some namespaces: undefined until it is known. What somebody may never do
 * is not drawn
 */
export function useMay(...namespaces: (string | undefined)[]): (namespace: string | undefined) => boolean | undefined {
    const rights: Record<string, boolean> = useSnapshot(rightsOf)
    const all: string = [...new Set(namespaces)].sort().join(' ')
    useEffect(() => {
        for (const namespace of all.split(' ')) if (namespace) source.askRight(namespace)
    }, [all])
    return (namespace: string | undefined) => namespace ? rights[namespace] : undefined
}

/**
 * Whether this person may do something in a namespace. Until that is known: no
 * @param namespace nothing is asked without one; * for what belongs to none
 */
export const useRight = (namespace: string, what: Doing): boolean => useAnswer(namespace, what) === true

/**
 * The same, with undefined until it is known: for a page that would say no in the meantime
 */
export function useAnswer(namespace: string, what: Doing): boolean | undefined {
    const rights: Record<string, boolean> = useSnapshot(rightsOf)
    useEffect(() => {
        if (namespace) source.askRight(namespace, what)
    }, [namespace, what])
    return rights[`${namespace}/${what}`]
}

/**
 * A list that is followed while a component is there. What changes within 300 ms is drawn together
 */
export function useList(spec: ListSpec | undefined): ListState {
    const key: string | undefined = spec && JSON.stringify([spec.path, spec.labelSelector, spec.fieldSelector, spec.table])
    const [state, setState] = useState<{ key: string | undefined, state: ListState }>({key, state: NOT_YET})
    useEffect(() => {
        if (!spec) return
        const list: Followed = source.list(spec)
        let timer: ReturnType<typeof setTimeout> | undefined
        let filled: boolean = false
        const show = (): void => {
            timer = undefined
            filled = !!list.state.items
            setState({key, state: list.state})
        }
        show()
        const stop: () => void = list.subscribe(() => {
            timer ??= setTimeout(show, filled ? 300 : 20)
        })
        const release: () => void = list.hold()
        return () => {
            clearTimeout(timer)
            stop()
            release()
        }
        // The key says everything that is asked for
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key])
    return state.key === key ? state.state : NOT_YET
}

const NOT_YET: ListState = {}

/**
 * The overviews of several namespaces, for the lists of everything. undefined until there is one for each
 */
export function useOverviews(names: { name: string }[] | undefined): NamespaceOverview[] | undefined {
    const version: number = useSyncExternalStore(subscribe, () => source.version(), () => 0)
    const before = useRef<NamespaceOverview[] | undefined>(undefined)
    return useMemo(() => {
        const all = names?.map(({name}) => source.namespace(name, 'kind'))
        if (!all || all.includes(undefined)) return before.current
        const found: NamespaceOverview[] = all.filter((one) => !!one)
        //What is the same stays the same: thousands of lines hang on it
        if (before.current?.length !== found.length || found.some((one: NamespaceOverview, i: number) => one !== before.current![i])) before.current = found
        return before.current
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [names, version])
}

const mayOf = (snapshot: Snapshot): readonly Permission[] => snapshot.may

/**
 * Whether this person may do something with k3nest itself. What a role can never do is not drawn
 */
export function usePermission(permission: Permission): boolean {
    return useSnapshot(mayOf).includes(permission)
}

/**
 * Whether nodes can be added from here
 */
export function useCanAdd(): boolean {
    const some: boolean = useNodes().length > 0
    return usePermission('nodes.add') && some
}
