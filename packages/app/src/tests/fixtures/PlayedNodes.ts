import type {ILogger} from 'lakutata'
import type {IncomingMessage, ServerResponse} from 'node:http'
import type {NodeView, Operation, Plan, StructureChange, StructurePlan} from 'shared'
import {type Permission, PERMISSIONS, permissionToDecide} from 'shared/access'
import {dutiesOf, type KubeObject} from 'shared/health'
import {type Choice, Fleet, FLEET_HOST, type FleetOrder, type FleetVolume} from 'shared/samples'
import {AccessException} from '../../exceptions/AccessException.js'
import {RefusedException} from '../../exceptions/RefusedException.js'
import {FORWARD} from '../../web/access.js'
import {refuse} from '../../web/responder.js'
import type {Topics} from '../../web/Topics.js'
import type {RawRoute, Session} from '../../web/types.js'
import type {FakeKube} from './kube/FakeKube.js'
import {sampleNode} from './kube/samples.js'

/**
 * How often the nodes go on, in milliseconds
 */
const BEAT: number = 300

const GIB: number = 1024 ** 3

type Trouble = 'wait' | 'interrupt' | 'fail' | 'end'

export const TROUBLES: readonly Trouble[] = ['wait', 'interrupt', 'fail', 'end']

const refused = (errno: string, message: string, statusCode: number = 409): Error => Object.assign(new RefusedException(message), {errno: errno, statusCode: statusCode})

const isReady = ({status}: KubeObject): boolean => !!status?.conditions?.some(({type, status: value}: { type: string, status: string }): boolean => type === 'Ready' && value === 'True')

/**
 * The nodes of k3nest for working on the UI: machines that do not exist, behind the addresses and with the codes of the real
 * ones. What is done with them takes its time, and can be brought into every state in which a person has to decide
 */
export class PlayedNodes {
    readonly #fleet: Fleet

    readonly #listeners: Set<() => void> = new Set()

    readonly #followers: Set<(operation: Operation) => void> = new Set()

    /**
     * The operations as they were told, by id
     */
    readonly #told: Map<string, string> = new Map()

