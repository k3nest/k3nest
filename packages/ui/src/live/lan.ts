import type {LanNetwork} from 'shared/lan'
import {api} from '../api/http'
import type {LanApi} from '../nodes/lan'

export const lanApi: LanApi = {
    networks: (signal) => api<LanNetwork[]>('/api/lan', signal ? {signal} : {}),
    set: (node, address) => api(`/api/nodes/${encodeURIComponent(node)}/lan`, {method: 'PUT', body: address ? {address} : {}})
}
