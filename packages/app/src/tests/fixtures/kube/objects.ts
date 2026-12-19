import type {KubeObject as SharedObject} from 'shared/health'
import type {KubeStatus} from 'shared/live'

export type KubeObject = SharedObject & { metadata: { resourceVersion?: string } }

/**
 * A kind of object the fake API server knows
 */
export interface ResourceType {
    group: string
    version: string
    resource: string
    kind: string
    namespaced: boolean
    /**
     * The columns of its tables beside the name and the age: their titles and where their values come from
     */
    columns?: Record<string, (object: KubeObject) => string | number>
}

const count = (value: unknown): number => value && typeof value === 'object' ? Object.keys(value).length : 0

const type = (group: string, version: string, resource: string, kind: string, namespaced: boolean, columns?: ResourceType['columns']): ResourceType => ({group: group, version: version, resource: resource, kind: kind, namespaced: namespaced, columns: columns})

const ready = (object: KubeObject): string => `${object.status?.readyReplicas ?? 0}/${object.spec?.replicas ?? 0}`

export const TYPES: ResourceType[] = [
    type('', 'v1', 'namespaces', 'Namespace', false, {Status: (object): string => object.status?.phase ?? 'Active'}),
    type('', 'v1', 'nodes', 'Node', false, {Version: (object): string => object.status?.nodeInfo?.kubeletVersion ?? ''}),
    type('', 'v1', 'pods', 'Pod', true, {
        Ready: (object): string => {
            const containers: { ready: boolean }[] = object.status?.containerStatuses ?? []
            return `${containers.filter((container): boolean => container.ready).length}/${containers.length}`
        },
        Status: (object): string => object.status?.containerStatuses?.find((container: { state?: { waiting?: object } }): boolean => !!container.state?.waiting)?.state.waiting.reason ?? object.status?.phase ?? 'Unknown',
        Restarts: (object): number => (object.status?.containerStatuses ?? []).reduce((sum: number, container: { restartCount?: number }): number => sum + (container.restartCount ?? 0), 0)
    }),
    type('', 'v1', 'services', 'Service', true, {
        Type: (object): string => object.spec?.type ?? 'ClusterIP',
        'Cluster-IP': (object): string => object.spec?.clusterIP ?? ''
    }),
    type('', 'v1', 'configmaps', 'ConfigMap', true, {Data: (object): number => count(object.data)}),
    type('', 'v1', 'secrets', 'Secret', true, {Type: (object): string => object.type ?? 'Opaque', Data: (object): number => count(object.data)}),
    type('', 'v1', 'serviceaccounts', 'ServiceAccount', true),
    type('', 'v1', 'events', 'Event', true, {Reason: (object): string => object.reason ?? '', Message: (object): string => object.message ?? ''}),
    type('', 'v1', 'persistentvolumeclaims', 'PersistentVolumeClaim', true, {Status: (object): string => object.status?.phase ?? ''}),
    type('', 'v1', 'persistentvolumes', 'PersistentVolume', false),
    type('', 'v1', 'resourcequotas', 'ResourceQuota', true),
    type('apps', 'v1', 'deployments', 'Deployment', true, {Ready: ready}),
    type('apps', 'v1', 'statefulsets', 'StatefulSet', true, {Ready: ready}),
    type('apps', 'v1', 'daemonsets', 'DaemonSet', true),
    type('apps', 'v1', 'replicasets', 'ReplicaSet', true, {Ready: ready}),
    type('apps', 'v1', 'controllerrevisions', 'ControllerRevision', true, {Revision: (object): number => object.revision ?? 0}),
    type('batch', 'v1', 'jobs', 'Job', true),
    type('batch', 'v1', 'cronjobs', 'CronJob', true, {Schedule: (object): string => object.spec?.schedule ?? ''}),
    type('autoscaling', 'v2', 'horizontalpodautoscalers', 'HorizontalPodAutoscaler', true),
    type('networking.k8s.io', 'v1', 'ingresses', 'Ingress', true),
    type('networking.k8s.io', 'v1', 'ingressclasses', 'IngressClass', false),
    type('gateway.networking.k8s.io', 'v1', 'gatewayclasses', 'GatewayClass', false),
    type('gateway.networking.k8s.io', 'v1', 'gateways', 'Gateway', true),
    type('gateway.networking.k8s.io', 'v1', 'httproutes', 'HTTPRoute', true),
    type('gateway.networking.k8s.io', 'v1', 'grpcroutes', 'GRPCRoute', true),
    type('gateway.networking.k8s.io', 'v1', 'tlsroutes', 'TLSRoute', true),
    type('gateway.networking.k8s.io', 'v1', 'tcproutes', 'TCPRoute', true),
    type('gateway.networking.k8s.io', 'v1', 'udproutes', 'UDPRoute', true),
    type('gateway.networking.k8s.io', 'v1', 'referencegrants', 'ReferenceGrant', true),
    type('traefik.io', 'v1alpha1', 'middlewares', 'Middleware', true),
    type('storage.k8s.io', 'v1', 'storageclasses', 'StorageClass', false),
    type('metrics.k8s.io', 'v1beta1', 'pods', 'PodMetrics', true),
    type('metrics.k8s.io', 'v1beta1', 'nodes', 'NodeMetrics', false),
    type('rbac.authorization.k8s.io', 'v1', 'clusterroles', 'ClusterRole', false),
    type('rbac.authorization.k8s.io', 'v1', 'clusterrolebindings', 'ClusterRoleBinding', false),
    type('rbac.authorization.k8s.io', 'v1', 'roles', 'Role', true),
    type('rbac.authorization.k8s.io', 'v1', 'rolebindings', 'RoleBinding', true),
    type('helm.cattle.io', 'v1', 'helmcharts', 'HelmChart', true),
    type('postgresql.cnpg.io', 'v1', 'clusters', 'Cluster', true, {Status: (object): string => object.status?.phase ?? ''})
]

