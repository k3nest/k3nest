import type {KubeObject, Mark} from './types.js'
import {byName} from './kube.js'

/**
 * One address behind a Service: mostly a pod
 */
export interface EndpointView {
    address: string
    /**
     * Whether requests go there
     */
    ready: boolean
    node?: string
    pod?: string
}

/**
 * What is behind a Service, as Kubernetes itself has found it: the EndpointSlices say where requests go, whatever the labels are
 */
export interface EndpointsView {
    all: EndpointView[]
    ready: number
    mark: Mark
}

interface Endpoint {
    addresses?: string[]
    conditions?: { ready?: boolean, serving?: boolean, terminating?: boolean }
    nodeName?: string
    targetRef?: { kind?: string, name?: string }
}

/**
 * @param slices those of one Service. An address with both kinds of IP is in two of them, and is one all the same
 */
export function endpointsView(slices: readonly KubeObject[]): EndpointsView {
    const found: Map<string, EndpointView> = new Map()
    for (const {endpoints = []} of slices as readonly (KubeObject & { endpoints?: Endpoint[] | null })[]) for (const {addresses = [], conditions, nodeName, targetRef} of endpoints ?? []) {
        //Nobody is sent to one that is going
        if (conditions?.terminating) continue
        const pod: string | undefined = targetRef?.kind === 'Pod' ? targetRef.name : undefined
        const key: string = pod ?? addresses[0] ?? ''
        //Without a word it counts as ready
        if (key && !found.has(key)) found.set(key, {address: addresses[0] ?? '', ready: conditions?.ready !== false, ...(nodeName ? {node: nodeName} : {}), ...(pod ? {pod: pod} : {})})
    }
    const all: EndpointView[] = [...found.values()].sort((one: EndpointView, other: EndpointView): number => Number(one.ready) - Number(other.ready) || byName(one.pod ?? one.address, other.pod ?? other.address))
    const ready: number = all.filter((one: EndpointView): boolean => one.ready).length
    return {all: all, ready: ready, mark: !ready ? 'failed' : ready < all.length ? 'warning' : 'ok'}
}
