import type {KubeObject} from 'shared/health'
import {budgetsOf, controllerOf} from '../../lib/drain.js'
import {ClusterDownException, type Eviction, type KubernetesAccess, KubernetesException} from '../../lib/kubernetes.js'

/**
 * What a pod is made from
 */
export interface FakePod {
    name: string
    namespace?: string
    node: string
    /**
     * The kind and the name of what makes it again: "ReplicaSet/web", nothing for a pod on its own
     */
    owner?: string
    labels?: Record<string, string>
    claim?: string
    emptyDir?: boolean
    phase?: string
    cpu?: string
    memory?: string
    nodeSelector?: Record<string, string>
    /**
     * It does not end when it is asked to
     */
    stuck?: boolean
}

export function pod({name, namespace = 'shop', node, owner, labels = {}, claim, emptyDir, phase = 'Running', cpu, memory, nodeSelector, stuck}: FakePod): KubeObject {
    const [kind, ownerName] = owner?.split('/') ?? []
    return {
        kind: 'Pod',
        metadata: {
            name: name,
            namespace: namespace,
            labels: labels,
            ...(kind ? {ownerReferences: [{kind: kind, name: ownerName, controller: true}]} : {}),
            ...(stuck ? {annotations: {stuck: 'true'}} : {})
        },
        spec: {
            nodeName: node,
            ...(nodeSelector ? {nodeSelector: nodeSelector} : {}),
            containers: [{name: 'c', resources: {requests: {...(cpu ? {cpu: cpu} : {}), ...(memory ? {memory: memory} : {})}}}],
            volumes: [...(claim ? [{name: 'data', persistentVolumeClaim: {claimName: claim}}] : []), ...(emptyDir ? [{name: 'tmp', emptyDir: {}}] : [])]
        },
        status: {phase: phase}
    }
}

/**
 * A volume of the local-path provisioner, as k3s makes them
 */
export function localVolume(name: string, node: string, claim: string, namespace: string = 'shop'): KubeObject {
    return {
        kind: 'PersistentVolume',
        metadata: {name: name, uid: `uid-${name}`},
        spec: {
            capacity: {storage: '64Mi'},
            claimRef: {name: claim, namespace: namespace, uid: `uid-${claim}`},
            nodeAffinity: {required: {nodeSelectorTerms: [{matchExpressions: [{key: 'kubernetes.io/hostname', operator: 'In', values: [node]}]}]}},
            hostPath: {path: `/var/lib/rancher/k3s/storage/${name}`, type: 'DirectoryOrCreate'}
        },
        status: {phase: 'Bound'}
    }
}

/**
 * The claim that has a volume
 * @param owner the kind and the uid of the resource that looks after it, and its group
 */
export function claimOf(volume: KubeObject, owner?: [apiVersion: string, kind: string, uid: string]): KubeObject {
    const {name, namespace, uid} = volume.spec!.claimRef as { name: string, namespace: string, uid: string }
    return {
        kind: 'PersistentVolumeClaim',
        metadata: {name: name, namespace: namespace, uid: uid, ...owner ? {ownerReferences: [{apiVersion: owner[0], kind: owner[1], name: 'db', uid: owner[2], controller: true}]} : {}},
        spec: {volumeName: volume.metadata.name, accessModes: ['ReadWriteOnce']},
        status: {phase: 'Bound'}
    }
}

export function budget(name: string, app: string, allowed: number, namespace: string = 'shop'): KubeObject {
    return {
        kind: 'PodDisruptionBudget',
        metadata: {name: name, namespace: namespace},
        spec: {minAvailable: 2, selector: {matchLabels: {app: app}}},
        status: {disruptionsAllowed: allowed, currentHealthy: 2, desiredHealthy: 2}
    }
}

/**
 * Where k3s says on a Node what is about its etcd
 */
const ETCD: string = 'etcd.k3s.cattle.io'

/**
 * A Kubernetes in memory, with what matters to the life of nodes. Pods that are evicted are made again on another node that
 * takes pods
 */
export class FakeKubernetes implements KubernetesAccess {
    public down: boolean = false

    public readonly nodes: Map<string, KubeObject> = new Map()

    public pods: KubeObject[] = []

    public volumes: KubeObject[] = []

