import {redirectsFor, type KubeObject, type WorkloadKind} from 'shared/health'
import {templateOf} from '../change/orders.ts'
import {valueAt} from '../change/patch.ts'
import {selects, setAt} from '../edit/objects.ts'
import {routesTo} from '../edit/routes.ts'

/*
 * Objects that are taken to another place: into a file, or as the beginning of another one. What only means something where they
 * are now stays behind
 */

/**
 * What the cluster writes into every object
 */
const GIVEN: ReadonlySet<string> = new Set(['uid', 'resourceVersion', 'generation', 'creationTimestamp', 'deletionTimestamp', 'deletionGracePeriodSeconds', 'managedFields', 'ownerReferences', 'selfLink', 'finalizers', 'namespace'])

/**
 * Notes of controllers and tools for themselves: the number of a version, the disk of a claim, the release of a chart
 */
const NOTES: RegExp = /^(kubectl\.kubernetes\.io\/(last-applied-configuration|restartedAt)$|deployment\.kubernetes\.io\/|deprecated\.daemonset\.|pv\.kubernetes\.io\/|volume\.(beta\.)?kubernetes\.io\/|autoscaling\.alpha\.kubernetes\.io\/|batch\.kubernetes\.io\/|meta\.helm\.sh\/|k3nest\.dev\/replicas-before$)/

/**
 * The labels by which a Job finds its own pods: another Job gets others
 */
const OF_JOB: ReadonlySet<string> = new Set(['controller-uid', 'batch.kubernetes.io/controller-uid', 'job-name', 'batch.kubernetes.io/job-name'])

type Texts = Record<string, string>

const without = (map: Texts | undefined, gone: (name: string, value: string) => boolean): Texts | undefined => {
    const left: [string, string][] = Object.entries(map ?? {}).filter(([name, value]) => !gone(name, value))
    return left.length ? Object.fromEntries(left) : undefined
}

/**
 * @param pods whether it is the one of a pod template, whose labels the selector may ask for
 */
function metadataOf(metadata: KubeObject['metadata'] | undefined, pods: boolean = false): KubeObject['metadata'] {
    const {labels, annotations, ...rest} = Object.fromEntries(Object.entries(metadata ?? {}).filter(([name, value]) => !GIVEN.has(name) && value !== null)) as KubeObject['metadata']
    const [left, notes] = [without(labels, (name: string, value: string) => OF_JOB.has(name) || !pods && name === 'app.kubernetes.io/managed-by' && value === 'Helm'), without(annotations, (name: string) => NOTES.test(name))]
    return {...rest, ...left ? {labels: left} : {}, ...notes ? {annotations: notes} : {}}
}

type Spec = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

const SPECS: Partial<Record<string, (spec: Spec) => Spec>> = {
    Service: ({clusterIP, clusterIPs, ipFamilies, ipFamilyPolicy, healthCheckNodePort, ports, ...rest}: Spec) => {
        void [clusterIPs, ipFamilies, healthCheckNodePort]
        return {
            ...rest, ...clusterIP === 'None' ? {clusterIP} : {}, ...ipFamilyPolicy && ipFamilyPolicy !== 'SingleStack' ? {ipFamilyPolicy} : {},
            ...ports ? {ports: (ports as Spec[]).map(({nodePort, ...port}: Spec) => {
                void nodePort
                return port
            })} : {}
        }
    },
    //The snapshot or the claim its data came from stays here, and where it is missing a claim waits for ever
    PersistentVolumeClaim: ({volumeName, dataSource, dataSourceRef, ...rest}: Spec) => {
        void volumeName
        const source: { kind?: string } | undefined = dataSourceRef ?? dataSource
        return source && !['VolumeSnapshot', 'PersistentVolumeClaim'].includes(source.kind ?? '') ? {...rest, ...dataSource ? {dataSource} : {}, ...dataSourceRef ? {dataSourceRef} : {}} : rest
    },
    Job: ({selector, manualSelector, ...rest}: Spec) => manualSelector ? {...rest, selector, manualSelector} : rest,
    StatefulSet: ({volumeClaimTemplates, ...rest}: Spec) => ({...rest, ...volumeClaimTemplates ? {volumeClaimTemplates: (volumeClaimTemplates as KubeObject[]).map(({status, ...claim}: KubeObject) => {
        void status
        return {...claim, metadata: metadataOf(claim.metadata)}
    })} : {}})
}

const WORKLOADS: ReadonlySet<string> = new Set<WorkloadKind>(['Deployment', 'StatefulSet', 'DaemonSet', 'CronJob', 'Job'])

/**
 * An object without what the cluster has given it: its identity and its state, where it is, its addresses and its disk
 */
