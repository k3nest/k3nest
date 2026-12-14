import type {KubeObject} from 'shared/health'
import {orders, useRight} from '../data/store'

/**
 * A container one can open a terminal in
 */
export interface Shell {
    pod: string
    container: string
}

interface Status {
    name: string
    state?: { running?: object }
}

/**
 * The containers of a pod that run, in the order of its template: those that stay beside the others come after them
 */
export function running(pod: KubeObject | undefined): string[] {
    const {containerStatuses = [], initContainerStatuses = []} = (pod?.status ?? {}) as { containerStatuses?: Status[], initContainerStatuses?: Status[] }
    const there: ReadonlySet<string> = new Set([...containerStatuses, ...initContainerStatuses].filter(({state}: Status) => state?.running).map(({name}: Status) => name))
    return [...pod?.spec?.containers ?? [], ...pod?.spec?.initContainers ?? []].map(({name}: { name: string }) => name).filter((name: string) => there.has(name))
}

/**
 * Whether there are terminals for this person in a namespace
 */
export function useTerminals(namespace: string): boolean {
    return useRight(namespace, 'exec') && !!orders().terminals
}

/**
 * As it stands in the address: <pod>/<container>
 */
export function shellOf(text: string | undefined): Shell | undefined {
    const [pod, container] = text?.split('/') ?? []
    return pod && container ? {pod, container} : undefined
}
