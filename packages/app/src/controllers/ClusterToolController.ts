import {MCPTool} from '@lakutata/mcp'
import {Controller} from 'lakutata/com/entrypoint'
import {Inject} from 'lakutata/decorator/di'
import type {Reason} from 'shared'
import {type Attention, type ClusterData, clusterOverview, type ClusterOverview, type InstanceView, type KubeObject, LAYOUT_NAME, namespaceOverview, type NamespaceOverview, type NamespaceSummary, reasonInfo, REDIRECTOR, type WorkloadView} from 'shared/health'
import type {UsageHistory as History, UsageSeries} from 'shared/usage'
import type {ClusterApi} from '../components/ClusterApi.js'
import type {PersonalKube} from '../components/PersonalKube.js'
import type {UsageHistory} from '../components/UsageHistory.js'
import {NamespaceStatusDTO, UsageToolDTO} from '../dtos/ToolDTOs.js'
import {GatewayException} from '../exceptions/GatewayException.js'
import {KubeException} from '../exceptions/KubeException.js'
import {Gate} from '../lib/gate.js'
import {clipped, yamlOf} from '../lib/kube/readable.js'
import {requires} from '../web/access.js'
import {CurrentSession} from '../web/CurrentSession.js'
import type {Session} from '../web/types.js'

const NEVER: AbortSignal = new AbortController().signal

/**
 * Judging takes whole lists into the memory of the process that owns the virtual machines: few at a time. The others wait, as an AI asks
 * for several at once
 */
const PLACES: number = 2

const JUDGING: Gate = new Gate(PLACES, 24, 60000)

/**
 * The longest list that is read for it, in bytes
 */
const LONGEST: number = 8 * 1024 * 1024

const MOST: number = 1000

const AT_ONCE: number = 4

const GATEWAY: string = '/apis/gateway.networking.k8s.io/v1'

type Lists = Partial<Record<keyof ClusterData, string>>

const WARNINGS: string = `fieldSelector=${encodeURIComponent('type=Warning')}`

const RUNNING: string = `fieldSelector=${encodeURIComponent('status.phase!=Succeeded')}`

const EVERYWHERE: Lists = {
    namespaces: '/api/v1/namespaces', deployments: '/apis/apps/v1/deployments', statefulSets: '/apis/apps/v1/statefulsets', daemonSets: '/apis/apps/v1/daemonsets', jobs: '/apis/batch/v1/jobs', cronJobs: '/apis/batch/v1/cronjobs',
    nodes: '/api/v1/nodes', classes: '/apis/networking.k8s.io/v1/ingressclasses', gateways: `${GATEWAY}/gateways`, gatewayClasses: `${GATEWAY}/gatewayclasses`,
    redirectors: `/apis/traefik.io/v1alpha1/middlewares?fieldSelector=${encodeURIComponent(`metadata.name=${REDIRECTOR}`)}`, layouts: `/api/v1/configmaps?fieldSelector=${encodeURIComponent(`metadata.name=${LAYOUT_NAME}`)}`
}

const within = (namespace: string): Lists => {
    const core: string = `/api/v1/namespaces/${namespace}`
    return {
        pods: `${core}/pods?${RUNNING}`, services: `${core}/services`, ingresses: `/apis/networking.k8s.io/v1/namespaces/${namespace}/ingresses`, claims: `${core}/persistentvolumeclaims`, warnings: `${core}/events?${WARNINGS}`,
        quotas: `${core}/resourcequotas`, podMetrics: `/apis/metrics.k8s.io/v1beta1/namespaces/${namespace}/pods`, routes: `${GATEWAY}/namespaces/${namespace}/httproutes`
    }
}

/**
 * Why, in words an AI can work with: the code of k3nest, what it means, and what Kubernetes has said
 */
export function explained({code, params, raw}: Reason): object {
    const details: [string, string | number | undefined][] = Object.entries(params ?? {}).filter(([, value]): boolean => value !== undefined && value !== '')
    return {reason: code, ...reasonInfo(code) ? {means: reasonInfo(code)!.means} : {}, ...details.length ? {details: Object.fromEntries(details)} : {}, ...raw ? {kubernetesSays: raw.slice(0, 1500)} : {}}
}

