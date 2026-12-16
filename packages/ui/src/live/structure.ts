import type {ClusterRanges, StructurePlan} from 'shared'
import {api} from '../api/http'
import type {StructureApi} from '../structure/api'

/**
 * Machines of somebody are entered and read over SSH for a plan: that takes its time
 */
const PATIENT: number = 120_000

export const structureApi: StructureApi = {
    plan: (changes, signal) => api<StructurePlan>('/api/structure/plan', {method: 'POST', body: {changes}, timeout: PATIENT, ...signal ? {signal} : {}}),
    apply: async (changes, plan, allow, confirm) => {
        await api('/api/structure', {method: 'POST', body: {changes, plan, allow, ...confirm === undefined ? {} : {confirm}}, timeout: PATIENT})
    },
    ranges: (signal) => api<ClusterRanges>('/api/structure/ranges', signal ? {signal} : {}),
    setRanges: async (ranges) => {
        await api('/api/structure/ranges', {method: 'PUT', body: ranges})
    }
}
