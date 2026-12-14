import {DESCRIPTION, LAYER_LABEL, type KubeObject} from 'shared/health'
import {templateOf, type Target} from '../change/orders.ts'
import {same, valueAt} from '../change/patch.ts'
import {containerOf, draftOf, having, PROBES, type ContainerDraft, type Port, type RawContainer, type RawMount, type Variable} from './container.ts'

/*
 * The editor of a workload and of what leads to it. The objects are the truth, and the drafts are a view of them: a draft is
 * made of what was read, and an object is built by putting into it only what is different in the draft now. So opening and
 * saving changes nothing, and what the editor does not know stays
 */

/**
 * What an editor is opened for
 */
export interface Bundle {
    workload: KubeObject
    /**
     * All of the namespace: which ones lead here is found out with the labels of the pods
     */
    services: KubeObject[]
    ingresses: KubeObject[]
}

export interface Pair {
    name: string
    value: string
}

export interface BasicDraft {
    replicas: number
    /**
     * What people call it
     */
    description: string
    layer: string
    labels: Pair[]
    annotations: Pair[]
    schedule: string
    zone: string
    overlap: string
    suspended: boolean
    /**
     * Of jobs: what happens to a container that failed, how often a job is tried again, how many of its pods have to succeed,
     * and how many run at a time
     */
    restart: string
    retries: string
    completions: string
    parallelism: string
}

export interface ContainerEntry {
    /**
     * Stays the same while it is edited
     */
    key: string
    init: boolean
    name: string
    origin?: RawContainer
    draft: ContainerDraft
}

/**
 * claim: one that is there. newClaim: one that is made with the rest. template: one for each pod of a StatefulSet, which
 * cannot be changed later. newTemplate: the same while the StatefulSet is being made. other: a way the editor does not know,
 * which is kept
 */
export type VolumeKind = 'claim' | 'newClaim' | 'configMap' | 'secret' | 'emptyDir' | 'hostPath' | 'template' | 'newTemplate' | 'other'

export interface VolumeEntry {
    key: string
    name: string
    kind: VolumeKind
    /**
     * The name of the claim, the ConfigMap or the Secret, or the path on the node
     */
    source: string
    /**
     * Of a new claim, in GiB
     */
    size: number
    origin?: RawVolume
}

interface RawVolume {
    name: string
    persistentVolumeClaim?: { claimName?: string }
    configMap?: { name?: string }
    secret?: { secretName?: string }
    emptyDir?: object
    hostPath?: { path?: string }
}

export interface MountEntry {
    container: string
    volume: string
    path: string
    part: string
    readOnly: boolean
    origin?: RawMount
}

export interface TolerationEntry {
    key: string
    operator: string
    value: string
    effect: string
    seconds: string
    origin?: object
}

export interface AdvancedDraft {
    strategy: string
    surge: string
    unavailable: string
    partition: string
    ready: string
    deadline: string
    history: string
    podLabels: Pair[]
    podAnnotations: Pair[]
    nodes: Pair[]
    tolerations: TolerationEntry[]
    account: string
    grace: string
    dns: string
    hostNetwork: boolean
    user: string
    group: string
    files: string
    nonRoot: boolean
}

export interface ServicePort {
    name: string
    protocol: string
    port: string
    target: string
    nodePort: string
    origin?: object
}

export interface ServiceEntry {
    key: string
    name: string
    type: string
    headless: boolean
    sticky: boolean
    ports: ServicePort[]
    origin?: KubeObject
}

export interface PathEntry {
    path: string
    type: string
    service: string
    port: string
    origin?: RawPath
}

interface RawPath {
    path?: string
    pathType?: string
    backend?: { service?: { name?: string, port?: { number?: number, name?: string } }, resource?: object }
}

export interface RuleEntry {
    host: string
    paths: PathEntry[]
    origin?: { host?: string, http?: { paths?: RawPath[] } }
}

export interface IngressEntry {
    key: string
    name: string
    className: string
    rules: RuleEntry[]
    tls: { hosts: string, secret: string, origin?: object }[]
    origin?: KubeObject
}

export interface Draft {
    basic: BasicDraft
    containers: ContainerEntry[]
    /**
     * For the registries of the images. Kubernetes has them for all containers together
     */
    pullSecrets: string[]
    volumes: VolumeEntry[]
    mounts: MountEntry[]
    advanced: AdvancedDraft
    services: ServiceEntry[]
    ingresses: IngressEntry[]
}

type Kind = Target['kind']

const isOurs = (name: string): boolean => name === LAYER_LABEL || /^(kubectl|deployment|autoscaling)\.kubernetes\.io\/|^deprecated\.|^meta\.helm\.sh\/|^k3nest\.dev\//.test(name)

/**
 * The labels or annotations a person looks after. Those that programs write are left out, and stay
 */
const pairsOf = (map: Record<string, string> | undefined): Pair[] => Object.entries(map ?? {}).filter(([name]) => !isOurs(name)).map(([name, value]) => ({name, value}))

export const kept = (map: Record<string, string> | undefined): number => Object.keys(map ?? {}).filter((name: string) => isOurs(name) && name !== LAYER_LABEL && name !== DESCRIPTION).length

const filled = (pairs: Pair[]): Pair[] => pairs.filter(({name, value}: Pair) => name.trim() || value)

function mapOf(before: Record<string, string> | undefined, pairs: Pair[]): Record<string, string> | undefined {
    const next: Record<string, string> = {...Object.fromEntries(Object.entries(before ?? {}).filter(([name]) => isOurs(name))), ...Object.fromEntries(filled(pairs).map(({name, value}: Pair) => [name.trim(), value]))}
    return Object.keys(next).length ? next : undefined
}

const text = (value: unknown): string => value === undefined || value === null ? '' : String(value)

const numeric = (value: string): number | string | undefined => !value.trim() ? undefined : /^\d+$/.test(value.trim()) ? Number(value) : value.trim()

/**
 * Put a value at a place of an object, and make the way to it. undefined takes it away
 */
