import {useMemo} from 'react'
import {quantityOf, type KubeObject} from 'shared/health'
import type {ListState} from './list'
import {useList} from './store'

/**
 * What is used of the CPU, in cores, and of the memory, in bytes
 */
export interface Used {
    cpu: number
    memory: number
}

export interface PodUse extends Used {
    containers: Record<string, Used>
}

/**
 * The metrics of k3s are measured anew about this often, in milliseconds
 */
const EVERY: number = 15_000

/**
 * What the pods of a namespace use, by their names. A pod that has just begun has no numbers yet, and without the metrics
 * nobody has: then there is nothing to draw
 */
export function useUsage(namespace: string | undefined): ReadonlyMap<string, PodUse> {
    const state: ListState = useList(namespace ? {path: `/apis/metrics.k8s.io/v1beta1/namespaces/${encodeURIComponent(namespace)}/pods`, every: EVERY, rank: 3} : undefined)
    return useMemo(() => new Map((state.items ?? []).map((item: KubeObject): [string, PodUse] => {
        const all = (item as { containers?: { name: string, usage?: { cpu?: string, memory?: string } }[] }).containers ?? []
        const containers: Record<string, Used> = Object.fromEntries(all.map(({name, usage}) => [name, {cpu: quantityOf(usage?.cpu) ?? 0, memory: quantityOf(usage?.memory) ?? 0}]))
        const sum = (of: keyof Used): number => Object.values(containers).reduce((total: number, each: Used) => total + each[of], 0)
        return [item.metadata.name, {containers, cpu: sum('cpu'), memory: sum('memory')}]
    })), [state.items])
}

/**
 * What the containers of one pod of a template request, or may use at most
 */
export interface Claim {
    sum: number
    /**
     * At least one of them says nothing: the pod may take more
     */
    open: boolean
}

/**
 * @returns undefined when none of them says anything
 */
export function claimOf(template: KubeObject | undefined, which: 'requests' | 'limits', of: keyof Used): Claim | undefined {
    const all = (template?.spec?.containers ?? []) as { resources?: Record<'requests' | 'limits', Record<string, string> | undefined> }[]
    const amounts: number[] = all.flatMap(({resources}) => quantityOf(resources?.[which]?.[of]) ?? [])
    return amounts.length ? {sum: amounts.reduce((total: number, each: number) => total + each, 0), open: amounts.length < all.length} : undefined
}
