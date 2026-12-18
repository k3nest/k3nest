import {DESCRIPTION, LAYER_LABEL, quantityOf, redirectsFor, type KubeObject} from 'shared/health'
import {templateOf, type Target} from '../change/orders.ts'
import {same, valueAt} from '../change/patch.ts'
import {ingressDraft, ingressOf, judgeIngress, judgeService, serviceDraft, serviceOf, type IngressEntry, type PathEntry, type RawPath, type RuleEntry, type ServiceEntry} from './entries.ts'
import {judgeRoute, routeDraft, routeOf, routesTo, type BackendEntry, type RouteEntry, type RouteRuleEntry} from './routes.ts'
import {bindingOf, ingressSteps, routeSteps, type Ways} from './secure.ts'
import {bare, filled, isOurs, isPort, isPortName, judgePairs, mapOf, NAME, newKey, numeric, pairsOf, QUANTITY, selects, setAt, text, VARIABLE, type Pair, type Part, type Problem, type Problems} from './objects.ts'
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
    routes: KubeObject[]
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
    /**
     * The claim a new one is made after, with its class and who may have it at the same time
     */
    claim?: KubeObject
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
    routes: RouteEntry[]
}

type Kind = Target['kind']

const isTimed = (kind: Kind): boolean => kind === 'CronJob' || kind === 'Job'

/**
 * Where the settings of the jobs are
 */
const jobAt = (kind: Kind): string[] => kind === 'CronJob' ? ['spec', 'jobTemplate', 'spec'] : ['spec']

const JOB_FIELDS = {retries: 'backoffLimit', completions: 'completions', parallelism: 'parallelism'} as const

const strategyAt = (kind: Kind): string => kind === 'Deployment' ? 'strategy' : 'updateStrategy'

export const templateIn = (workload: KubeObject, kind: Kind): KubeObject => (valueAt(workload, templateOf(kind)) ?? {}) as KubeObject

function volumeDraft(origin: RawVolume): VolumeEntry {
    const {name, persistentVolumeClaim, configMap, secret, emptyDir, hostPath} = origin
    const [kind, source]: [VolumeKind, string | undefined] = persistentVolumeClaim ? ['claim', persistentVolumeClaim.claimName] : configMap ? ['configMap', configMap.name] : secret ? ['secret', secret.secretName] : emptyDir ? ['emptyDir', ''] : hostPath ? ['hostPath', hostPath.path] : ['other', '']
    return {key: name, name, kind, source: source ?? '', size: 10, origin}
}

const leadsTo = ({spec}: KubeObject, names: ReadonlySet<string>): boolean => ((spec?.rules ?? []) as { http?: { paths?: RawPath[] } }[]).some(({http}) => http?.paths?.some(({backend}: RawPath) => names.has(backend?.service?.name ?? '')))

/**
 * What the editor shows of what was read
 */
export function draftFrom({workload, services, ingresses, routes}: Bundle, kind: Kind): Draft {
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
        ingresses: ingresses.filter((ingress: KubeObject) => leadsTo(ingress, names)).map(ingressDraft),
        //With the one that sends it on to HTTPS, which leads nowhere itself
        routes: routes.filter((route: KubeObject) => routesTo(route, names)).map((route: KubeObject) => routeDraft(route, 'HTTPRoute', routes.find((other: KubeObject) => redirectsFor(other) === route.metadata.name)))
    }
}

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

/**
 * One object that saving touches
 */
export type SaveStep = {
    what: 'create', kind: string, name: string, object: KubeObject
    /**
     * Another one of the same kind it belongs to, and goes with when that is deleted. Its uid is only known as it is made
     */
    owner?: string
} | { what: 'change', kind: string, name: string, from: KubeObject, to: KubeObject } | { what: 'remove', kind: string, name: string, object: KubeObject }

/**
 * Everything that has to be done for a draft, in the order in which it is done: what others need comes first, and what is
 * taken away goes last
 */
export function stepsOf(bundle: Bundle, kind: Kind, draft: Draft, before: Draft, ways: Ways = {}): SaveStep[] {
    const {workload} = bundle
    const next: KubeObject = workloadOf(workload, kind, draft, before)
    //The labels of the pods may have been changed as well: a new Service goes by those that cannot
    const selector: Record<string, string> = workload.spec?.selector?.matchLabels ?? templateIn(workload, kind).metadata?.labels ?? {}
    return around(draft, before, workload.metadata.namespace ?? '', selector, same(workload, next) ? [] : [{what: 'change', kind, name: workload.metadata.name, from: workload, to: next}], ways)
}

export const storageOf = (claim: KubeObject | undefined): string | undefined => claim?.spec?.resources?.requests?.storage

/**
 * The size of a claim in what the form counts in: GiB, at least one
 */