function setAt<T>(object: T, path: readonly string[], value: unknown): T {
    const [name, ...rest] = path
    const before = (object ?? {}) as Record<string, unknown>
    const next: unknown = rest.length ? before[name] === undefined && value === undefined ? undefined : setAt(before[name], rest, value) : value
    if (next === undefined) {
        const {[name]: gone, ...others} = before
        void gone
        return others as T
    }
    return {...before, [name]: next} as T
}

const isTimed = (kind: Kind): boolean => kind === 'CronJob' || kind === 'Job'

/**
 * Where the settings of the jobs are
 */
const jobAt = (kind: Kind): string[] => kind === 'CronJob' ? ['spec', 'jobTemplate', 'spec'] : ['spec']

const JOB_FIELDS = {retries: 'backoffLimit', completions: 'completions', parallelism: 'parallelism'} as const

const strategyAt = (kind: Kind): string => kind === 'Deployment' ? 'strategy' : 'updateStrategy'

export const templateIn = (workload: KubeObject, kind: Kind): KubeObject => (valueAt(workload, templateOf(kind)) ?? {}) as KubeObject

/**
 * The number of the last key: each new thing in an editor gets one of its own
 */
let count: number = 0

export const newKey = (): string => `+${++count}`

function volumeDraft(origin: RawVolume): VolumeEntry {
    const {name, persistentVolumeClaim, configMap, secret, emptyDir, hostPath} = origin
    const [kind, source]: [VolumeKind, string | undefined] = persistentVolumeClaim ? ['claim', persistentVolumeClaim.claimName] : configMap ? ['configMap', configMap.name] : secret ? ['secret', secret.secretName] : emptyDir ? ['emptyDir', ''] : hostPath ? ['hostPath', hostPath.path] : ['other', '']
    return {key: name, name, kind, source: source ?? '', size: 10, origin}
}

const selects = (selector: Record<string, string> | undefined, labels: Record<string, string> | undefined): boolean => !!selector && Object.keys(selector).length > 0 && Object.entries(selector).every(([name, value]) => labels?.[name] === value)

const pathDraft = (origin: RawPath): PathEntry => ({path: origin.path ?? '/', type: origin.pathType ?? 'ImplementationSpecific', service: origin.backend?.service?.name ?? '', port: text(origin.backend?.service?.port?.number ?? origin.backend?.service?.port?.name), origin})

function serviceDraft(origin: KubeObject): ServiceEntry {
    const {type = 'ClusterIP', clusterIP, sessionAffinity, ports = []} = origin.spec ?? {}
    return {
        key: origin.metadata.name, name: origin.metadata.name, type, headless: clusterIP === 'None', sticky: sessionAffinity === 'ClientIP', origin,
        ports: (ports as { name?: string, protocol?: string, port?: number, targetPort?: number | string, nodePort?: number }[]).map((port) => ({name: port.name ?? '', protocol: port.protocol ?? 'TCP', port: text(port.port), target: text(port.targetPort ?? port.port), nodePort: text(port.nodePort), origin: port}))
    }
}

function ingressDraft(origin: KubeObject): IngressEntry {
    const {ingressClassName, rules = [], tls = []} = origin.spec ?? {}
    return {
        key: origin.metadata.name, name: origin.metadata.name, className: ingressClassName ?? '', origin,
        rules: (rules as NonNullable<RuleEntry['origin']>[]).map((rule) => ({host: rule.host ?? '', paths: (rule.http?.paths ?? []).map(pathDraft), origin: rule})),
        tls: (tls as { hosts?: string[], secretName?: string }[]).map((entry) => ({hosts: (entry.hosts ?? []).join(', '), secret: entry.secretName ?? '', origin: entry}))
    }
}

const leadsTo = ({spec}: KubeObject, names: ReadonlySet<string>): boolean => ((spec?.rules ?? []) as { http?: { paths?: RawPath[] } }[]).some(({http}) => http?.paths?.some(({backend}: RawPath) => names.has(backend?.service?.name ?? '')))

/**
 * What the editor shows of what was read
 */
export function draftFrom({workload, services, ingresses}: Bundle, kind: Kind): Draft {
    const template: KubeObject = templateIn(workload, kind)
    const spec = (template.spec ?? {}) as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
    const whole = (workload.spec ?? {}) as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
    const entries = (list: RawContainer[] | undefined, init: boolean): ContainerEntry[] => (list ?? []).map((origin: RawContainer) => ({key: origin.name, init, name: origin.name, origin, draft: draftOf(origin)}))
    const containers: ContainerEntry[] = [...entries(spec.initContainers, true), ...entries(spec.containers, false)]
    const rolling = whole[strategyAt(kind)]?.rollingUpdate
    const job = (isTimed(kind) ? valueAt(workload, jobAt(kind)) ?? {} : {}) as Record<string, unknown>
    const mine: KubeObject[] = services.filter((service: KubeObject) => selects(service.spec?.selector, template.metadata?.labels))
    const names: ReadonlySet<string> = new Set(mine.map(({metadata}: KubeObject) => metadata.name))
    return {
        basic: {
            replicas: whole.replicas ?? 1, description: workload.metadata.annotations?.[DESCRIPTION] ?? '', layer: workload.metadata.labels?.[LAYER_LABEL] ?? '', labels: pairsOf(workload.metadata.labels), annotations: pairsOf(workload.metadata.annotations),
            schedule: whole.schedule ?? '', zone: whole.timeZone ?? '', overlap: whole.concurrencyPolicy ?? 'Allow', suspended: !!whole.suspend,
            restart: spec.restartPolicy ?? 'Always', retries: text(job.backoffLimit), completions: text(job.completions), parallelism: text(job.parallelism)
        },
        containers,
        pullSecrets: (spec.imagePullSecrets as { name?: string }[] ?? []).map(({name}) => name ?? ''),
        volumes: [
            ...(whole.volumeClaimTemplates as KubeObject[] ?? []).map(({metadata, spec: claim}: KubeObject): VolumeEntry => ({key: metadata.name, name: metadata.name, kind: 'template', source: claim?.resources?.requests?.storage ?? '', size: 0})),
            ...(spec.volumes as RawVolume[] ?? []).map(volumeDraft)
        ],
        mounts: containers.flatMap(({key, origin}: ContainerEntry) => (origin?.volumeMounts ?? []).map((mount: RawMount): MountEntry => ({container: key, volume: mount.name, path: mount.mountPath, part: mount.subPath ?? '', readOnly: !!mount.readOnly, origin: mount}))),
        advanced: {
            strategy: whole[strategyAt(kind)]?.type ?? 'RollingUpdate', surge: text(rolling?.maxSurge), unavailable: text(rolling?.maxUnavailable), partition: text(rolling?.partition),
            ready: text(whole.minReadySeconds), deadline: text(whole.progressDeadlineSeconds), history: text(whole.revisionHistoryLimit),
            podLabels: pairsOf(template.metadata?.labels), podAnnotations: pairsOf(template.metadata?.annotations), nodes: Object.entries((spec.nodeSelector ?? {}) as Record<string, string>).map(([name, value]) => ({name, value})),
            tolerations: (spec.tolerations as { key?: string, operator?: string, value?: string, effect?: string, tolerationSeconds?: number }[] ?? []).map((origin) => ({key: origin.key ?? '', operator: origin.operator ?? 'Equal', value: origin.value ?? '', effect: origin.effect ?? '', seconds: text(origin.tolerationSeconds), origin})),
            account: spec.serviceAccountName ?? '', grace: text(spec.terminationGracePeriodSeconds), dns: spec.dnsPolicy ?? 'ClusterFirst', hostNetwork: !!spec.hostNetwork,
            user: text(spec.securityContext?.runAsUser), group: text(spec.securityContext?.runAsGroup), files: text(spec.securityContext?.fsGroup), nonRoot: !!spec.securityContext?.runAsNonRoot
        },
        services: mine.map(serviceDraft),
        ingresses: ingresses.filter((ingress: KubeObject) => leadsTo(ingress, names)).map(ingressDraft)
    }
}

