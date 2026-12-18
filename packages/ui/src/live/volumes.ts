import type {Plan} from 'shared'
import {api} from '../api/http'
import type {VolumesApi} from '../data/model'

/**
 * A plan adds up what a directory takes, which is slow for many files
 */
const PATIENT: number = 70_000

export const volumesApi: VolumesApi = {
    planMove: (namespace, name, to, signal) => api<Plan>('/api/volumes/move/plan', {method: 'POST', body: {namespace, name, to}, timeout: PATIENT, ...signal ? {signal} : {}}),
    move: (namespace, name, to, plan) => api('/api/volumes/move', {method: 'POST', body: {namespace, name, to, plan}, timeout: PATIENT})
}
