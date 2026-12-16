import type {Plan} from 'shared'
import type {TailnetExport, TailnetTest, TailnetView} from 'shared/tailnet'
import {api} from '../api/http'
import type {TailnetApi} from '../tailnet/model'

/**
 * A test asks the control server several questions, each with up to 15 seconds
 */
const PATIENT: number = 70_000

export const tailnetApi: TailnetApi = {
    view: (signal) => api<TailnetView>('/api/tailnet', {polling: true, ...signal ? {signal} : {}}),
    test: (input, signal) => api<TailnetTest>('/api/tailnet/test', {method: 'POST', body: input, timeout: PATIENT, ...signal ? {signal} : {}}),
    set: (input) => api<TailnetView>('/api/tailnet', {method: 'PUT', body: input, timeout: PATIENT}),
    retry: () => api<TailnetView>('/api/tailnet/retry', {method: 'POST', body: {}}),
    forget: () => api<TailnetView>('/api/tailnet', {method: 'DELETE'}),
    export: () => api<TailnetExport>('/api/tailnet/export', {method: 'POST', body: {}}),
    planHost: (order) => api<Plan>('/api/tailnet/host/plan', {method: 'POST', body: order, timeout: PATIENT}),
    installHost: (order, plan) => api('/api/tailnet/host', {method: 'POST', body: {...order, plan}, timeout: PATIENT})
}
