import type {Finding} from 'shared'
import type {TailnetView} from 'shared/tailnet'
import {ApiError} from '../api/http'
import type {TailnetApi} from '../tailnet/model'

const VIEW: TailnetView = {
    settings: {url: 'https://hs.example.org', name: 'k3nest'},
    state: 'on',
    router: {hostname: 'k3nest-router', online: true, address: '100.64.0.1'},
    routes: {advertised: ['10.89.0.0/24', '10.42.0.0/24', '10.42.1.0/24'], approved: ['10.89.0.0/24', '10.42.0.0/24', '10.42.1.0/24']},
    relays: [{code: 'home', name: 'Home', official: false}],
    server: {version: 'v0.29.8'},
    keyExpires: new Date(Date.now() + 80 * 86_400_000).toISOString(),
    nodes: [],
    ready: true,
    routing: true
}

const refuse = (): Promise<never> => Promise.reject(new ApiError({code: 'E_FORBIDDEN'}, 403))

/**
 * The network of the demonstration: it is there and can be looked at. Nothing is changed
 */
export const demoTailnet: TailnetApi = {
    view: async () => VIEW,
    test: async ({url}) => ({usable: true, findings: <Finding[]>[
        {code: 'TAILNET_SERVER', level: 'ok', group: 'network', params: {url, version: 'v0.29.8'}},
        {code: 'TAILNET_KEY_VALID', level: 'ok', group: 'network', params: {date: VIEW.keyExpires!.slice(0, 10)}},
        {code: 'TAILNET_POLICY_NONE', level: 'note', group: 'network'}
    ]}),
    set: refuse,
    retry: refuse,
    forget: refuse,
    export: refuse,
    planHost: refuse,
    installHost: refuse
}