    public claims: KubeObject[] = []

    /**
     * How often a claim that was deleted is still there when it is looked at, by namespace and name: a pod holds it
     */
    public readonly held: Map<string, number> = new Map()

    protected readonly dropped: Set<string> = new Set()

    public budgets: KubeObject[] = []

    /**
     * What was asked for and has changed something
     */
    public readonly calls: string[] = []

    /**
     * The calls that never end, unless who called gives up: "patch", "evict", "delete secret"
     */
    public readonly stuck: Set<string> = new Set()

    /**
     * The calls that are stuck now
     */
    public readonly waiting: Set<string> = new Set()

    /**
     * A kubelet registers its node, or goes on with it
     */
    public register(name: string, labels: Record<string, string> = {}): void {
        const former: KubeObject | undefined = this.nodes.get(name)
        this.nodes.set(name, former ?? {
            kind: 'Node',
            metadata: {name: name, labels: {'kubernetes.io/hostname': name, ...labels}},
            spec: {},
            status: {
                allocatable: {cpu: '2', memory: '1Gi'},
                conditions: [{type: 'Ready', status: 'True'}],
                nodeInfo: {kubeletVersion: 'v1.37.3+k3s1'}
            }
        })
    }

    /**
     * A kubelet registers its node as a server, with what k3s says about its etcd
     */
    public registerServer(name: string): void {
        this.register(name)
        const {metadata} = this.nodes.get(name)!
        metadata.labels = {...metadata.labels, 'node-role.kubernetes.io/etcd': 'true', 'node-role.kubernetes.io/control-plane': 'true'}
        metadata.annotations = {...metadata.annotations, [`${ETCD}/node-name`]: `${name}-1a2b`, [`${ETCD}/node-address`]: '10.89.0.11'}
    }

    public podsOf(node: string): string[] {
        return this.pods.filter(({spec}: KubeObject): boolean => spec!.nodeName === node).map(({metadata}: KubeObject): string => metadata.name)
    }

    public async isReady(): Promise<boolean> {
        return !this.down
    }

    public async list(path: string, _signal?: AbortSignal): Promise<KubeObject[]> {
        this.answer()
        const [resource, query = ''] = path.split('?')
        if (resource.endsWith('/nodes')) return structuredClone([...this.nodes.values()])
        if (resource.endsWith('/leases')) return [...this.nodes.keys()].map((name: string): KubeObject => ({metadata: {name: name}, spec: {renewTime: new Date(Date.now() + 1000).toISOString()}}))
        if (resource.endsWith('/persistentvolumes')) return structuredClone(this.volumes)
        if (resource.endsWith('/persistentvolumeclaims')) return structuredClone(this.claims)
        if (resource.endsWith('/poddisruptionbudgets')) return structuredClone(this.budgets)
        const node: string | undefined = decodeURIComponent(query).match(/spec\.nodeName=(\S+)/)?.[1]
        return structuredClone(this.pods.filter(({spec}: KubeObject): boolean => !node || spec!.nodeName === node))
    }

    public async get(path: string, _signal?: AbortSignal): Promise<KubeObject | undefined> {
        this.answer()
        const name: string = path.split('/').at(-1)!
        if (path.includes('/persistentvolumeclaims/')) {
            const claim: string = `${path.split('/')[4]}/${name}`
            const left: number = this.held.get(claim) ?? 0
            if (this.dropped.has(claim) && left) this.held.set(claim, left - 1)
            const found: KubeObject | undefined = this.claims.find(({metadata}: KubeObject): boolean => `${metadata.namespace}/${metadata.name}` === claim)
            return this.dropped.has(claim) && !left ? undefined : structuredClone(found)
        }
        if (path.includes('/leases/')) return this.nodes.has(name) ? {metadata: {name: name}, spec: {renewTime: new Date(Date.now() + 1000).toISOString()}} : undefined
        return structuredClone(this.nodes.get(name))
    }

    /**
     * Nothing in the life of nodes makes an object
     */
    public async create(path: string): Promise<KubeObject> {
        throw new Error(`nothing is made at ${path} here`)
    }