export function cleaned(object: KubeObject): KubeObject {
    const {status, metadata, spec, kind = '', ...rest} = object
    void status
    const make = SPECS[kind]
    let next = {...rest, kind, metadata: metadataOf(metadata), ...spec === undefined ? {} : {spec: make ? make(spec) : spec}} as KubeObject
    if (WORKLOADS.has(kind)) {
        const at: string[] = [...templateOf(kind as WorkloadKind), 'metadata']
        next = setAt(next, at, metadataOf(valueAt(next, at) as KubeObject['metadata'] | undefined, true))
        if (kind === 'CronJob') next = setAt(next, ['spec', 'jobTemplate', 'metadata'], undefined)
    }
    return next
}

export interface References {
    configMaps: string[]
    secrets: string[]
    claims: string[]
    accounts: string[]
}

interface Source {
    configMap?: { name?: string }
    secret?: { secretName?: string, name?: string }
    persistentVolumeClaim?: { claimName?: string }
    projected?: { sources?: Source[] }
}

interface Reader {
    env?: { valueFrom?: { configMapKeyRef?: { name?: string }, secretKeyRef?: { name?: string } } }[]
    envFrom?: { configMapRef?: { name?: string }, secretRef?: { name?: string } }[]
}

const sorted = (names: readonly (string | undefined)[]): string[] => [...new Set(names.filter((name): name is string => !!name))].sort()

/**
 * What the pods of a workload need by its name
 */
export function referencesOf(workload: KubeObject, kind: WorkloadKind): References {
    const spec: Spec = (valueAt(workload, templateOf(kind)) as KubeObject | undefined)?.spec ?? {}
    const sources: Source[] = ((spec.volumes ?? []) as Source[]).flatMap((volume: Source) => [volume, ...volume.projected?.sources ?? []])
    const readers: Reader[] = [...spec.containers ?? [], ...spec.initContainers ?? []]
    const env = readers.flatMap(({env: all = []}: Reader) => all).map(({valueFrom}) => valueFrom)
    const whole = readers.flatMap(({envFrom = []}: Reader) => envFrom)
    return {
        configMaps: sorted([...sources.map(({configMap}: Source) => configMap?.name), ...env.map((from) => from?.configMapKeyRef?.name), ...whole.map(({configMapRef}) => configMapRef?.name)]),
        secrets: sorted([...sources.map(({secret}: Source) => secret?.secretName ?? secret?.name), ...env.map((from) => from?.secretKeyRef?.name), ...whole.map(({secretRef}) => secretRef?.name), ...((spec.imagePullSecrets ?? []) as { name?: string }[]).map(({name}) => name)]),
        claims: sorted(sources.map(({persistentVolumeClaim}: Source) => persistentVolumeClaim?.claimName)),
        accounts: sorted([spec.serviceAccountName === 'default' ? undefined : spec.serviceAccountName])
    }
}

export interface Surroundings {
    services: readonly KubeObject[]
    ingresses: readonly KubeObject[]
    routes: readonly KubeObject[]
    scalers: readonly KubeObject[]
}

/**
 * What leads to some workloads, and what scales them
 */
export function aroundOf(workloads: readonly KubeObject[], {services, ingresses, routes, scalers}: Surroundings): { services: KubeObject[], ingresses: KubeObject[], routes: KubeObject[], scalers: KubeObject[] } {
    const labels: (Texts | undefined)[] = workloads.map((one: KubeObject) => (valueAt(one, templateOf(one.kind as WorkloadKind)) as KubeObject | undefined)?.metadata?.labels)
    const mine: KubeObject[] = services.filter(({spec}: KubeObject) => labels.some((each: Texts | undefined) => selects(spec?.selector, each)))
    const names: ReadonlySet<string> = new Set(mine.map(({metadata}: KubeObject) => metadata.name))
    const leads = ({spec}: KubeObject): boolean => names.has(spec?.defaultBackend?.service?.name) || ((spec?.rules ?? []) as { http?: { paths?: { backend?: { service?: { name?: string } } }[] } }[]).some(({http}) => http?.paths?.some(({backend}) => names.has(backend?.service?.name ?? '')))
    const leading: KubeObject[] = routes.filter((route: KubeObject) => routesTo(route, names))
    //With the one beside each that sends it on to HTTPS: without it, the route answers over HTTPS only
    const beside: KubeObject[] = routes.filter((route: KubeObject) => leading.some(({kind, metadata}: KubeObject) => kind === route.kind && metadata.name === redirectsFor(route)))
    return {
        services: mine, ingresses: ingresses.filter(leads), routes: [...leading, ...beside],
        scalers: scalers.filter(({spec}: KubeObject) => workloads.some(({kind, metadata}: KubeObject) => kind === spec?.scaleTargetRef?.kind && metadata.name === spec?.scaleTargetRef?.name))
    }
}

/**
 * The Secrets with the certificates of Ingresses
 */
export const certificatesOf = (ingresses: readonly KubeObject[]): string[] => sorted(ingresses.flatMap(({spec}: KubeObject) => ((spec?.tls ?? []) as { secretName?: string }[]).map(({secretName}) => secretName)))