const bare = <T extends { origin?: unknown }>(list: readonly T[]): Omit<T, 'origin'>[] => list.map(({origin, ...rest}: T) => {
    void origin
    return rest
})

/**
 * The fields of a volume that say where it comes from
 */
const SOURCES: Record<Exclude<VolumeKind, 'template' | 'newTemplate' | 'other'>, string> = {claim: 'persistentVolumeClaim', newClaim: 'persistentVolumeClaim', configMap: 'configMap', secret: 'secret', emptyDir: 'emptyDir', hostPath: 'hostPath'}

function volumeOf({name, kind, source, origin}: VolumeEntry): RawVolume {
    const was: VolumeEntry | undefined = origin && volumeDraft(origin)
    if (origin && (kind === 'other' || was!.kind === kind && was!.source === source)) return was!.name === name ? origin : {...origin, name}
    const field: string = SOURCES[kind as keyof typeof SOURCES]
    const before = was?.kind === kind ? (origin as unknown as Record<string, object>)[field] : undefined
    const value: object = kind === 'emptyDir' ? {} : {...before, [{claim: 'claimName', newClaim: 'claimName', configMap: 'name', secret: 'secretName', hostPath: 'path'}[kind as 'claim']]: source.trim()}
    return {name, [field]: value} as unknown as RawVolume
}

/**
 * The workload as the draft says it
 */