    constructor(protected readonly kube: FakeKube, protected readonly log: ILogger | undefined = undefined) {
        const nodes: KubeObject[] = this.list('nodes')
        const pods = (): KubeObject[] => this.list('pods')
        this.#fleet = new Fleet(nodes.map(({metadata}: KubeObject): string => metadata.name), Date.now(), false)
        this.#fleet.nodes = this.#fleet.nodes.map((node: NodeView): NodeView => {
            const object: KubeObject | undefined = nodes.find(({metadata}: KubeObject): boolean => metadata.name === node.name)
            return object && node.kubernetes ? {...node, kubernetes: {...node.kubernetes, ready: isReady(object), schedulable: !object.spec?.unschedulable, duties: dutiesOf(object)}} : node
        })
        this.#fleet.podsOf = (node: string): number => pods().filter(({spec}: KubeObject): boolean => spec?.nodeName === node).length
        this.#fleet.volumesOf = (node: string): FleetVolume[] => this.list('persistentvolumeclaims')
            .filter(({metadata}: KubeObject): boolean => metadata.annotations?.['volume.kubernetes.io/selected-node'] === node)
            .map(({metadata, status}: KubeObject): FleetVolume => ({name: metadata.name, namespace: metadata.namespace!, size: status?.capacity?.storage ?? '?', usedBy: ''}))
        this.#fleet.onMoved = (node: string, what: 'left' | 'joined'): void => {
            if (what === 'joined') this.kube.objects.put(sampleNode(node, Number(node.replace(/\D/g, ''))))
            else this.kube.objects.remove(this.kube.objects.type('', 'v1', 'nodes')!, undefined, node)
        }
    }

    protected list(resource: string): KubeObject[] {
        return this.kube.objects.list(this.kube.objects.type('', 'v1', resource)!)
    }

    /**
     * @param guard takes the routes
     * @param topics
     */
    public install(guard: { mount(prefix: string, route: RawRoute): void }, topics: Topics): void {
        const subscribe = (listener: () => void): () => void => {
            this.#listeners.add(listener)
            return (): unknown => this.#listeners.delete(listener)
        }
        topics.provide<NodeView[], NodeView>('nodes', {all: (): NodeView[] => this.#fleet.views, subscribe: subscribe})
        //One at a time, also the new ones, as the real ones are told
        topics.provide<Operation[], Operation>('operations', {
            all: (): Operation[] => this.#fleet.operations,
            subscribe: (listener: (operation: Operation) => void): () => void => {
                this.#followers.add(listener)
                return (): unknown => this.#followers.delete(listener)
            }
        })
        for (const prefix of ['/api/nodes', '/api/operations', '/api/host', '/api/structure']) {
            guard.mount(prefix, {permission: 'cluster.view', handle: (request: IncomingMessage, response: ServerResponse, session: Session): Promise<void> => this.handle(request, response, session)})
        }
        setInterval((): void => {
            if (this.#fleet.tick(Date.now())) this.tell()
        }, BEAT).unref()
    }

    /**
     * Bring the newest operation into a state in which a person has to decide, or let the machine of a node end
     */
    public stir(what: Trouble): boolean {
        const agent: NodeView | undefined = this.#fleet.views.filter(({role, operation, installation}: NodeView): boolean => role === 'agent' && !operation && installation === 'installed').pop()
        if (what === 'end' && agent) this.#fleet.nodes = this.#fleet.nodes.map((node: NodeView): NodeView => node.name === agent.name ? {...node, machine: {...node.machine!, state: 'stopped'}, kubernetes: {...node.kubernetes!, ready: false}} : node)
        const done: boolean = what === 'end' ? !!agent : this.#fleet.trouble(what, Date.now())
        this.tell()
        return done
    }

    protected tell(): void {
        for (const listener of [...this.#listeners]) listener()
        for (const operation of this.#fleet.operations) {
            const text: string = JSON.stringify(operation)
            if (this.#told.get(operation.id) === text) continue
            this.#told.set(operation.id, text)
            for (const follower of [...this.#followers]) follower(operation)
        }
    }

    protected async handle(request: IncomingMessage, response: ServerResponse, session: Session): Promise<void> {
        try {
            const url: URL = new URL(request.url!, 'http://k3nest')
            const chunks: Buffer[] = []
            for await (const chunk of request) chunks.push(chunk as Buffer)
            const body: Record<string, unknown> = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown> : {}
            const data: unknown = this.answer(request.method!, url.pathname.split('/').slice(2).filter(Boolean).map(decodeURIComponent), url.searchParams, body, session)
            response.writeHead(request.method === 'GET' ? 200 : 202, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'}).end(JSON.stringify({errno: null, errMsg: null, params: {}, data: data ?? null}))
            this.tell()
        } catch (error) {
            refuse(response, error, this.log ?? console as unknown as ILogger)
        }
    }

    protected answer(method: string, [what, name, action]: string[], query: URLSearchParams, body: Record<string, unknown>, session: Session): unknown {
        const now: number = Date.now()
        const by: Operation['by'] = {kind: 'user', name: session.identity.name}
        const need = (permission: Permission): void => {
            if (!session.may(permission)) throw new AccessException('E_FORBIDDEN', {permission: permission})
            if (PERMISSIONS[permission].fresh === 'always') session.requireFresh()
        }
        if (what === 'host') return {cpus: FLEET_HOST.cpus, memoryAvailable: FLEET_HOST.memory, memoryTotal: FLEET_HOST.memory, memoryPromised: 0, cpusGiven: 6, diskFree: FLEET_HOST.disk * GIB, diskPromised: 0, kvm: true, defaults: {cpus: 2, memory: 2048, disk: '20G'}}
        if (what === 'structure') {
            if (name === 'ranges') return {pods: '10.42.0.0/16', services: '10.43.0.0/16', machines: '10.89.0.0/24'}
            need('nodes.add')
            const changes = body.changes as StructureChange[]
            const plan: StructurePlan = this.#fleet.planStructure(changes)
            if (name === 'plan') return plan
            for (const change of changes) need(({add: 'nodes.add', join: 'nodes.add.external', role: 'nodes.change', resize: 'nodes.change', remove: 'nodes.remove'} as const)[change.do])
            if (body.plan !== plan.hash) throw refused('E_PLAN_CHANGED', 'The situation has changed since the plan was made: look at it again')
            if (plan.confirm !== undefined && body.confirm !== plan.confirm) throw refused('E_NOT_CONFIRMED', 'What would be lost was not accepted')
            return {operations: this.#fleet.applyStructure(changes, by, now)}
        }
        if (what === 'operations') return this.operation(method, name, action, query, body, session, need)
        if (method === 'GET' && !name) return this.#fleet.views
        const node: NodeView | undefined = this.#fleet.views.find((each: NodeView): boolean => each.name === name)
        if (!node) throw refused('E_NODE_UNKNOWN', `There is no ${name}`, 404)
        if (method === 'GET' && !action) return node
        //The sample cluster always answers: there is nothing to recover. Draining is not played
        if (action === 'recover' || action === 'drain') throw refused('E_REFUSED', `${action} is not played`)
        if (method === 'GET') {
            need('nodes.rebuild')
            return this.#fleet.planRemoval(name, 'node.rebuild')
        }
        if (action === 'power') {
            need('nodes.power')
            if (!node.can.power.allowed) throw refused(node.can.power.reason!.code, `${name} cannot be started now`)
            return {operation: this.#fleet.start(name, by, now)}
        }
        need('nodes.rebuild')
        const plan: Plan = this.#fleet.planRemoval(name, 'node.rebuild')!
        if (!plan.startable) throw refused(plan.findings[0].code === 'ONLY_SERVER' ? 'E_ONLY_SERVER' : 'E_BUSY', `${name} cannot be taken now`)
        if (body.plan !== plan.hash) throw refused('E_PLAN_CHANGED', 'The situation has changed since the plan was made: look at it again')
        const missing: string[] = plan.findings.flatMap(({allow}): string[] => allow && !(body.allow as string[] | undefined)?.includes(allow) ? [allow] : [])
        if (missing.length || (plan.confirm === 'typed' && body.confirm !== name)) throw refused('E_NOT_CONFIRMED', 'What would be lost was not accepted')
        //As the real one: what lives on the disk of a node that works is asked for with the password
        if (node.installation === 'installed') session.requireFresh()
        return {operation: this.#fleet.take(name, plan, by, now)}
    }

    protected operation(method: string, id: string | undefined, action: string | undefined, query: URLSearchParams, body: Record<string, unknown>, session: Session, need: (permission: Permission) => void): unknown {
        if (!id) return this.#fleet.operations.filter(({node}: Operation): boolean => !query.get('node') || node === query.get('node')).slice(0, 50)
        const operation: Operation | undefined = this.#fleet.operations.find((each: Operation): boolean => each.id === id)
        if (!operation) throw refused('E_OPERATION_UNKNOWN', `There is no operation ${id}`, 404)
        if (action === 'log') {
            const text: string = this.#fleet.logOf(id)
            return {text: text.slice(Number(query.get('after') ?? 0)), size: text.length}
        }
        if (method !== 'POST' || action !== 'decide') return operation
        need('operations.decide')
        //As the real one: deciding takes the permission of the order, and going on also the password that the order took
        const permission: Permission = permissionToDecide(operation.kind)
        if (!session.may(permission)) throw new AccessException('E_FORBIDDEN', {permission: permission})
        if (FORWARD.has(String(body.choice))) {
            need(permission)
            if (operation.kind === 'node.rebuild') session.requireFresh()
        }
        if (!this.#fleet.decide(id, body.choice as Choice, Date.now())) throw refused('E_CHOICE', 'This is not one of the choices now')
        return this.#fleet.operations.find((each: Operation): boolean => each.id === id)
    }
}