export function sizeOf(claim: KubeObject | undefined): number {
    const bytes: number | undefined = quantityOf(storageOf(claim))
    return bytes ? Math.max(1, Math.ceil(bytes / 1024 ** 3)) : 10
}

/**
 * A new claim: for one node at a time, of the class that is usual, or as the one it is made after
 */
function claimAs({claim, size}: VolumeEntry, name: string): Pick<KubeObject, 'metadata' | 'spec'> {
    //One that is made after another is as large as that, to the byte, until somebody says otherwise
    const storage: string = size === sizeOf(claim) ? storageOf(claim) ?? `${size}Gi` : `${size}Gi`
    if (!claim) return {metadata: {name}, spec: {accessModes: ['ReadWriteOnce'], resources: {requests: {storage}}}}
    return {metadata: {...claim.metadata, name}, spec: {...claim.spec, resources: {...claim.spec?.resources, requests: {...claim.spec?.resources?.requests, storage}}}}
}

/**
 * The steps for what a workload needs, for itself, and for what leads to it
 */
function around(draft: Draft, before: Draft, namespace: string, selector: Record<string, string>, itself: SaveStep[], ways: Ways): SaveStep[] {
    const steps: SaveStep[] = []
    const change = (from: KubeObject, to: KubeObject, of: string): void => {
        if (!same(from, to)) steps.push({what: 'change', kind: of, name: from.metadata.name, from, to})
    }
    for (const volume of draft.volumes) if (volume.kind === 'newClaim') {
        const name: string = volume.source.trim()
        const {metadata, spec} = claimAs(volume, name)
        steps.push({what: 'create', kind: 'PersistentVolumeClaim', name, object: {apiVersion: 'v1', kind: 'PersistentVolumeClaim', metadata: {...metadata, namespace}, spec} as KubeObject})
    }
    steps.push(...itself)
    for (const service of draft.services) {
        const object: KubeObject = serviceOf(service, namespace, selector)
        if (service.origin) change(service.origin, object, 'Service')
        else steps.push({what: 'create', kind: 'Service', name: object.metadata.name, object})
    }
    //The Middleware of all of them is made once
    const ingresses: SaveStep[] = draft.ingresses.flatMap((ingress: IngressEntry) => ingressSteps(ingress, ingressOf(ingress, namespace), ways))
    steps.push(...ingresses.filter((step: SaveStep, i: number) => step.kind !== 'Middleware' || ingresses.findIndex((one: SaveStep) => one.kind === 'Middleware') === i))
    for (const route of draft.routes) steps.push(...routeSteps(route, routeOf(route, namespace, bindingOf(route, ways.gates)), ways.gates))
    const gone = (kindName: string, all: { key: string, origin?: KubeObject, partner?: KubeObject }[], now: { key: string }[]): void => {
        for (const {key, origin, partner} of all) if (origin && !now.some((each) => each.key === key)) {
            //Kubernetes would take it along, but not one that was made before it knew whose it is
            if (partner) steps.push({what: 'remove', kind: kindName, name: partner.metadata.name, object: partner})
            steps.push({what: 'remove', kind: kindName, name: origin.metadata.name, object: origin})
        }
    }
    gone('HTTPRoute', before.routes, draft.routes)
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

const emptyOf = (kind: Kind, namespace: string): Bundle => ({workload: skeletonOf(kind, namespace), services: [], ingresses: [], routes: []})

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
        ...timed ? {services: [], ingresses: [], routes: []} : {}
    }
}

/**
 * The name a new claim gets when nobody gives it one
 */
export const claimName = (workload: string, volume: string): string => workload.trim() && volume.trim() ? `${workload.trim()}-${volume.trim()}` : ''

/**
 * The same for a Service: the first one is called like the workload, and those of a copy like the ones they are made after
 */
export const usualService = ({tail}: ServiceEntry, i: number, workload: string): string => workload.trim() && (tail !== undefined || !i) ? `${workload.trim()}${tail ?? ''}` : ''

/**
 * What was left empty and can be known from the name of the new workload: the names of its first container, of its claims, of
 * its Service and of its entry
 */