export function workloadOf(workload: KubeObject, kind: Kind, draft: Draft, before: Draft): KubeObject {
    const at: string[] = templateOf(kind)
    const template: KubeObject = templateIn(workload, kind)
    let next: KubeObject = workload
    const set = (path: string[], value: unknown): void => {
        next = setAt(next, path, value)
    }
    const {basic, advanced} = draft
    const was: { basic: BasicDraft, advanced: AdvancedDraft } = before
    if (basic.replicas !== was.basic.replicas) set(['spec', 'replicas'], basic.replicas)
    if (basic.layer !== was.basic.layer || !same(filled(basic.labels), filled(was.basic.labels))) set(['metadata', 'labels'], having(mapOf(workload.metadata.labels, basic.labels), {[LAYER_LABEL]: basic.layer}))
    if (basic.description.trim() !== was.basic.description.trim() || !same(filled(basic.annotations), filled(was.basic.annotations))) set(['metadata', 'annotations'], having(mapOf(workload.metadata.annotations, basic.annotations), {[DESCRIPTION]: basic.description.trim()}))
    if (basic.schedule.trim() !== was.basic.schedule) set(['spec', 'schedule'], basic.schedule.trim())
    if (basic.zone.trim() !== was.basic.zone) set(['spec', 'timeZone'], basic.zone.trim() || undefined)
    if (basic.overlap !== was.basic.overlap) set(['spec', 'concurrencyPolicy'], basic.overlap)
    if (basic.suspended !== was.basic.suspended) set(['spec', 'suspend'], basic.suspended)
    if (basic.restart !== was.basic.restart) set([...at, 'spec', 'restartPolicy'], basic.restart)
    for (const [key, field] of Object.entries(JOB_FIELDS) as [keyof typeof JOB_FIELDS, string][]) if (basic[key].trim() !== was.basic[key]) set([...jobAt(kind), field], numeric(basic[key]))

    const nameOf: ReadonlyMap<string, string> = new Map(draft.volumes.map(({key, name}: VolumeEntry) => [key, name.trim()]))
    const build = (entry: ContainerEntry): RawContainer => {
        const container: RawContainer = {...containerOf(entry.origin ?? {name: entry.name.trim()}, entry.draft), name: entry.name.trim()}
        const mounts = draft.mounts.filter((mount: MountEntry) => mount.container === entry.key && mount.path.trim()).map(({volume, path, part, readOnly, origin}: MountEntry): RawMount => {
            const name: string = nameOf.get(volume) ?? volume
            const untouched: boolean = !!origin && origin.name === name && origin.mountPath === path && (origin.subPath ?? '') === part && !!origin.readOnly === readOnly
            return untouched ? origin! : having(origin, {name, mountPath: path.trim(), subPath: part.trim(), readOnly: readOnly || undefined})!
        })
        if (!same(mounts, entry.origin?.volumeMounts ?? [])) {
            if (mounts.length) container.volumeMounts = mounts
            else delete container.volumeMounts
        }
        return container
    }
    for (const [init, field] of [[false, 'containers'], [true, 'initContainers']] as const) {
        const all: RawContainer[] = draft.containers.filter((entry: ContainerEntry) => entry.init === init).map(build)
        if (!same(all, template.spec?.[field] ?? [])) set([...at, 'spec', field], all.length ? all : undefined)
    }
    const volumes: RawVolume[] = draft.volumes.filter(({kind: each}: VolumeEntry) => each !== 'template' && each !== 'newTemplate').map(volumeOf)
    if (!same(volumes, template.spec?.volumes ?? [])) set([...at, 'spec', 'volumes'], volumes.length ? volumes : undefined)

    const differs = (...keys: (keyof AdvancedDraft)[]): boolean => keys.some((key: keyof AdvancedDraft) => !same(advanced[key], was.advanced[key]))
    if (differs('strategy', 'surge', 'unavailable', 'partition')) {
        const field: string = strategyAt(kind)
        const rolling = advanced.strategy === 'RollingUpdate' ? having(workload.spec?.[field]?.rollingUpdate, {maxSurge: numeric(advanced.surge), maxUnavailable: numeric(advanced.unavailable), partition: numeric(advanced.partition)}) : undefined
        set(['spec', field], {type: advanced.strategy, ...rolling ? {rollingUpdate: rolling} : {}})
    }
    const plain: [keyof AdvancedDraft, string[], (value: string) => unknown][] = [
        ['ready', ['spec', 'minReadySeconds'], numeric], ['deadline', ['spec', 'progressDeadlineSeconds'], numeric], ['history', ['spec', 'revisionHistoryLimit'], numeric],
        ['grace', [...at, 'spec', 'terminationGracePeriodSeconds'], numeric], ['dns', [...at, 'spec', 'dnsPolicy'], (value: string) => value],
        ['user', [...at, 'spec', 'securityContext', 'runAsUser'], numeric], ['group', [...at, 'spec', 'securityContext', 'runAsGroup'], numeric], ['files', [...at, 'spec', 'securityContext', 'fsGroup'], numeric]
    ]
    for (const [key, path, to] of plain) if (differs(key)) set(path, to(advanced[key] as string))
    if (differs('account')) for (const field of ['serviceAccountName', ...template.spec?.serviceAccount ? ['serviceAccount'] : []]) set([...at, 'spec', field], advanced.account.trim() || undefined)
    if (differs('hostNetwork')) set([...at, 'spec', 'hostNetwork'], advanced.hostNetwork || undefined)
    if (differs('nonRoot')) set([...at, 'spec', 'securityContext', 'runAsNonRoot'], advanced.nonRoot || undefined)
    if (!same(filled(advanced.podLabels), filled(was.advanced.podLabels))) set([...at, 'metadata', 'labels'], mapOf(template.metadata?.labels, advanced.podLabels))
    if (!same(filled(advanced.podAnnotations), filled(was.advanced.podAnnotations))) set([...at, 'metadata', 'annotations'], mapOf(template.metadata?.annotations, advanced.podAnnotations))
    if (!same(filled(advanced.nodes), filled(was.advanced.nodes))) set([...at, 'spec', 'nodeSelector'], filled(advanced.nodes).length ? Object.fromEntries(filled(advanced.nodes).map(({name, value}: Pair) => [name.trim(), value.trim()])) : undefined)
    const secrets = (names: string[]): string[] => names.map((name: string) => name.trim()).filter(Boolean)
    if (!same(secrets(draft.pullSecrets), secrets(before.pullSecrets))) set([...at, 'spec', 'imagePullSecrets'], secrets(draft.pullSecrets).length ? secrets(draft.pullSecrets).map((name: string) => ({name})) : undefined)
    if (!same(bare(advanced.tolerations), bare(was.advanced.tolerations))) set([...at, 'spec', 'tolerations'], advanced.tolerations.length ? advanced.tolerations.map(({key, operator, value, effect, seconds, origin}: TolerationEntry) => having(origin, {key: key.trim(), operator, value: operator === 'Exists' ? undefined : value.trim(), effect, tolerationSeconds: numeric(seconds)})) : undefined)
    return next
}

function serviceOf({name, type, headless, sticky, ports, origin}: ServiceEntry, namespace: string, selector: Record<string, string>): KubeObject {
    const before: ServiceEntry | undefined = origin && serviceDraft(origin)
    const all = ports.filter(({port}: ServicePort) => port.trim()).map((each: ServicePort) => {
        const was: ServicePort | undefined = before?.ports.find((one: ServicePort) => one.origin === each.origin)
        if (was && same(bare([was]), bare([each])) && (type !== 'ClusterIP' || !each.nodePort)) return each.origin!
        return having(each.origin, {name: each.name.trim(), protocol: each.protocol, port: Number(each.port), targetPort: numeric(each.target) ?? Number(each.port), nodePort: type === 'ClusterIP' ? undefined : numeric(each.nodePort)})!
    })
    if (!origin) {
        return {apiVersion: 'v1', kind: 'Service', metadata: {name: name.trim(), namespace}, spec: {selector, type, ports: all, ...headless ? {clusterIP: 'None'} : {}, ...sticky ? {sessionAffinity: 'ClientIP'} : {}}} as KubeObject
    }
    let next: KubeObject = origin
    if (!same(all, origin.spec?.ports ?? [])) next = setAt(next, ['spec', 'ports'], all)
    if (type !== before!.type) next = setAt(next, ['spec', 'type'], type)
    if (sticky !== before!.sticky) {
        next = setAt(next, ['spec', 'sessionAffinity'], sticky ? 'ClientIP' : 'None')
        if (!sticky) next = setAt(next, ['spec', 'sessionAffinityConfig'], undefined)
    }
    return next
}