/**
 * An error in the form of Kubernetes
 */
export function status(code: number, reason: string, message: string, details?: object): KubeStatus {
    return {kind: 'Status', apiVersion: 'v1', status: 'Failure', message: message, reason: reason, ...(details ? {details: details} : {}), code: code}
}

/**
 * What the fake API server answers with when something is wrong
 */
export class Refusal extends Error {
    public readonly status: KubeStatus

    /**
     * @param refusal
     * @param plain whether it is told as a plain text
     */
    constructor(refusal: KubeStatus, public readonly plain: boolean = false) {
        super(refusal.message)
        this.status = refusal
    }
}

const textAt = (object: KubeObject, path: string): string => String(path.split('.').reduce((value: unknown, name: string): unknown => (value as Record<string, unknown> | undefined)?.[name], object) ?? '')

/**
 * Whether an object is chosen by a field selector and a label selector
 */
export function matches(object: KubeObject, fields: string = '', labels: string = ''): boolean {
    const given: Record<string, string> = object.metadata.labels ?? {}
    const byField: boolean = fields.split(',').filter(Boolean).every((term: string): boolean => {
        const [, path, operator, value] = term.match(/^([^=!]+)(==|!=|=)(.*)$/) ?? []
        if (!path) throw new Refusal(status(400, 'BadRequest', `invalid selector: '${term}'`))
        return (textAt(object, path) === value) !== (operator === '!=')
    })
    //A comma inside of parentheses separates values, not terms
    return byField && (labels.match(/[^,(]+(\([^)]*\))?/g) ?? []).map((term: string): string => term.trim()).every((term: string): boolean => {
        const [, name, operator, values] = term.match(/^(\S+)\s+(in|notin)\s*\(([^)]*)\)$/) ?? []
        if (name) return values.split(',').map((value: string): string => value.trim()).includes(given[name]) === (operator === 'in')
        const [, key, comparison, value] = term.match(/^([^=!]+)(==|!=|=)(.*)$/) ?? []
        if (key) return (given[key] === value) !== (comparison === '!=')
        return term.startsWith('!') ? !(term.slice(1) in given) : term in given
    })
}

/**
 * Objects as the columns of kubectl show them
 */
