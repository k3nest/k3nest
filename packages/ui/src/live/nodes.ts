import type {NodeView, Plan} from 'shared'
import type {Choice} from 'shared/samples'
import {api} from '../api/http'
import type {NewNodes, Sizes, Taking} from '../data/model'
import {nodeViews} from './line'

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
}

const GIB: number = 2 ** 30

/**
 * k3nest takes twenty at once
 */
const MOST: number = 20

const sizeOf = (disk: string): number => {
    const [, value, unit] = /^(\d+)([MGT])/.exec(disk) ?? ['', '20', 'G']
    return Math.round(Number(value) * {M: 1 / 1024, G: 1, T: 1024}[unit as 'M' | 'G' | 'T'])
}

const order = ({count, cpus, memory, disk}: NewNodes): object => ({count, cpus, memory, disk: `${disk}G`})

const pathOf = (node: string): string => `/api/nodes/${encodeURIComponent(node)}`

/**
 * New nodes are like the last one that was made, unless somebody says otherwise
 */
export async function sizes(): Promise<Sizes> {
    const host: Host = await api<Host>('/api/host')
    const like = (nodeViews.get() ?? []).findLast(({machine}: NodeView) => machine)?.machine
    const [cpus, memory, disk] = [like?.cpus ?? 2, like?.memory ?? 2048, sizeOf(like?.disk ?? '20G')]
    return {
        defaults: {count: 1, cpus: Math.min(cpus, host.cpus), memory, disk},
        //The disks are thin: all of them together may promise more than there is
        most: {count: MOST, cpus: Math.max(host.cpus, 1), memory: Math.max(memory, Math.floor(host.memoryTotal / 1024) * 1024), disk: Math.max(disk, 100, Math.floor(host.diskFree / GIB / 10) * 10)}
    }
}

export const planAddition = (wanted: NewNodes, signal?: AbortSignal): Promise<Plan> => api<Plan>('/api/nodes/plan', {method: 'POST', body: order(wanted), ...signal ? {signal} : {}})

export const addNodes = (wanted: NewNodes, plan: string): Promise<void> => api('/api/nodes', {method: 'POST', body: {...order(wanted), plan}})

export const planTaking = (node: string, kind: Taking): Promise<Plan> => api<Plan>(`${pathOf(node)}/plan?for=${kind === 'node.remove' ? 'remove' : 'rebuild'}`)

export function takeNode(node: string, plan: Plan, allow: string[], confirm: string): Promise<void> {
    const body: object = {plan: plan.hash, allow, confirm}
    return plan.kind === 'node.remove' ? api(pathOf(node), {method: 'DELETE', body}) : api(`${pathOf(node)}/rebuild`, {method: 'POST', body})
}

export const startNode = (node: string): Promise<void> => api(`${pathOf(node)}/power`, {method: 'POST', body: {action: 'start'}})

export const decide = (operation: string, choice: Choice): Promise<void> => api(`/api/operations/${encodeURIComponent(operation)}/decide`, {method: 'POST', body: {choice}})

export const operationLog = (operation: string, after: number): Promise<{ text: string, size: number }> => api(`/api/operations/${encodeURIComponent(operation)}/log?after=${after}`, {polling: after > 0})