function pathOf(entry: PathEntry): RawPath {
    const {path, type, service, port, origin} = entry
    if (origin && (origin.backend?.resource || same(bare([pathDraft(origin)]), bare([entry])))) return origin
    const target: number | string | undefined = numeric(port)
    return {...origin, path: path.trim() || '/', pathType: type, backend: {service: {name: service.trim(), port: typeof target === 'number' ? {number: target} : {name: target}}}}
}

function ingressOf({name, className, rules, tls, origin}: IngressEntry, namespace: string): KubeObject {
    const before: IngressEntry | undefined = origin && ingressDraft(origin)
    const all = rules.map(({host, paths, origin: rule}: RuleEntry) => {
        const built: RawPath[] = paths.map(pathOf)
        if (rule && (rule.host ?? '') === host && same(built, rule.http?.paths ?? [])) return rule
        return {...having(rule, {host: host.trim(), http: undefined}), http: {...rule?.http, paths: built}}
    })
    const certificates = tls.filter(({hosts, secret}) => hosts.trim() || secret.trim()).map(({hosts, secret, origin: entry}) => {
        const was = entry as { hosts?: string[], secretName?: string } | undefined
        return was && (was.hosts ?? []).join(', ') === hosts && (was.secretName ?? '') === secret ? was : having(was, {hosts: hosts.split(/[\s,，]+/).filter(Boolean), secretName: secret.trim()})!
    })
    if (!origin) {
        return {apiVersion: 'networking.k8s.io/v1', kind: 'Ingress', metadata: {name: name.trim(), namespace}, spec: {...className.trim() ? {ingressClassName: className.trim()} : {}, rules: all, ...certificates.length ? {tls: certificates} : {}}} as KubeObject
    }
    let next: KubeObject = origin
    if (!same(all, origin.spec?.rules ?? [])) next = setAt(next, ['spec', 'rules'], all.length ? all : undefined)
    if (!same(certificates, origin.spec?.tls ?? [])) next = setAt(next, ['spec', 'tls'], certificates.length ? certificates : undefined)
    if (className !== before!.className) next = setAt(next, ['spec', 'ingressClassName'], className.trim() || undefined)
    return next
}

/**
 * One object that saving touches
 */
export type SaveStep = { what: 'create', kind: string, name: string, object: KubeObject } | { what: 'change', kind: string, name: string, from: KubeObject, to: KubeObject } | { what: 'remove', kind: string, name: string, object: KubeObject }

/**
 * Everything that has to be done for a draft, in the order in which it is done: what others need comes first, and what is
 * taken away goes last
 */
export function stepsOf(bundle: Bundle, kind: Kind, draft: Draft, before: Draft): SaveStep[] {
    const {workload} = bundle
    const next: KubeObject = workloadOf(workload, kind, draft, before)
    //The labels of the pods may have been changed as well: a new Service goes by those that cannot
    const selector: Record<string, string> = workload.spec?.selector?.matchLabels ?? templateIn(workload, kind).metadata?.labels ?? {}
    return around(draft, before, workload.metadata.namespace ?? '', selector, same(workload, next) ? [] : [{what: 'change', kind, name: workload.metadata.name, from: workload, to: next}])
}

/**
 * The steps for what a workload needs, for itself, and for what leads to it
 */
function around(draft: Draft, before: Draft, namespace: string, selector: Record<string, string>, itself: SaveStep[]): SaveStep[] {
    const steps: SaveStep[] = []
    const change = (from: KubeObject, to: KubeObject, of: string): void => {
        if (!same(from, to)) steps.push({what: 'change', kind: of, name: from.metadata.name, from, to})
    }
    for (const {kind: each, source, size} of draft.volumes) if (each === 'newClaim') steps.push({
        what: 'create', kind: 'PersistentVolumeClaim', name: source.trim(),
        object: {apiVersion: 'v1', kind: 'PersistentVolumeClaim', metadata: {name: source.trim(), namespace}, spec: {accessModes: ['ReadWriteOnce'], resources: {requests: {storage: `${size}Gi`}}}} as KubeObject
    })
    steps.push(...itself)
    for (const service of draft.services) {
        const object: KubeObject = serviceOf(service, namespace, selector)
        if (service.origin) change(service.origin, object, 'Service')
        else steps.push({what: 'create', kind: 'Service', name: object.metadata.name, object})
    }
    for (const ingress of draft.ingresses) {
        const object: KubeObject = ingressOf(ingress, namespace)
        if (ingress.origin) change(ingress.origin, object, 'Ingress')
        else steps.push({what: 'create', kind: 'Ingress', name: object.metadata.name, object})
    }
    const gone = (kindName: string, all: { key: string, origin?: KubeObject }[], now: { key: string }[]): void => {
        for (const {key, origin} of all) if (origin && !now.some((each) => each.key === key)) steps.push({what: 'remove', kind: kindName, name: origin.metadata.name, object: origin})
    }
    gone('Ingress', before.ingresses, draft.ingresses)
    gone('Service', before.services, draft.services)
    return steps
}

/**
 * The label that a new workload is found by, and its pods
 */
export const NAMED: string = 'app.kubernetes.io/name'

export const CREATABLE: readonly Kind[] = ['Deployment', 'StatefulSet', 'DaemonSet', 'CronJob', 'Job']

export const STRATEGIES: Record<Kind, readonly string[]> = {Deployment: ['RollingUpdate', 'Recreate'], StatefulSet: ['RollingUpdate', 'OnDelete'], DaemonSet: ['RollingUpdate', 'OnDelete'], CronJob: [], Job: []}

/**
 * A workload with nothing in it: what the form for a new one is made of
 */
export function skeletonOf(kind: Kind, namespace: string): KubeObject {
    const template: object = {metadata: {}, spec: {containers: [], ...isTimed(kind) ? {restartPolicy: 'OnFailure'} : {}}}
    return {
        apiVersion: isTimed(kind) ? 'batch/v1' : 'apps/v1', kind, metadata: {name: '', namespace},
        spec: kind === 'CronJob' ? {schedule: '', jobTemplate: {spec: {template}}} : kind === 'Job' ? {template} : {...kind === 'DaemonSet' ? {} : {replicas: 1}, selector: {matchLabels: {}}, template}
    } as KubeObject
}