const problemOf = ({subject, mark, reason, since, affected, changedBefore}: Attention): object => ({
    subject: `${subject.kind} ${subject.namespace ? `${subject.namespace}/` : ''}${subject.name}`, severity: mark, ...explained(reason), ...since ? {since: since} : {}, ...affected ? {workloadsAffected: affected} : {}, ...changedBefore ? {changedShortlyBefore: changedBefore} : {}
})

/**
 * What k3nest itself knows of the cluster beside its objects: what is wrong and why, as the pages judge it, and what was used over the
 * last hours
 */
export class ClusterToolController extends Controller {
    @Inject('personalKube')
    protected readonly kube: PersonalKube

    @Inject('clusterApi')
    protected readonly api: ClusterApi

    @Inject('usageHistory')
    protected readonly history: UsageHistory

    @Inject(CurrentSession)
    protected readonly current: CurrentSession

    @MCPTool('cluster_problems', {description: 'Whether the cluster works, what is wrong in it and why, and the namespaces with what runs in them. Begin here', readOnly: true, ...requires('cluster.view')})
    public async problems(): Promise<string> {
        const {state, since, reason} = this.api.state
        //This is when somebody needs an answer most: what k3nest knows without Kubernetes is with the tools for the nodes
        if (state !== 'ready') return yamlOf({kubernetesApi: {state: state, since: since, ...reason ? {reason: reason.code, details: reason.raw} : {}}, next: 'Nothing can be read from Kubernetes now. list_nodes, list_operations and operation_log still answer where K3Nest has nodes of its own'})
        const {data, missing} = await this.read({...EVERYWHERE, pods: `/api/v1/pods?${RUNNING}`, warnings: `/api/v1/events?${WARNINGS}`})
        const {total, counts, attention, namespaces}: ClusterOverview = clusterOverview(data, {now: new Date()})
        return clipped(yamlOf({
            kubernetesApi: {state: state, since: since}, workloads: {total: total, ...counts}, problems: attention.length ? attention.map(problemOf) : 'none',
            namespaces: namespaces.map(({name, total: all, mark, needy, system}: NamespaceSummary): object => ({name: name, workloads: all, state: mark, ...needy ? {needAttention: needy} : {}, ...system ? {system: true} : {}})),
            ...missing.length ? {notRead: missing} : {}
        }), 'ask for one namespace with namespace_status')
    }

    @MCPTool('namespace_status', NamespaceStatusDTO, {description: 'The workloads of a namespace with their state, what is wrong with them and why, how they are reached, their claims, and what they use', readOnly: true, ...requires('cluster.view')})
    public async status({namespace}: NamespaceStatusDTO): Promise<string> {
        const {data, missing} = await this.read({...EVERYWHERE, ...within(namespace)})
        if (data.namespaces && !data.namespaces.some(({metadata}: KubeObject): boolean => metadata.name === namespace)) return `There is no namespace ${namespace}.`
        const {groups, attention, entries, claims, usage}: NamespaceOverview = namespaceOverview(data, namespace, {now: new Date(), grouping: 'kind'})
        const lineOf = ({kind, name, mark, ready, wanted, images, reason, since, nodes, changedAt}: WorkloadView | InstanceView & { changedAt?: string, images?: string[] }): object => ({
            workload: `${kind} ${name}`, state: mark, ready: `${ready}/${wanted}`, ...images?.length ? {images: images} : {}, ...nodes?.length ? {nodes: nodes} : {}, ...changedAt ? {changedAt: changedAt} : {}, ...reason ? {reason: reason.code, ...since ? {since: since} : {}} : {}
        })
        return clipped(yamlOf({
            problems: attention.length ? attention.map(problemOf) : 'none',
            workloads: groups.flatMap(({workloads, instances = []}): object[] => [...workloads, ...instances].map(lineOf)),
            ...entries.length ? {entries: entries} : {}, ...claims.length ? {claims: claims} : {}, ...usage ? {usage: usage} : {}, ...missing.length ? {notRead: missing} : {}
        }), 'read single objects with kubernetes_read')
    }

