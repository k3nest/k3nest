import {Controller, type HTTPContext, Result, type StatusResult} from 'lakutata/com/entrypoint'
import {DELETE, GET, POST, Prefix} from 'lakutata/decorator/ctrl'
import {Inject} from 'lakutata/decorator/di'
import type {MachineIntroduction, MachineOrder, NodeView, Operation, Plan} from 'shared'
import type {Permission} from 'shared/access'
import type {Audit} from '../components/Audit.js'
import type {ExternalMachines} from '../components/ExternalMachines.js'
import type {HostCapacity} from '../components/HostCapacity.js'
import type {NodeLifecycle} from '../components/NodeLifecycle.js'
import type {NodeViews} from '../components/NodeViews.js'
import {AddMachineDTO, AddNodesDTO, ConfirmedDTO, MachineAddressDTO, MachineOrderDTO, NewNodesDTO, NodeNameDTO, NodePlanDTO, PowerDTO} from '../dtos/NodeDTOs.js'
import type {HostFacts} from '../lib/capacity.js'
import {requires} from '../web/access.js'
import {CurrentSession} from '../web/CurrentSession.js'
import type {Guard} from '../web/Guard.js'
import {Slots} from '../web/Slots.js'
import type {Session} from '../web/types.js'

/**
 * The plans made at the same time. Each reads all the pods of the cluster into the memory of the process that holds the
 * virtual machines
 */
const PLANS: Slots = new Slots('plans', {person: 2, all: 6, reserved: 3})

/**
 * An order that was accepted is carried out, also when who gave it has left
 */
const NEVER: AbortSignal = new AbortController().signal

/**
 * The nodes, for the UI. What is ordered here is written into the audit log, with who did it
 */
@Prefix({route: '/api'})
export class NodeController extends Controller {
    @Inject('nodeViews')
    protected readonly views: NodeViews

    @Inject('lifecycle')
    protected readonly lifecycle: NodeLifecycle

    @Inject('capacity')
    protected readonly capacity: HostCapacity

    @Inject('externalMachines')
    protected readonly externalMachines: ExternalMachines

    @Inject('guard')
    protected readonly guard: Guard

    @Inject('audit')
    protected readonly audit: Audit

    @Inject(CurrentSession)
    protected readonly current: CurrentSession

    @GET('/nodes', requires('cluster.view'))
    public async list(): Promise<NodeView[]> {
        return this.views.all
    }

    @GET('/nodes/:name', NodeNameDTO, requires('cluster.view'))
    public async get({name}: NodeNameDTO): Promise<NodeView> {
        return this.views.get(name)
    }

    /**
     * What the host still has room for
     */
    @GET('/host', requires('cluster.view'))
    public async host(): Promise<HostFacts> {
        return this.capacity.facts()
    }

    @POST('/nodes/plan', NewNodesDTO, requires('nodes.add'))
    public async planAdd({count, ...size}: NewNodesDTO): Promise<Plan> {
        return this.limited((): Promise<Plan> => this.lifecycle.planAdd(size, count, this.requestSignal))
    }

    @POST('/nodes', AddNodesDTO, requires('nodes.add'))
    public async add({count, plan, kind: _kind, ...size}: AddNodesDTO): Promise<StatusResult> {
        const session: Session = this.current.session
        const operations: Operation[] = await this.limited((): Promise<Operation[]> => this.lifecycle.add(size, count, this.by, {
            ...(plan === undefined ? {} : {plan: plan}),
            vouch: (): void => this.vouch('nodes.add')
        }, NEVER))
        for (const {id, node} of operations) this.audit.record({action: 'node.add', result: 'done', session: session, target: node, operation: id, params: {...size}})
        return Result.status(202, {operations: operations.map(({id}: Operation): string => id)})
    }

    /**
     * The host key of a machine to add, before anything is sent to it
     */
    @POST('/machines/introduce', MachineAddressDTO, requires('nodes.add'))
    public async introduce({host, port}: MachineAddressDTO): Promise<MachineIntroduction> {
        return this.limited((): Promise<MachineIntroduction> => this.externalMachines.introduce(host, port, this.requestSignal))
    }

    /**
     * What adding a machine would do: it is entered with what was given, read and left as it was
     */
    @POST('/machines/plan', MachineOrderDTO, requires('nodes.add'))
    public async planMachine(order: MachineOrderDTO): Promise<Plan> {
        return this.limited((): Promise<Plan> => this.externalMachines.plan(orderOf(order), this.requestSignal))
    }

