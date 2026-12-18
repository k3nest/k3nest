import {TRAEFIK} from 'shared/helm'
import {DRIVERS, type Driver} from '../storage/drivers.ts'

/**
 * What the page Add-ons installs, by kind: all of it with Helm, from the repositories Helm begins with. The pages Network and
 * Storage show what is there, and lead here (the user's decision, 2026-12-15)
 */
export type AddonKind = 'ingress' | 'storage' | 'snapshots' | 'metrics'

export const KINDS_OF_ADDONS: readonly AddonKind[] = ['ingress', 'storage', 'snapshots', 'metrics']

/**
 * How an add-on is known to be there, whoever installed it
 */
export type Sign = { ingressController: string } | { csiDriver: string } | { definition: string } | { metricsApi: true }

export interface Addon {
    id: 'traefik' | 'nfs' | 'smb' | 'longhorn' | 'snapshots' | 'metrics'
    kind: AddonKind
    chart: string
    /**
     * Where it goes; none for the namespace named after it
     */
    namespace?: string
    sign: Sign
    values?: (nodes: number) => string
}

export const SNAPSHOT_DEFINITION: string = 'volumesnapshots.snapshot.storage.k8s.io'

export const ADDONS: readonly Addon[] = [
    {id: 'traefik', kind: 'ingress', chart: TRAEFIK, sign: {ingressController: 'traefik.io/ingress-controller'}},
    ...DRIVERS.map(({name, chart, namespace, provisioner, values}: Driver): Addon => ({id: name, kind: 'storage', chart, namespace, sign: {csiDriver: provisioner}, ...values ? {values} : {}})),
    //Uninstalling it would delete every snapshot with its definitions: they stay
    {id: 'snapshots', kind: 'snapshots', chart: 'piraeus/snapshot-controller', namespace: 'kube-system', sign: {definition: SNAPSHOT_DEFINITION}, values: (): string => 'keepCRDs: true\n'},
    //k3s brings it along. A cluster k3nest connects to may have none, and then shows no usage at all
    {id: 'metrics', kind: 'metrics', chart: 'metrics-server/metrics-server', namespace: 'kube-system', sign: {metricsApi: true}}
]

/**
 * What is there, by the sign of each
 */
export interface Present {
    ingressControllers: ReadonlySet<string>
    csiDrivers: ReadonlySet<string>
    definitions: ReadonlySet<string>
    /**
     * Whether the API of the metrics answers, whoever serves it
     */
    metricsApi: boolean
}

export function isThere({sign}: Addon, present: Present): boolean {
    if ('ingressController' in sign) return present.ingressControllers.has(sign.ingressController)
    if ('csiDriver' in sign) return present.csiDrivers.has(sign.csiDriver)
    if ('metricsApi' in sign) return present.metricsApi
    return present.definitions.has(sign.definition)
}

/**
 * Where the page shows the add-ons of a kind, for the links of the other pages
 */
export const addonsHref = (kind: AddonKind): string => `/addons/#${kind}`