    @MCPTool('usage_history', UsageToolDTO, {description: 'The CPU and the memory that nodes, or the pods of a namespace, have used over the last hours: now, on average, at most, and a value for each quarter of an hour', readOnly: true, ...requires('cluster.view')})
    public async usage({namespace}: UsageToolDTO): Promise<string> {
        const history: History = namespace ? this.history.pods(namespace, undefined) : this.history.nodes()
        const names: string[] = Object.keys(history.series).sort()
        if (!names.length) return 'Nothing was measured: metrics-server does not answer, or there is nothing.'
        const minutes: number = Math.round((history.at.at(-1)! - history.at[0]) / 60000)
        return clipped(yamlOf({measuredFor: `${minutes} minutes, until ${new Date(history.at.at(-1)!).toISOString()}`, units: {cpu: 'millicores', memory: 'MiB'}, [namespace ? 'pods' : 'nodes']: Object.fromEntries(names.map((name: string): [string, object] => [name, summaryOf(history.series[name], history.every)]))}), 'ask for a namespace with fewer pods')
    }

    /**
     * Read lists, a few at a time. One that cannot be read is named, as its absence is not the same as that there is nothing. Many
     * clusters have no Gateway API, no Traefik and no metrics: that is not worth a word
     */
    protected async read(lists: Lists): Promise<{ data: ClusterData, missing: string[] }> {
        const read = await JUDGING.pass((): Promise<{ data: ClusterData, missing: string[] }> => this.readNow(lists), this.signal)
        if (!read) throw new GatewayException('E_LIMIT', 'Too much is open at the same time: {what}', {what: 'judgements', limit: PLACES})
        return read
    }

    protected async readNow(lists: Lists): Promise<{ data: ClusterData, missing: string[] }> {
        const session: Session = this.current.session
        const data: Partial<Record<keyof ClusterData, KubeObject[]>> = {}
        const missing: string[] = []
        const waiting: [keyof ClusterData, string][] = Object.entries(lists) as [keyof ClusterData, string][]
        const work = async (): Promise<void> => {
            for (let next = waiting.shift(); next; next = waiting.shift()) {
                const [name, path] = next
                try {
                    const {value} = await this.kube.json<{ items?: KubeObject[], metadata?: { continue?: string } }>(session, {url: `${path}${path.includes('?') ? '&' : '?'}limit=${MOST}`, longest: LONGEST}, this.signal ?? NEVER)
                    data[name] = value.items ?? []
                    if (value.metadata?.continue) missing.push(`${name}: only the first ${MOST}`)
                } catch (error) {
                    const tooLong: boolean = error instanceof GatewayException && error.errno === 'E_CLUSTER_ANSWER'
                    if (!(error instanceof KubeException) && !tooLong) throw error
                    if ((error as KubeException).code !== 404 && name !== 'podMetrics') missing.push(`${name}: ${(error as Error).message}`)
                }
            }
        }
        //All have to end before somebody else gets the place, also when one fails
        const ends: PromiseSettledResult<void>[] = await Promise.allSettled(Array.from({length: AT_ONCE}, work))
        for (const end of ends) if (end.status === 'rejected') throw end.reason
        return {data: data as ClusterData, missing: missing}
    }
}

const QUARTER: number = 900000

/**
 * The numbers of one pod or node, in the units people speak of
 */
function summaryOf({cpu, memory}: UsageSeries, every: number): object {
    const step: number = Math.max(1, Math.round(QUARTER / every))
    const of = (values: (number | null)[], unit: number): object => {
        const known: number[] = values.filter((value): value is number => value !== null)
        if (!known.length) return {now: null}
        const rounded = (value: number): number => Math.round(value * unit * 10) / 10
        const mean = (some: number[]): number | null => some.length ? rounded(some.reduce((sum: number, value: number): number => sum + value, 0) / some.length) : null
        //From the end, so that the last one is of now
        const quarters: (number | null)[] = []
        for (let end: number = values.length; end > 0; end -= step) quarters.unshift(mean(values.slice(Math.max(0, end - step), end).filter((value): value is number => value !== null)))
        return {now: values.at(-1) === null ? null : rounded(values.at(-1)!), average: mean(known), most: rounded(Math.max(...known)), quarters: quarters.join(' ')}
    }
    return {cpu: of(cpu, 1000), memory: of(memory, 1 / 1024 / 1024)}
}
