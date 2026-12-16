import type {Plan} from 'shared'
import type {Choice} from 'shared/samples'
import {api} from '../api/http'
import type {Sizes} from '../data/model'
import {gibibytesOf} from '../structure/draft'

interface Host {
    cpus: number
    /**
     * MiB
     */
    memoryTotal: number
    /**
     * Bytes
     */
    diskFree: number
    defaults: { cpus: number, memory: number, disk: string }
}

const GIB: number = 2 ** 30

/**
 * k3nest takes twenty at once
 */
const MOST: number = 20

const pathOf = (node: string): string => `/api/nodes/${encodeURIComponent(node)}`

/**
 * What new nodes are like unless somebody says otherwise, and how far the host goes
 */
export async function sizes(): Promise<Sizes> {
    const {cpus: cores, memoryTotal, diskFree, defaults: {cpus, memory, disk}}: Host = await api<Host>('/api/host')
    return {
        //In the steps of the fields: what they show is what is made
        defaults: {count: 1, cpus: Math.min(cpus, cores), memory: Math.ceil(memory / 512) * 512, disk: Math.ceil(gibibytesOf(disk) / 10) * 10},
        //The disks are thin: all of them together may promise more than there is
        most: {count: MOST, cpus: Math.max(cores, 1), memory: Math.max(memory, Math.floor(memoryTotal / 1024) * 1024), disk: Math.max(gibibytesOf(disk), 100, Math.floor(diskFree / GIB / 10) * 10)}
    }
}

export const planRebuild = (node: string): Promise<Plan> => api<Plan>(`${pathOf(node)}/rebuild/plan`)

export const rebuildNode = (node: string, plan: string, allow: string[], confirm: string): Promise<void> => api(`${pathOf(node)}/rebuild`, {method: 'POST', body: {plan, allow, confirm}})

export const planRecovery = (node: string): Promise<Plan> => api<Plan>(`${pathOf(node)}/recover/plan`)

export const recover = (node: string, plan: string, allow: string[], confirm: string): Promise<void> => api(`${pathOf(node)}/recover`, {method: 'POST', body: {plan, allow, confirm}})

export const planDrain = (node: string): Promise<Plan> => api<Plan>(`${pathOf(node)}/drain/plan`)

export const drainNode = (node: string, plan: string, allow: string[], confirm: string): Promise<void> => api(`${pathOf(node)}/drain`, {method: 'POST', body: {plan, allow, confirm}})

export const startNode = (node: string): Promise<void> => api(`${pathOf(node)}/power`, {method: 'POST', body: {action: 'start'}})

export const decide = (operation: string, choice: Choice): Promise<void> => api(`/api/operations/${encodeURIComponent(operation)}/decide`, {method: 'POST', body: {choice}})

export const operationLog = (operation: string, after: number): Promise<{ text: string, size: number }> => api(`/api/operations/${encodeURIComponent(operation)}/log?after=${after}`, {polling: after > 0})