    public async patch(path: string, changes: object, signal?: AbortSignal): Promise<void> {
        this.answer()
        await this.hold('patch', signal)
        const name: string = path.split('/').at(-1)!
        const node: KubeObject | undefined = this.nodes.get(name)
        if (!node) throw new KubernetesException('NotFound', `nodes "${name}" not found`)
        merge(node, changes as Record<string, unknown>)
        const annotations: Record<string, string> = node.metadata.annotations ?? {}
        if (annotations[`${ETCD}/remove`] === 'true') {
            annotations[`${ETCD}/removed-node-name`] = annotations[`${ETCD}/node-name`]
            for (const gone of ['remove', 'node-name', 'node-address']) delete annotations[`${ETCD}/${gone}`]
            this.calls.push(`etcd leaves ${name}`)
        }
        this.calls.push(`patch ${name}`)
    }

    public async delete(path: string, signal?: AbortSignal): Promise<boolean> {
        this.answer()
        const [, , , , namespace] = path.split('/')
        const name: string = path.split('/').at(-1)!
        const call: string = `delete ${path.includes('/secrets/') ? 'secret' : path.includes('/pods/') ? 'pod' : path.includes('/persistentvolumeclaims/') ? 'claim' : path.includes('/persistentvolumes/') ? 'volume' : 'node'}`
        await this.hold(call, signal)
        this.calls.push(`${call} ${name}`)
        if (path.includes('/pods/')) return this.end(this.pods.find(({metadata}: KubeObject): boolean => metadata.name === name && metadata.namespace === namespace))
        if (call === 'delete claim') return !!this.dropped.add(`${namespace}/${name}`)
        if (call === 'delete volume') return !!(this.volumes = this.volumes.filter(({metadata}: KubeObject): boolean => metadata.name !== name))
        return path.includes('/secrets/') || this.nodes.delete(name)
    }

    public async evict(namespace: string, name: string, signal?: AbortSignal): Promise<Eviction> {
        this.answer()
        await this.hold('evict', signal)
        const found: KubeObject | undefined = this.pods.find(({metadata}: KubeObject): boolean => metadata.name === name && metadata.namespace === namespace)
        if (!found) return {result: 'gone'}
        const budgets: KubeObject[] = budgetsOf(found, this.budgets)
        if (budgets.length > 1) return {result: 'misconfigured', message: 'This pod has more than one PodDisruptionBudget, which the eviction subresource does not support.'}
        if (budgets.some(({status}: KubeObject): boolean => !status!.disruptionsAllowed)) return {result: 'refused', message: "Cannot evict pod as it would violate the pod's disruption budget."}
        this.calls.push(`evict ${name}`)
        this.end(found)
        return {result: 'accepted'}
    }

    protected end(found: KubeObject | undefined): boolean {
        if (!found) return false
        if (found.metadata.annotations?.stuck) {
            found.metadata.deletionTimestamp = new Date().toISOString()
            return true
        }
        this.pods = this.pods.filter((other: KubeObject): boolean => other !== found)
        const next: KubeObject | undefined = [...this.nodes.values()].find(({metadata, spec}: KubeObject): boolean => metadata.name !== found.spec!.nodeName && !spec!.unschedulable)
        if (controllerOf(found)) this.pods.push({...found, metadata: {...found.metadata, name: `${found.metadata.name}-again`}, spec: {...found.spec, nodeName: next?.metadata.name}})
        return true
    }

    protected async hold(call: string, signal?: AbortSignal): Promise<void> {
        if (!this.stuck.has(call)) return
        this.waiting.add(call)
        await new Promise((_: unknown, reject: (reason: unknown) => void): void => signal?.addEventListener('abort', (): void => reject(signal.reason)))
            .finally((): unknown => this.waiting.delete(call))
    }

    protected answer(): void {
        if (this.down) throw new ClusterDownException('The Kubernetes API does not answer: {reason}', {reason: 'connection refused'})
    }
}

/**
 * Merge a patch as the API does: null removes a key, a list replaces the former one
 */
function merge(target: Record<string, unknown>, changes: Record<string, unknown>): void {
    for (const [key, value] of Object.entries(changes)) {
        if (value === null) delete target[key]
        else if (typeof value === 'object' && !Array.isArray(value)) merge((target[key] ??= {}) as Record<string, unknown>, value as Record<string, unknown>)
        else target[key] = value
    }
}
