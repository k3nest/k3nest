import type {HelmChart, HelmRelease, HelmRevision, HelmRun} from 'shared/helm'
import {ApiError} from '../api/http'
import type {HelmApi, HelmTarget} from '../helm/model'

const AT = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString()

const RELEASES: HelmRelease[] = [
    {name: 'cert-manager', namespace: 'cert-manager', revision: 3, updated: AT(12), status: 'deployed', chart: 'cert-manager', version: 'v1.19.1', appVersion: 'v1.19.1'},
    {name: 'grafana', namespace: 'shop', revision: 2, updated: AT(2), status: 'failed', chart: 'grafana', version: '10.2.0', appVersion: '12.3.0'},
    {name: 'traefik', namespace: 'kube-system', revision: 1, updated: AT(412), status: 'deployed', chart: 'traefik', version: '42.4.101+up42.4.1', appVersion: 'v3.7.19'}
]

const CHARTS: HelmChart[] = [
    {name: 'jetstack/cert-manager', version: 'v1.19.1', appVersion: 'v1.19.1', description: 'A Helm chart for cert-manager'},
    {name: 'grafana/grafana', version: '10.2.1', appVersion: '12.3.0', description: 'The leading tool for querying and visualizing time series and metrics.'},
    {name: 'grafana/loki', version: '6.46.0', appVersion: '3.6.0', description: 'Helm chart for Grafana Loki'}
]

const MANIFEST: string = 'apiVersion: v1\nkind: ServiceAccount\nmetadata: {name: example}\n---\napiVersion: apps/v1\nkind: Deployment\nmetadata: {name: example}\n---\napiVersion: v1\nkind: Service\nmetadata: {name: example}\n'

const refuse = (): Promise<never> => Promise.reject(new ApiError({code: 'E_FORBIDDEN'}, 403))

const found = ({release, namespace}: HelmTarget): HelmRelease => {
    const one: HelmRelease | undefined = RELEASES.find((each: HelmRelease) => each.name === release && each.namespace === namespace)
    if (!one) throw new ApiError({code: 'E_HELM_UNKNOWN'}, 404)
    return one
}

/**
 * Helm of the demonstration: what there is can be looked at, and what would be installed is shown. Nothing is kept
 */
export const demoHelm: HelmApi = {
    releases: async () => RELEASES,
    release: async (target) => {
        const {name: _name, namespace: _namespace, ...now} = found(target)
        return {
            release: found(target), notes: `${target.release} has been deployed.`,
            history: Array.from({length: now.revision}, (_, i: number): HelmRevision => ({...now, revision: now.revision - i, status: i ? 'superseded' : now.status, updated: AT(3 + i * 20), description: i === now.revision - 1 ? 'Install complete' : now.status === 'failed' && !i ? 'Upgrade failed: timed out' : 'Upgrade complete'}))
        }
    },
    about: async (what) => what === 'values' ? 'replicaCount: 2\n' : MANIFEST,
    attempt: async () => ({manifest: MANIFEST, notes: ''}),
    install: refuse, upgrade: refuse, rollback: refuse, uninstall: refuse,
    runs: async (): Promise<HelmRun[]> => [],
    repositories: async () => [{name: 'jetstack', url: 'https://charts.jetstack.io'}, {name: 'grafana', url: 'https://grafana.github.io/helm-charts'}],
    addRepository: refuse, removeRepository: refuse, updateRepositories: async () => undefined,
    charts: async () => CHARTS,
    versions: async (chart) => CHARTS.filter(({name}: HelmChart) => name === chart).flatMap((one: HelmChart) => [one, {...one, version: one.version.replace(/\d+$/, '0')}]),
    details: async () => ({values: '# Number of replicas\nreplicaCount: 1\n\nservice:\n  type: ClusterIP\n  port: 80\n', readme: '# Example\n\nInstalls the example.\n'})
}
