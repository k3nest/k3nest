import type {UsageHistory} from 'shared/usage'
import {api} from '../api/http'
import type {UsageApi} from '../data/history'

const since = (at: number | undefined): string => at === undefined ? '' : `&since=${at}`

export const usageApi: UsageApi = {
    pods: (namespace, at, signal) => api<UsageHistory>(`/api/usage/pods?namespace=${encodeURIComponent(namespace)}${since(at)}`, {signal}),
    nodes: (at, signal) => api<UsageHistory>(`/api/usage/nodes?${since(at).slice(1)}`, {signal})
}
