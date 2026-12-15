import {byName} from './kube.js'
import {because, type Judgement} from './reasons.js'
import type {EntryView, KubeObject, Mark, WorkloadView} from './types.js'
import {balancedServiceOf, replicasOf, type Replicas} from './workloads.js'

/**
 * Whether a Service selects pods with these labels
 * @param service
 * @param labels
 */
export function selects(service: KubeObject, labels: Record<string, string> | undefined): boolean {
    const wanted: [string, string][] = Object.entries(service.spec?.selector ?? {})
    return wanted.length > 0 && wanted.every(([name, value]: [string, string]): boolean => labels?.[name] === value)
}

/**
 * What stands behind a Service
 */
export interface Backend {
    service: KubeObject
    /**
     * The workloads whose pods it selects, by name
     */
    workloads: WorkloadView[]
    /**
     * Whether it selects a pod that belongs to no workload, and whether one of them is ready
     */
    loose: boolean
    looseReady: boolean
}

/**
 * Judge what stands behind a Service. Something that serves is all right here, also when not all of it does: that is told
 * of the workload
 * @param backend
 * @param certain whether all that a Service could select is loaded
 */
export function judgeBackend({service, workloads, loose, looseReady}: Backend, certain: boolean): Judgement {
    const name: string = service.metadata.name
    if (looseReady || workloads.some((workload: WorkloadView): boolean => workload.ready > 0)) return {mark: 'ok'}
    if (workloads.length) {
        //The one that could serve soonest: as bad as the least bad one
        const order: Mark[] = ['progress', 'ok', 'warning', 'unknown', 'failed', 'idle']
        const [first]: WorkloadView[] = [...workloads].sort((a: WorkloadView, b: WorkloadView): number => order.indexOf(a.mark) - order.indexOf(b.mark))
        return {mark: first.mark, reason: first.reason, since: first.since}
    }
    if (loose) return {mark: 'warning', reason: because('probeFailing')}
    if (service.spec?.type === 'ExternalName') return {mark: 'ok'}
    if (!Object.keys(service.spec?.selector ?? {}).length || !certain) return {mark: 'unknown', reason: because('backendsUnknown', {service: name})}
    return {mark: 'warning', reason: because('serviceMatchesNothing', {service: name})}
}

/**
 * Whether k3s has opened the ports of a LoadBalancer Service on the nodes. Nothing when it has, or when something else than
 * k3s does that
 * @param service
 * @param balancers the DaemonSets of the whole cluster
 * @param lost how many nodes are gone or not there yet
 */
export function judgeBalancer(service: KubeObject, balancers: readonly KubeObject[], lost: number): Judgement | undefined {
    if (service.spec?.type !== 'LoadBalancer') return undefined
    const balancer: KubeObject | undefined = balancers.find((some: KubeObject): boolean => {
        const balanced: { namespace: string, name: string } | undefined = balancedServiceOf(some)
        return balanced?.name === service.metadata.name && balanced.namespace === service.metadata.namespace
    })
    if (!balancer) return undefined
    const {wanted, ready}: Replicas = replicasOf('DaemonSet', balancer)
    if (wanted - ready <= (ready > 0 ? lost : 0)) return undefined
    return {mark: ready > 0 ? 'warning' : 'failed', reason: because('balancerDown', {service: service.metadata.name, ready: ready, wanted: wanted})}
}

interface IngressBackend {
    service?: { name: string, port?: { number?: number, name?: string } }
}

/**
 * Judge where a path of an Ingress leads
 */
function judgeRoute(target: IngressBackend | undefined, backends: ReadonlyMap<string, Backend> | undefined, certain: boolean): Judgement {
    const name: string | undefined = target?.service?.name
    //Something else than a Service, or the Services are not loaded
    if (!name || !backends) return {mark: 'unknown', reason: because('backendsUnknown', {service: name})}
    const backend: Backend | undefined = backends.get(name)
    if (!backend) return {mark: 'failed', reason: because('serviceMissing', {service: name})}
    const {number, name: portName} = target?.service?.port ?? {}
    const ports: { port: number, name?: string }[] = backend.service.spec?.ports ?? []
    const fits: boolean = ports.some((port: { port: number, name?: string }): boolean => portName ? port.name === portName : port.port === number)
    if (!fits && (number || portName) && backend.service.spec?.type !== 'ExternalName') {
        return {mark: 'failed', reason: because('portMissing', {service: name, port: portName ?? number})}
    }
    return judgeBackend(backend, certain)
}

