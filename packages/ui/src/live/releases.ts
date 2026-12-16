import type {K3sSource} from 'shared/releases'
import {api} from '../api/http'
import type {ReleasesApi} from '../settings/model'

export const releasesApi: ReleasesApi = {
    source: (signal) => api<K3sSource>('/api/k3s/source', signal ? {signal} : {}),
    setSource: (source) => api<K3sSource>('/api/k3s/source', {method: 'PUT', body: source})
}
