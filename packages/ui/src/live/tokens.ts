import type {AccessToken, AccessTokenOrder, NewAccessToken} from 'shared/tokens'
import {api} from '../api/http'

/**
 * What lets the programs of an AI in, each as one account
 */
export interface TokensApi {
    all(signal?: AbortSignal): Promise<AccessToken[]>
    /**
     * The answer holds the secret, this once
     */
    make(order: AccessTokenOrder): Promise<NewAccessToken>
    revoke(id: string): Promise<void>
}

export const tokensApi: TokensApi = {
    all: (signal) => api<AccessToken[]>('/api/tokens', signal ? {signal} : {}),
    make: (order) => api<NewAccessToken>('/api/tokens', {method: 'POST', body: order}),
    revoke: (id) => api(`/api/tokens/${encodeURIComponent(id)}`, {method: 'DELETE'})
}