const USUAL_CLASS: string = 'ingressclass.kubernetes.io/is-default-class'

/**
 * Whether it is the class of an Ingress that names none
 */
export const isDefaultIngressClass = ({metadata}: KubeObject): boolean => metadata.annotations?.[USUAL_CLASS] === 'true'

/**
 * Find out whether somebody takes an Ingress. The annotation from before there were classes needs no object of that name
 * @param ingress
 * @param classes undefined when they are not loaded
 */
export function judgeClass({metadata, spec}: KubeObject, classes: readonly KubeObject[] | undefined): Judgement | undefined {
    if (!classes || metadata.annotations?.['kubernetes.io/ingress.class']) return undefined
    const wanted: string | undefined = spec?.ingressClassName
    if (classes.some((one: KubeObject): boolean => wanted ? one.metadata.name === wanted : isDefaultIngressClass(one))) return undefined
    return {mark: 'warning', reason: because('noIngressClass', {class: wanted})}
}

/**
 * An entry, and the object to blame when it does not work
 */
export interface JudgedEntry {
    view: EntryView
    judgement: Judgement
    ingress?: string
}

/**
 * The ways into a namespace from outside: the paths of the Ingresses, and the Services that are open by themselves
 * @param ingresses
 * @param backends the Services of the namespace by name; undefined when they are not loaded
 * @param balancers what judgeBalancer() found, by the name of the Service
 * @param certain whether all that a Service could select is loaded
 * @param classes the IngressClasses; undefined when they are not loaded
 */
export function entriesOf(
    ingresses: readonly KubeObject[], backends: ReadonlyMap<string, Backend> | undefined, balancers: ReadonlyMap<string, Judgement>, certain: boolean, classes?: readonly KubeObject[]
): JudgedEntry[] {
    const entries: JudgedEntry[] = []
    const add = (host: string, path: string, service: string, tls: boolean, judgement: Judgement, more: { port?: number, ingress?: string }): void => {
        const view: EntryView = {host: host, path: path, service: service, tls: tls, mark: judgement.mark}
        const workload: string | undefined = backends?.get(service)?.workloads[0]?.name
        if (workload) view.workload = workload
        if (judgement.reason) view.reason = judgement.reason
        if (more.port !== undefined) view.port = more.port
        entries.push({view: view, judgement: judgement, ingress: more.ingress})
    }
    for (const ingress of ingresses) {
        const {metadata, spec} = ingress
        //What leads nowhere does so for everybody. Otherwise nothing gets there as long as nobody takes it
        const untaken: Judgement | undefined = judgeClass(ingress, classes)
        const judged = (route: Judgement): Judgement => untaken && route.mark !== 'failed' ? untaken : route
        const secured: { hosts?: string[] }[] = spec?.tls ?? []
        const isSecured = (host: string): boolean => secured.some(({hosts}: { hosts?: string[] }): boolean => !hosts?.length
            || hosts.some((some: string): boolean => some === host || (some.startsWith('*.') && host.slice(host.indexOf('.')) === some.slice(1))))
        const route = (host: string, path: string, target: IngressBackend | undefined): void =>
            add(host, path, target?.service?.name ?? '', isSecured(host), judged(judgeRoute(target, backends, certain)), {ingress: metadata.name})
        for (const rule of spec?.rules ?? []) for (const path of rule.http?.paths ?? []) route(rule.host ?? '*', path.path ?? '/', path.backend)
        if (spec?.defaultBackend) route('*', '/', spec.defaultBackend)
    }
    for (const backend of backends?.values() ?? []) {
        const {metadata, spec, status} = backend.service
        if (spec?.type !== 'LoadBalancer' && spec?.type !== 'NodePort') continue
        const address: { ip?: string, hostname?: string } | undefined = status?.loadBalancer?.ingress?.[0]
        const judgement: Judgement = balancers.get(metadata.name) ?? judgeBackend(backend, certain)
        for (const port of spec.ports ?? []) {
            add(address?.hostname ?? address?.ip ?? '*', '', metadata.name, false, judgement, {port: spec.type === 'NodePort' ? port.nodePort : port.port})
        }
    }
    return entries.sort((a: JudgedEntry, b: JudgedEntry): number => byName(a.view.host, b.view.host) || byName(a.view.path, b.view.path)
        || (a.view.port ?? 0) - (b.view.port ?? 0) || byName(a.view.service, b.view.service) || byName(a.ingress ?? '', b.ingress ?? ''))
}