const emptyOf = (kind: Kind, namespace: string): Bundle => ({workload: skeletonOf(kind, namespace), services: [], ingresses: []})

/**
 * What the form for a new workload begins with: one container, to be filled in
 */
export function newDraft(): Draft {
    const key: string = newKey()
    return {...draftFrom(emptyOf('Deployment', ''), 'Deployment'), containers: [{key, init: false, name: '', draft: draftOf({name: ''})}]}
}

/**
 * The draft as it counts for a kind. What was typed for another kind is kept until something is changed, but neither shown nor
 * sent
 */
export function fitted(draft: Draft, kind: Kind): Draft {
    const {basic, advanced} = draft
    const timed: boolean = isTimed(kind)
    const counted: boolean = kind === 'Deployment' || kind === 'StatefulSet'
    const whole: boolean = kind === 'StatefulSet'
    return {
        ...draft,
        basic: {
            ...basic, ...counted ? {} : {replicas: 1}, ...kind === 'CronJob' ? {} : {schedule: '', zone: '', overlap: 'Allow', suspended: false},
            ...timed ? {restart: basic.restart === 'Always' ? 'OnFailure' : basic.restart} : {restart: 'Always', retries: '', completions: '', parallelism: ''}
        },
        advanced: {
            ...advanced, strategy: STRATEGIES[kind].includes(advanced.strategy) ? advanced.strategy : 'RollingUpdate',
            ...timed || whole ? {surge: '', unavailable: ''} : {}, ...whole ? {} : {partition: ''}, ...kind === 'Deployment' ? {} : {deadline: ''}, ...timed ? {ready: '', history: ''} : {}
        },
        volumes: whole ? draft.volumes : draft.volumes.map((volume: VolumeEntry) => volume.kind === 'newTemplate' ? {...volume, kind: 'newClaim'} : volume),
        //Nobody calls what runs by itself and ends
        ...timed ? {services: [], ingresses: []} : {}
    }
}

/**
 * The name a new claim gets when nobody gives it one
 */
export const claimName = (workload: string, volume: string): string => workload.trim() && volume.trim() ? `${workload.trim()}-${volume.trim()}` : ''

/**
 * What was left empty and can be known from the name of the new workload: the names of its first container, of its claims, of
 * its Service and of its entry
 */
function completed(draft: Draft, workload: string): Draft {
    const name: string = workload.trim()
    const first: string | undefined = draft.containers.find(({init}: ContainerEntry) => !init)?.key
    const services: ServiceEntry[] = draft.services.map((service: ServiceEntry, i: number) => i || service.name.trim() ? service : {...service, name})
    return {
        ...draft, services,
        containers: draft.containers.map((entry: ContainerEntry) => entry.key === first && !entry.name.trim() ? {...entry, name} : entry),
        volumes: draft.volumes.map((volume: VolumeEntry) => volume.kind === 'newClaim' && !volume.source.trim() ? {...volume, source: claimName(name, volume.name)} : volume),
        ingresses: draft.ingresses.map((ingress: IngressEntry, i: number) => ({
            ...ingress, name: i || ingress.name.trim() ? ingress.name : name,
            rules: ingress.rules.map((rule: RuleEntry) => ({...rule, paths: rule.paths.map((path: PathEntry) => path.service.trim() ? path : {...path, service: services[0]?.name ?? ''})}))
        }))
    }
}

/**
 * Everything that has to be made for a new workload, in the order in which it is made
 */
export function creationOf(kind: Kind, namespace: string, name: string, typed: Draft): SaveStep[] {
    const empty: Bundle = emptyOf(kind, namespace)
    const before: Draft = draftFrom(empty, kind)
    const draft: Draft = completed(fitted(typed, kind), name)
    const own: Record<string, string> = {[NAMED]: name.trim()}
    let workload: KubeObject = workloadOf(empty.workload, kind, draft, before)
    for (const path of [['metadata', 'labels'], [...templateOf(kind), 'metadata', 'labels']]) workload = setAt(workload, path, {...own, ...valueAt(workload, path) as object | undefined})
    workload = {...workload, metadata: {...workload.metadata, name: name.trim()}}
    if (workload.spec?.selector) workload = setAt(workload, ['spec', 'selector', 'matchLabels'], own)
    if (kind === 'StatefulSet') {
        const claims: object[] = draft.volumes.filter((volume: VolumeEntry) => volume.kind === 'newTemplate').map((volume: VolumeEntry) => ({metadata: {name: volume.name.trim()}, spec: {accessModes: ['ReadWriteOnce'], resources: {requests: {storage: `${volume.size}Gi`}}}}))
        //The pods get names of their own in the DNS by a Service without an address
        const headless: ServiceEntry | undefined = draft.services.find((service: ServiceEntry) => service.headless)
        workload = setAt(setAt(workload, ['spec', 'volumeClaimTemplates'], claims.length ? claims : undefined), ['spec', 'serviceName'], headless?.name.trim())
    }
    return around(draft, before, namespace, own, [{what: 'create', kind, name: name.trim(), object: workload}])
}

export type Part = 'basic' | 'containers' | 'storage' | 'advanced' | 'network'

export type Problem = 'required' | 'name' | 'port' | 'quantity' | 'variable' | 'twice' | 'mount' | 'number' | 'share' | 'host' | 'path' | 'nodePort' | 'unknownService' | 'noMount' | 'selector' | 'unportable'

/**
 * A problem of a field: <part>|<which one>|<field>
 */
export type Problems = Record<string, Problem>

const NAME: RegExp = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/

/**
 * An amount as Kubernetes writes it
 */
const QUANTITY: RegExp = /^(\d+(?:\.\d+)?)(m|k|M|G|T|Ki|Mi|Gi|Ti)?$/

/**
 * The name of an environment variable
 */
const VARIABLE: RegExp = /^[A-Za-z_][\w.-]*$/

