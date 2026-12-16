import type {CredentialOrder, CredentialsView, NewCredential} from 'shared/credentials'
import {api} from '../api/http'

/**
 * What lets other programs into the cluster
 */
export interface CredentialsApi {
    all(signal?: AbortSignal): Promise<CredentialsView>
    /**
     * The answer holds the kubeconfig, this once
     */
    make(order: CredentialOrder): Promise<NewCredential>
    revoke(id: string): Promise<void>
}

export const credentialsApi: CredentialsApi = {
    all: (signal) => api<CredentialsView>('/api/credentials', signal ? {signal} : {}),
    make: (order) => api<NewCredential>('/api/credentials', {method: 'POST', body: order}),
    revoke: (id) => api(`/api/credentials/${encodeURIComponent(id)}`, {method: 'DELETE'})
}

/**
 * Connect a k3nest that has no cluster yet to one it did not make
 */
export const connectCluster = (kubeconfig: string): Promise<{ address: string }> => api<{ address: string }>('/api/connection', {method: 'POST', body: {kubeconfig}, timeout: 40_000})