export function tableOf(type: ResourceType, objects: KubeObject[], includeObject: string, version: string): object {
    const columns: [string, (object: KubeObject) => string | number][] = Object.entries(type.columns ?? {})
    return {
        kind: 'Table',
        apiVersion: 'meta.k8s.io/v1',
        metadata: {resourceVersion: version},
        columnDefinitions: ['Name', ...columns.map(([name]): string => name), 'Age'].map((name: string): object => ({name: name, type: 'string', format: name === 'Name' ? 'name' : '', description: '', priority: 0})),
        rows: objects.map((object: KubeObject): object => ({
            cells: [object.metadata.name, ...columns.map(([, cell]): string | number => cell(object)), object.metadata.creationTimestamp ?? ''],
            object: includeObject === 'None' ? null : includeObject === 'Object' ? object : metadataOf(object)
        }))
    }
}

export const metadataOf = (object: KubeObject): object => ({kind: 'PartialObjectMetadata', apiVersion: 'meta.k8s.io/v1', metadata: object.metadata})

/**
 * A merge patch. Lists whose items have names are joined by name when it is a strategic one, close enough for tests
 */
export function merge(target: unknown, patch: unknown, strategic: boolean): unknown {
    if (strategic && Array.isArray(target) && Array.isArray(patch) && patch.every((item: unknown): boolean => !!(item as { name?: string })?.name)) {
        const left: { name: string }[] = [...patch as { name: string }[]]
        const joined: unknown[] = (target as { name: string }[]).map((item): unknown => {
            const index: number = left.findIndex(({name}): boolean => name === item.name)
            return index < 0 ? item : merge(item, left.splice(index, 1)[0], true)
        })
        return [...joined, ...left]
    }
    if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) return patch
    const result: Record<string, unknown> = {...(target && typeof target === 'object' && !Array.isArray(target) ? target as object : {})}
    for (const [name, value] of Object.entries(patch)) {
        if (value === null) delete result[name]
        else result[name] = merge(result[name], value, strategic)
    }
    return result
}

/**
 * What the real one says of a JSON patch that does not fit, a failed test among it. It tells neither which operation it was
 * nor why: whoever wants to know has to read the object again
 */
const NOT_APPLIED: Refusal = new Refusal(status(422, 'Invalid', 'the server rejected our request due to an error in our request', {}))

/**
 * A JSON patch, for the operations test, add, replace and remove. The real one compares what is tested byte for byte with what
 * it has written itself, in which these characters are escaped
 * @param target
 * @param operations
 * @param text the patch as it was sent
 */
export function jsonPatch(target: object, operations: { op: string, path: string, value?: unknown }[], text: string): object {
    const isPlain: boolean = /[&<>\u2028\u2029]/.test(text)
    const result: object = structuredClone(target)
    for (const {op, path, value} of operations) {
        const names: string[] = path.split('/').slice(1).map((name: string): string => name.replaceAll('~1', '/').replaceAll('~0', '~'))
        const last: string = names.pop()!
        const parent: Record<string, unknown> | undefined = names.reduce((at: unknown, name: string): unknown => (at as Record<string, unknown> | undefined)?.[name], result) as Record<string, unknown> | undefined
        const exists: boolean = !!parent && typeof parent === 'object' && last in parent
        if (!parent || typeof parent !== 'object' || (op !== 'add' && !exists)) throw NOT_APPLIED
        if (op === 'test') {
            if (JSON.stringify(parent[last]) !== JSON.stringify(value) || (isPlain && /[&<>\u2028\u2029]/.test(JSON.stringify(value)))) throw NOT_APPLIED
        } else if (Array.isArray(parent)) {
            if (op === 'add') parent.splice(last === '-' ? parent.length : Number(last), 0, value)
            else if (op === 'replace') parent[Number(last)] = value
            else parent.splice(Number(last), 1)
        } else if (op === 'remove') delete parent[last]
        else parent[last] = value
    }
    return result
}

export interface Change {
    version: number
    kind: 'ADDED' | 'MODIFIED' | 'DELETED'
    type: ResourceType
    object: KubeObject
    /**
     * What it was before: an object that does not match a selector any more has left the list
     */
    before?: KubeObject
}

