import type {MachineIntroduction, Plan} from 'shared'
import {api} from '../api/http'
import type {MachinesApi} from '../nodes/machines'

/**
 * The machine is entered and read over SSH: a slow machine or connection takes its time
 */
const PATIENT: number = 120_000

export const machinesApi: MachinesApi = {
    introduce: (host, port, signal) => api<MachineIntroduction>('/api/machines/introduce', {method: 'POST', body: {host, port}, timeout: PATIENT, ...signal ? {signal} : {}}),
    plan: (order, signal) => api<Plan>('/api/machines/plan', {method: 'POST', body: order, timeout: PATIENT, ...signal ? {signal} : {}}),
    add: async (order, plan) => {
        await api('/api/machines', {method: 'POST', body: {...order, plan}, timeout: PATIENT})
    }
}