const LABEL: RegExp = /^([a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?\/)?[A-Za-z0-9]([\w.-]{0,61}[A-Za-z0-9])?$/
const LABEL_VALUE: RegExp = /^([A-Za-z0-9]([\w.-]{0,61}[A-Za-z0-9])?)?$/
const HOST: RegExp = /^(\*\.)?[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/

const isPort = (value: string): boolean => /^\d{1,5}$/.test(value.trim()) && Number(value) >= 1 && Number(value) <= 65535
const isPortName = (value: string): boolean => /^(?=.*[a-z])[a-z0-9]([a-z0-9-]{0,13}[a-z0-9])?$/.test(value.trim())

/**
 * What cannot be sent. Kubernetes judges the rest, and what it has taken before is not judged here
 * @param draft
 * @param before the draft the editor was opened with
 */
export function problemsIn(draft: Draft, before: Draft, bundle: Bundle, kind: Kind): Problems {
    const known: Problems = judge(before, bundle, kind)
    return Object.fromEntries(Object.entries(judge(draft, bundle, kind)).filter(([field, problem]: [string, Problem]) => known[field] !== problem))
}

/**
 * What is wrong with a new workload. Nothing was there before that could excuse it
 * @param bundle the names that are taken in the namespace
 */
export function problemsInNew(typed: Draft, bundle: Bundle, kind: Kind, name: string): Problems {
    const draft: Draft = completed(fitted(typed, kind), name)
    const found: Problems = judge(draft, bundle, kind)
    if (!bundle.workload.metadata.namespace) found['basic|namespace|'] = 'required'
    if (!NAME.test(name.trim())) found['basic|name|'] = name.trim() ? 'name' : 'required'
    const twice = (part: Part, field: string, pairs: Pair[]): void => pairs.forEach((pair: Pair, i: number) => {
        if (pair.name.trim() === NAMED) found[`${part}|${field}|${i}`] = 'twice'
    })
    twice('basic', 'labels', draft.basic.labels)
    twice('advanced', 'podLabels', draft.advanced.podLabels)
    return found
}

function judge(draft: Draft, bundle: Bundle, kind: Kind): Problems {
    const found: Problems = {}
    const say = (part: Part, which: string | number, field: string, problem: Problem): void => void (found[`${part}|${which}|${field}`] ??= problem)
    const pairs = (part: Part, field: string, all: Pair[], label: boolean): void => all.forEach(({name, value}: Pair, i: number) => {
        if (!name.trim()) {
            if (value) say(part, field, String(i), 'required')
        } else if (!LABEL.test(name.trim()) || label && !LABEL_VALUE.test(value.trim())) say(part, field, String(i), 'variable')
        else if (all.findIndex((each: Pair) => each.name.trim() === name.trim()) !== i) say(part, field, String(i), 'twice')
    })
    pairs('basic', 'labels', draft.basic.labels, true)
    pairs('basic', 'annotations', draft.basic.annotations, false)
    if (kind === 'CronJob' && draft.basic.schedule.trim().split(/\s+/).length !== 5 && !draft.basic.schedule.trim().startsWith('@')) say('basic', 'schedule', '', 'required')
    for (const field of ['retries', 'completions', 'parallelism'] as const) if (draft.basic[field].trim() && !/^\d+$/.test(draft.basic[field].trim())) say('basic', field, '', 'number')

    if (!draft.containers.some(({init}: ContainerEntry) => !init)) say('containers', 'all', '', 'required')
    draft.containers.forEach(({key, name, origin, draft: each}: ContainerEntry, i: number) => {
        const tell = (field: string, problem: Problem): void => say('containers', key, field, problem)
        if (!NAME.test(name.trim())) tell('name', name.trim() ? 'name' : 'required')
        else if (draft.containers.findIndex((other: ContainerEntry) => other.name.trim() === name.trim()) !== i) tell('name', 'twice')
        if (!each.image.trim()) tell('image', 'required')
        for (const field of ['cpuRequest', 'cpuLimit', 'memoryRequest', 'memoryLimit'] as const) if (each[field].trim() && !QUANTITY.test(each[field].trim())) tell(field, 'quantity')
        if (each.user.trim() && !/^\d+$/.test(each.user.trim())) tell('user', 'number')
        each.env.forEach((variable: Variable, n: number) => {
            const called: string = variable.name.trim()
            //What was there before is not judged: Kubernetes has taken it already
            if (variable.origin?.name === called) {
                if ((variable.kind === 'configMap' || variable.kind === 'secret') && (!variable.from.trim() || !variable.key.trim())) tell(`env.${n}`, 'required')
                return
            }
            if (!called) {
                if (variable.value || variable.from || variable.origin) tell(`env.${n}`, 'required')
            } else if (!VARIABLE.test(called)) tell(`env.${n}`, 'variable')
            else if (each.env.findIndex((other: Variable) => other.name.trim() === called) !== n) tell(`env.${n}`, 'twice')
            else if ((variable.kind === 'configMap' || variable.kind === 'secret') && (!variable.from.trim() || !variable.key.trim())) tell(`env.${n}`, 'required')
        })
        each.ports.forEach(({port, name: called}: Port, n: number) => {
            if ((port.trim() || called.trim()) && !isPort(port)) tell(`port.${n}`, 'port')
            else if (called.trim() && !isPortName(called)) tell(`port.${n}`, 'unportable')
        })
        for (const probe of PROBES) {
            const {kind: way, port, command} = each.probes[probe]
            if ((way === 'http' || way === 'tcp') && !isPort(port) && !isPortName(port)) tell(probe, port.trim() ? 'port' : 'required')
            if (way === 'exec' && !command.some((word: string) => word)) tell(probe, 'required')
        }
        void origin
    })
    draft.volumes.forEach(({key, name, kind: way, source}: VolumeEntry, i: number) => {
        if (way === 'template') return
        if (!NAME.test(name.trim())) say('storage', key, 'name', name.trim() ? 'name' : 'required')
        else if (draft.volumes.findIndex((other: VolumeEntry) => other.name.trim() === name.trim()) !== i) say('storage', key, 'name', 'twice')
        if (way !== 'emptyDir' && way !== 'newTemplate' && way !== 'other' && !source.trim()) say('storage', key, 'source', 'required')
        else if (way === 'newClaim' && !NAME.test(source.trim())) say('storage', key, 'source', 'name')
        else if (way === 'hostPath' && !source.trim().startsWith('/')) say('storage', key, 'source', 'mount')
    })
    draft.mounts.forEach(({container, path}: MountEntry, i: number) => {
        if (!/^\/[^:]*$/.test(path.trim())) say('storage', 'mount', String(i), path.trim() ? 'mount' : 'required')
        else if (draft.mounts.findIndex((other: MountEntry) => other.container === container && other.path.trim() === path.trim()) !== i) say('storage', 'mount', String(i), 'twice')
    })
    const {advanced} = draft
    for (const field of ['ready', 'deadline', 'history', 'grace', 'user', 'group', 'files', 'partition'] as const) if (advanced[field].trim() && !/^\d+$/.test(advanced[field].trim())) say('advanced', field, '', 'number')
    for (const field of ['surge', 'unavailable'] as const) if (advanced[field].trim() && !/^\d+%?$/.test(advanced[field].trim())) say('advanced', field, '', 'share')
    pairs('advanced', 'podLabels', advanced.podLabels, true)
    pairs('advanced', 'podAnnotations', advanced.podAnnotations, false)
    pairs('advanced', 'nodes', advanced.nodes, true)
    //The workload would not find its own pods any more
    const labels: Record<string, string> = Object.fromEntries(advanced.podLabels.map(({name, value}: Pair) => [name.trim(), value]))
    if (Object.entries((bundle.workload.spec?.selector?.matchLabels ?? {}) as Record<string, string>).some(([name, value]) => !isOurs(name) && labels[name] !== value)) say('advanced', 'podLabels', 'all', 'selector')
    advanced.tolerations.forEach(({key, operator, seconds}: TolerationEntry, i: number) => {
        if (!key.trim() && operator !== 'Exists') say('advanced', 'tolerations', String(i), 'required')
        if (seconds.trim() && !/^\d+$/.test(seconds.trim())) say('advanced', 'tolerations', String(i), 'number')
    })
    const services: ReadonlySet<string> = new Set([...bundle.services.map(({metadata}: KubeObject) => metadata.name), ...draft.services.map(({name}: ServiceEntry) => name.trim())])
    draft.services.forEach(({key, name, origin, ports, type}: ServiceEntry) => {
        if (!origin && !/^[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/.test(name.trim())) say('network', key, 'name', name.trim() ? 'name' : 'required')
        else if (!origin && (bundle.services.some(({metadata}: KubeObject) => metadata.name === name.trim()) || draft.services.filter((other: ServiceEntry) => other.name.trim() === name.trim()).length > 1)) say('network', key, 'name', 'twice')
        if (!ports.some(({port}: ServicePort) => port.trim())) say('network', key, 'port.0', 'required')
        ports.forEach(({name: called, port, target, nodePort, protocol}: ServicePort, i: number) => {
            if (port.trim() ? !isPort(port) : !!target.trim()) say('network', key, `port.${i}`, 'port')
            else if (target.trim() && !isPort(target) && !isPortName(target)) say('network', key, `port.${i}`, 'port')
            else if (type !== 'ClusterIP' && nodePort.trim() && !(isPort(nodePort) && Number(nodePort) >= 30000 && Number(nodePort) <= 32767)) say('network', key, `port.${i}`, 'nodePort')
            else if (ports.filter((other: ServicePort) => other.port.trim()).length > 1 && !called.trim()) say('network', key, `port.${i}`, 'required')
            else if (port.trim() && ports.findIndex((other: ServicePort) => other.port.trim() === port.trim() && other.protocol === protocol || !!called.trim() && other.name.trim() === called.trim()) !== i) say('network', key, `port.${i}`, 'twice')
        })
    })
    draft.ingresses.forEach(({key, name, origin, rules}: IngressEntry) => {
        if (!origin && !NAME.test(name.trim())) say('network', key, 'name', name.trim() ? 'name' : 'required')
        else if (!origin && bundle.ingresses.some(({metadata}: KubeObject) => metadata.name === name.trim())) say('network', key, 'name', 'twice')
        if (!rules.length) say('network', key, 'rules', 'required')
        rules.forEach(({host, paths, origin: rule}: RuleEntry, r: number) => {
            if (host.trim() && !HOST.test(host.trim())) say('network', key, `host.${r}`, 'host')
            //A rule without a path leads to the backend for the rest
            if (!paths.length && !rule) say('network', key, `host.${r}`, 'required')
            paths.forEach(({path, service, port, origin: was}: PathEntry, p: number) => {
                if (was?.backend?.resource) return
                if (!path.trim().startsWith('/')) say('network', key, `path.${r}.${p}`, 'path')
                else if (!services.has(service.trim())) say('network', key, `path.${r}.${p}`, service.trim() ? 'unknownService' : 'required')
                else if (!isPort(port) && !isPortName(port)) say('network', key, `path.${r}.${p}`, 'port')
            })
        })
    })
    return found
}

const POD_SHOWN: ReadonlySet<string> = new Set(['containers', 'initContainers', 'volumes', 'restartPolicy', 'terminationGracePeriodSeconds', 'dnsPolicy', 'schedulerName', 'nodeSelector', 'tolerations', 'imagePullSecrets', 'serviceAccountName', 'serviceAccount', 'hostNetwork', 'securityContext'])

/**
 * What a pod template has that the editor does not show
 */
export function hiddenInPod(template: KubeObject): string[] {
    const security: string[] = Object.keys(template.spec?.securityContext ?? {}).filter((name: string) => !['runAsUser', 'runAsGroup', 'fsGroup', 'runAsNonRoot'].includes(name)).map((name: string) => `securityContext.${name}`)
    return [...Object.keys(template.spec ?? {}).filter((name: string) => !POD_SHOWN.has(name)), ...security]
}

/**
 * Whether the pods are made anew by a change
 */
export const restarts = (step: SaveStep, kind: Kind): boolean => step.what === 'change' && step.kind === kind && kind !== 'CronJob' && !same(templateIn(step.from, kind), templateIn(step.to, kind))