/**
 * The objects of the fake cluster, with their history
 */
export class Objects {
    readonly #objects: Map<string, KubeObject> = new Map()

    readonly #listeners: Set<(change: Change) => void> = new Set()

    readonly #history: Change[] = []

    #version: number = 1000

    #oldest: number = 0

    public get version(): string {
        return String(this.#version)
    }

    public type(group: string, version: string, resource: string): ResourceType | undefined {
        return TYPES.find((candidate: ResourceType): boolean => candidate.group === group && candidate.version === version && candidate.resource === resource)
    }

    public typeOf(object: KubeObject): ResourceType {
        const found: ResourceType | undefined = TYPES.find(({group, version, kind}): boolean => kind === object.kind && (group ? `${group}/${version}` : version) === object.apiVersion)
        if (!found) throw new TypeError(`The fake API server has no ${object.apiVersion} ${object.kind}`)
        return found
    }

    public get(type: ResourceType, namespace: string | undefined, name: string): KubeObject | undefined {
        return this.#objects.get(this.key(type, namespace, name))
    }

    /**
     * By namespace and name, as the API server sorts them
     */
    public list(type: ResourceType, namespace?: string): KubeObject[] {
        const prefix: string = `${type.group}/${type.resource}/${type.namespaced && namespace ? `${namespace}/` : ''}`
        return [...this.#objects].filter(([key]): boolean => key.startsWith(prefix)).sort(([a], [b]): number => a < b ? -1 : 1).map(([, object]): KubeObject => object)
    }

    /**
     * Put an object there, new or changed
     * @returns the object as it is kept
     */
    public put(object: KubeObject, type: ResourceType = this.typeOf(object)): KubeObject {
        const key: string = this.key(type, object.metadata.namespace, object.metadata.name)
        const before: KubeObject | undefined = this.#objects.get(key)
        this.#version++
        const kept: KubeObject = {
            ...object,
            apiVersion: type.group ? `${type.group}/${type.version}` : type.version,
            kind: type.kind,
            metadata: {
                ...object.metadata,
                uid: before?.metadata.uid ?? object.metadata.uid ?? `00000000-0000-4000-8000-${String(this.#version).padStart(12, '0')}`,
                creationTimestamp: before?.metadata.creationTimestamp ?? object.metadata.creationTimestamp ?? new Date().toISOString(),
                resourceVersion: this.version
            }
        }
        this.#objects.set(key, kept)
        this.tell({version: this.#version, kind: before ? 'MODIFIED' : 'ADDED', type: type, object: kept, before: before})
        return kept
    }

    public remove(type: ResourceType, namespace: string | undefined, name: string): KubeObject | undefined {
        const key: string = this.key(type, namespace, name)
        const before: KubeObject | undefined = this.#objects.get(key)
        if (!before) return undefined
        this.#objects.delete(key)
        this.#version++
        const last: KubeObject = {...before, metadata: {...before.metadata, resourceVersion: this.version}}
        this.tell({version: this.#version, kind: 'DELETED', type: type, object: last, before: before})
        return last
    }

    /**
     * Forget what was before, as the database of k3s does after a while
     */
    public compact(): void {
        this.#history.length = 0
        this.#oldest = this.#version
    }

    /**
     * What changed after a version, then everything that changes
     * @returns undefined when the version is too old
     */
    public follow(version: number, listener: (change: Change) => void): (() => void) | undefined {
        if (version < this.#oldest) return undefined
        this.#history.filter((change: Change): boolean => change.version > version).forEach(listener)
        this.#listeners.add(listener)
        return (): unknown => this.#listeners.delete(listener)
    }

    protected key(type: ResourceType, namespace: string | undefined, name: string): string {
        return `${type.group}/${type.resource}/${type.namespaced ? `${namespace ?? 'default'}/` : ''}${name}`
    }

    protected tell(change: Change): void {
        this.#history.push(change)
        for (const listener of [...this.#listeners]) listener(change)
    }
}
