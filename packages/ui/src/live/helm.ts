import type {HelmRun} from 'shared/helm'
import {api, ApiError, type Call} from '../api/http'
import type {HelmApi, HelmOrder, HelmTarget} from '../helm/model'

/**
 * Helm reads a chart from the internet, and the API may be slow
 */
const PATIENT: number = 200_000

/**
 * Ask k3nest for something that helm does. What helm itself says is kept beside the code: it often says where
 */
async function helm<T>(path: string, call: Call = {}): Promise<T> {
    try {
        return await api<T>(`/api/helm${path}`, {timeout: PATIENT, ...call})
    } catch (error) {
        if (!(error instanceof ApiError) || !error.reason.code.startsWith('E_HELM_')) throw error
        const {said, ...params} = error.reason.params ?? {}
        throw new ApiError({code: error.reason.code, params, ...said ? {raw: String(said)} : {}}, error.status)
    }
}

const post = <T>(path: string, body: object = {}): Promise<T> => helm<T>(path, {method: 'POST', body})

const of = ({release, namespace}: HelmTarget): string => `/releases/${encodeURIComponent(namespace)}/${encodeURIComponent(release)}`

//The address says which release it is
const rest = ({release: _release, namespace: _namespace, createNamespace: _create, ...order}: HelmOrder): object => order

export const helmApi: HelmApi = {
    releases: (signal) => helm('/releases', {polling: true, signal}),
    release: (target, signal) => helm(of(target), {polling: true, signal}),
    about: (what, target, revision, signal) => helm(`${of(target)}/${what}${revision === undefined ? '' : `?revision=${revision}`}`, {signal}),
    attempt: (act, order) => act === 'install' ? post('/releases/try', order) : post(`${of(order)}/try`, rest(order)),
    install: (order) => post<HelmRun>('/releases', order),
    upgrade: (order) => post<HelmRun>(`${of(order)}/upgrade`, rest(order)),
    rollback: (target, revision, timeout, force) => post<HelmRun>(`${of(target)}/rollback`, {revision, timeout, force}),
    uninstall: (target, timeout) => post<HelmRun>(`${of(target)}/uninstall`, {timeout}),
    runs: () => helm('/runs', {polling: true}),
    repositories: () => helm('/repositories'),
    addRepository: (repository) => post('/repositories', repository),
    removeRepository: (name) => helm(`/repositories/${encodeURIComponent(name)}`, {method: 'DELETE'}),
    updateRepositories: () => post('/repositories/update'),
    charts: (signal) => helm('/charts', {signal}),
    versions: (chart, signal) => helm(`/charts/versions?${new URLSearchParams({chart})}`, {signal}),
    details: (chart, version, signal) => helm(`/charts/details?${new URLSearchParams({chart, ...version ? {version} : {}})}`, {signal})
}