function completed(draft: Draft, workload: string): Draft {
    const name: string = workload.trim()
    const first: string | undefined = draft.containers.find(({init}: ContainerEntry) => !init)?.key
    const services: ServiceEntry[] = draft.services.map((service: ServiceEntry, i: number) => service.name.trim() ? service : {...service, name: usualService(service, i, name)})
    return {
        ...draft, services,
        containers: draft.containers.map((entry: ContainerEntry) => entry.key === first && !entry.name.trim() ? {...entry, name} : entry),
        volumes: draft.volumes.map((volume: VolumeEntry) => volume.kind === 'newClaim' && !volume.source.trim() ? {...volume, source: claimName(name, volume.name)} : volume),
        ingresses: draft.ingresses.map((ingress: IngressEntry, i: number) => ({
            ...ingress, name: i || ingress.name.trim() ? ingress.name : name,
            rules: ingress.rules.map((rule: RuleEntry) => ({...rule, paths: rule.paths.map((path: PathEntry) => path.service.trim() ? path : {...path, service: services[0]?.name ?? ''})}))
        })),
        routes: draft.routes.map((route: RouteEntry, i: number) => ({
            ...route, name: i || route.name.trim() ? route.name : name,
            rules: route.rules.map((rule: RouteRuleEntry) => ({...rule, backends: rule.backends.map((backend: BackendEntry) => backend.service.trim() ? backend : {...backend, service: services[0]?.name ?? ''})}))
        }))
    }
}

/**
 * The settings of pods that can mean other pods by their labels
 */
export const RULES: readonly string[] = ['affinity', 'topologySpreadConstraints']

/**
 * Put the name of the copy where its own pods are meant
 */
function named(workload: KubeObject, kind: Kind, name: string): KubeObject {
    const fill = (value: unknown): unknown => {
        if (Array.isArray(value)) return value.map(fill)
        if (typeof value !== 'object' || !value) return value
        return Object.fromEntries(Object.entries(value).map(([key, each]) => [key, key === NAMED && each === '' ? name : fill(each)]))
    }
    return RULES.reduce((next: KubeObject, field: string) => {
        const path: string[] = [...templateOf(kind), 'spec', field]
        const rules: unknown = valueAt(next, path)
        return rules ? setAt(next, path, fill(rules)) : next
    }, workload)
}

/**
 * Everything that has to be made for a new workload, in the order in which it is made
 * @param base what it is made after, when it is a copy: what the form does not know stays as it is there
 */
export function creationOf(kind: Kind, namespace: string, name: string, typed: Draft, base?: KubeObject, ways: Ways = {}): SaveStep[] {
    const empty: Bundle = base ? {workload: {...base, metadata: {...base.metadata, namespace}}, services: [], ingresses: [], routes: []} : emptyOf(kind, namespace)
    const before: Draft = fitted(draftFrom(empty, kind), kind)
    const draft: Draft = completed(fitted(typed, kind), name)
    const own: Record<string, string> = {[NAMED]: name.trim()}
    let workload: KubeObject = workloadOf(empty.workload, kind, draft, before)
    for (const path of [['metadata', 'labels'], [...templateOf(kind), 'metadata', 'labels']]) workload = setAt(workload, path, {...own, ...valueAt(workload, path) as object | undefined})
    workload = {...workload, metadata: {...workload.metadata, name: name.trim()}}
    if (base) workload = named(workload, kind, name.trim())
    if (workload.spec?.selector) workload = setAt(workload, ['spec', 'selector', 'matchLabels'], own)
    if (kind === 'StatefulSet') {
        const claims: object[] = draft.volumes.filter((volume: VolumeEntry) => volume.kind === 'newTemplate').map((volume: VolumeEntry) => claimAs(volume, volume.name.trim()))
        //The pods get names of their own in the DNS by a Service without an address
        const headless: ServiceEntry | undefined = draft.services.find((service: ServiceEntry) => service.headless)
        workload = setAt(setAt(workload, ['spec', 'volumeClaimTemplates'], claims.length ? claims : undefined), ['spec', 'serviceName'], headless?.name.trim())
    }
    return around(draft, before, namespace, own, [{what: 'create', kind, name: name.trim(), object: workload}], ways)
}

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
    const pairs = (part: Part, field: string, all: Pair[], label: boolean): void => judgePairs(all, label, (row: string, problem: Problem) => say(part, field, row, problem))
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
    const namesOf = (all: readonly KubeObject[]): string[] => all.map(({metadata}: KubeObject) => metadata.name)
    const services: ReadonlySet<string> = new Set([...namesOf(bundle.services), ...draft.services.map(({name}: ServiceEntry) => name.trim())])
    const others = (all: readonly { key: string, name: string }[], key: string): string[] => all.filter((each) => each.key !== key).map(({name}) => name.trim())
    for (const service of draft.services) judgeService(service, [...namesOf(bundle.services), ...others(draft.services, service.key)], (field: string, problem: Problem) => say('network', service.key, field, problem))
    for (const ingress of draft.ingresses) judgeIngress(ingress, [...namesOf(bundle.ingresses), ...others(draft.ingresses, ingress.key)], services, (field: string, problem: Problem) => say('network', ingress.key, field, problem))
    for (const route of draft.routes) judgeRoute(route, [...namesOf(bundle.routes), ...others(draft.routes, route.key)], services, (field: string, problem: Problem) => say('network', route.key, field, problem))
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