    /**
     * Add a machine. Whoever administers the cluster can then do anything on it: the password has to have been typed in
     * the last minutes
     */
    @POST('/machines', AddMachineDTO, requires('nodes.add.external'))
    public async addMachine({plan, ...order}: AddMachineDTO): Promise<StatusResult> {
        const session: Session = this.current.session
        const {id} = await this.limited((): Promise<Operation> => this.externalMachines.join(orderOf(order), this.by, plan, (): void => this.vouch('nodes.add.external'), NEVER))
        //Who, where and as whom: never with what entered it
        this.audit.record({action: 'node.join', result: 'done', session: session, target: order.name, operation: id, params: {host: order.host, port: order.port, user: order.user}})
        return Result.status(202, {operation: id})
    }

    /**
     * What removing or rebuilding a node would do. Only for who may order it: a plan reads the pods of the whole cluster
     */
    @GET('/nodes/:name/plan', NodePlanDTO, requires('nodes.rebuild'))
    public async plan(input: NodePlanDTO): Promise<Plan> {
        return this.limited((): Promise<Plan> => this.lifecycle.planRemoval(input.name, `node.${input.for}`, this.requestSignal))
    }

    @DELETE('/nodes/:name', ConfirmedDTO, requires('nodes.remove'))
    public async remove(input: ConfirmedDTO): Promise<StatusResult> {
        return this.order('node.remove', input, (): void => this.vouch('nodes.remove'))
    }

    /**
     * Rebuilding a node that was never finished destroys nothing. One that is installed, or runs something, is as good as
     * removed: the password has to have been typed in the last minutes
     * @param input
     */
    @POST('/nodes/:name/rebuild', ConfirmedDTO, requires('nodes.rebuild'))
    public async rebuild(input: ConfirmedDTO): Promise<StatusResult> {
        const vouch = (works: boolean): void => {
            this.vouch('nodes.rebuild')
            if (works) this.current.session.requireFresh()
        }
        const isInstalled = (): boolean => this.views.get(input.name).installation === 'installed'
        //Already now, so that the password is asked for before the plan is made
        vouch(isInstalled())
        return this.order('node.rebuild', input, ({steps}: Plan): void => vouch(isInstalled() || steps.includes('leaveCluster')))
    }

    @POST('/nodes/:name/power', PowerDTO, requires('nodes.power'))
    public async power({name}: PowerDTO): Promise<StatusResult> {
        const session: Session = this.current.session
        const {id} = await this.lifecycle.start(name, this.by)
        this.audit.record({action: 'node.start', result: 'done', session: session, target: name, operation: id})
        return Result.status(202, {operation: id})
    }

    protected async order(kind: 'node.remove' | 'node.rebuild', {name, plan, allow, confirm}: ConfirmedDTO, vouch: (plan: Plan) => void): Promise<StatusResult> {
        const session: Session = this.current.session
        const {id} = await this.limited((): Promise<Operation> => this.lifecycle.remove(name, kind, {
            by: this.by,
            plan: plan,
            allow: allow,
            ...(confirm === undefined ? {} : {confirm: confirm}),
            vouch: vouch
        }, NEVER))
        this.audit.record({action: kind, result: 'done', session: session, target: name, operation: id, params: allow.length ? {lost: allow.join(', ')} : {}})
        return Result.status(202, {operation: id})
    }

    /**
     * See that the session has not ended, and that the person still may: what was found out since the request came in has
     * taken its time
     * @param permission
     */
    protected vouch(permission: Permission): void {
        this.guard.permit(this.current.session, permission, (this.context as HTTPContext).request)
    }

    /**
     * Make a plan when there is room for one more
     */
    protected async limited<T>(work: () => Promise<T>): Promise<T> {
        const done: () => void = PLANS.take(this.current.session)
        return work().finally(done)
    }

    protected get by(): Operation['by'] {
        return {kind: 'user', name: this.current.session.identity.name}
    }

    /**
     * A question whose asker has left needs no answer
     */
    protected get requestSignal(): AbortSignal {
        return this.signal ?? NEVER
    }
}

/**
 * The order as the components take it: only what was given
 */
function orderOf({host, port, hostKey, name, user, password, privateKey, passphrase}: MachineOrderDTO): MachineOrder {
    return {
        host: host,
        port: port,
        hostKey: hostKey,
        name: name,
        user: user,
        ...password ? {password: password} : {},
        ...privateKey ? {privateKey: privateKey} : {},
        ...passphrase ? {passphrase: passphrase} : {}
    }
}
