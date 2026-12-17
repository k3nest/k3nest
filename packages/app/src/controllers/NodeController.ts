import {Controller, type HTTPContext, Result, type StatusResult} from 'lakutata/com/entrypoint'
import {GET, POST, Prefix, PUT} from 'lakutata/decorator/ctrl'
import {Inject} from 'lakutata/decorator/di'
import type {ClusterRanges, MachineIntroduction, MachineOrder, NodeView, Operation, Plan, StructureChange, StructurePlan} from 'shared'
import type {Permission} from 'shared/access'
import type {Audit} from '../components/Audit.js'
import type {ClusterRecovery} from '../components/ClusterRecovery.js'
import type {ExternalMachines} from '../components/ExternalMachines.js'
import type {HostCapacity} from '../components/HostCapacity.js'
import type {NodeLifecycle} from '../components/NodeLifecycle.js'
import type {NodeViews} from '../components/NodeViews.js'
import type {OutsideConnection} from '../components/OutsideConnection.js'
import type {Structure} from '../components/Structure.js'
import {ConfirmedDTO, KubeconfigDTO, MachineAddressDTO, MachineOrderDTO, NodeNameDTO, PowerDTO} from '../dtos/NodeDTOs.js'
import {RangesDTO, type StructureChangeDTO, StructureOrderDTO, StructurePlanDTO} from '../dtos/StructureDTOs.js'
import {IncompleteChangeException} from '../exceptions/RefusedException.js'
import type {HostFacts} from '../lib/capacity.js'
import type {MachineSize} from '../lib/nodes.js'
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

    @Inject('structure')
    protected readonly structure: Structure

    @Inject('outsideConnection')
    protected readonly outside: OutsideConnection

    @Inject('recovery')
    protected readonly recovery: ClusterRecovery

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
     * What the host still has room for, and what a new node is like unless somebody says otherwise
     */
    @GET('/host', requires('cluster.view'))
    public async host(): Promise<HostFacts & { defaults: MachineSize }> {
        return {...await this.capacity.facts(), defaults: this.lifecycle.sizeOf({})}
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
     * The addresses of the cluster
     */
    @GET('/structure/ranges', requires('cluster.view'))
    public async ranges(): Promise<ClusterRanges> {
        return this.structure.ranges
    }

    /**
     * Choose the addresses of a cluster that has no node yet
     */
    @PUT('/structure/ranges', RangesDTO, requires('nodes.add'))
    public async setRanges({pods, services}: RangesDTO): Promise<ClusterRanges> {
        await this.structure.setRanges({pods: pods, services: services})
        this.audit.record({action: 'structure.ranges', result: 'done', session: this.current.session, params: {pods: pods, services: services}})
        return this.structure.ranges
    }

    /**
     * Connect this k3nest, which has no cluster yet, to one that it did not make. What is in the kubeconfig is in no log
     */
    @POST('/connection', KubeconfigDTO, requires('nodes.add.external'))
    public async connect({kubeconfig}: KubeconfigDTO): Promise<{ address: string }> {
        const session: Session = this.current.session
        const address: string = await this.limited((): Promise<string> => this.outside.connect(kubeconfig, this.requestSignal))
        this.audit.record({action: 'cluster.connect', result: 'done', session: session, target: address})
        return {address: address}
    }

    /**
     * What a set of changes of the structure of the cluster would do
     */
    @POST('/structure/plan', StructurePlanDTO, requires('nodes.add'))
    public async planStructure({changes}: StructurePlanDTO): Promise<StructurePlan> {
        return this.limited((): Promise<StructurePlan> => this.structure.plan(changes.map(changeOf), this.requestSignal))
    }

    /**
     * Carry out a set of changes. Each kind of them needs its own permission: whoever administers the cluster can do anything on a
     * machine that is added, so the password has to have been typed in the last minutes
     */
    @POST('/structure', StructureOrderDTO, requires('nodes.add'))
    public async applyStructure({changes: sent, plan, allow, confirm}: StructureOrderDTO): Promise<StatusResult> {
        const session: Session = this.current.session
        const changes: StructureChange[] = sent.map(changeOf)
        const permissions: Set<Permission> = new Set(changes.map(({do: kind}: StructureChange): Permission => PERMISSION_OF[kind]))
        const vouch = (): void => permissions.forEach((permission: Permission): void => this.vouch(permission))
        //Already now, so that the password is asked for before the plan is made
        vouch()
        const operations: Operation[] = await this.limited((): Promise<Operation[]> => this.structure.apply(changes, {
            by: this.by,
            plan: plan,
            allow: allow,
            ...(confirm === undefined ? {} : {confirm: confirm}),
            vouch: vouch
            //Each as soon as it is ordered: should a later one fail, the ones before are under way
        }, NEVER, ({id, kind, node}: Operation, change: StructureChange): void => this.audit.record({action: kind, result: 'done', session: session, target: node, operation: id, params: auditOf(change)})))
        if (allow.length) this.audit.record({action: 'structure.losses', result: 'done', session: session, params: {lost: allow.join(', ')}})
        return Result.status(202, {operations: operations.map(({id}: Operation): string => id)})
    }

    /**
     * What building a node again would do. Only for who may order it: a plan reads the pods of the whole cluster. Removing one is a
     * change of the structure
     */
    @GET('/nodes/:name/rebuild/plan', NodeNameDTO, requires('nodes.rebuild'))
    public async planRebuild({name}: NodeNameDTO): Promise<Plan> {
        return this.limited((): Promise<Plan> => this.lifecycle.planRemoval(name, 'node.rebuild', this.requestSignal))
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
        const {name, plan, allow, confirm} = input
        const session: Session = this.current.session
        const {id} = await this.limited((): Promise<Operation> => this.lifecycle.remove(name, 'node.rebuild', {
            by: this.by,
            plan: plan,
            allow: allow,
            ...(confirm === undefined ? {} : {confirm: confirm}),
            vouch: ({steps}: Plan): void => vouch(isInstalled() || steps.includes('leaveCluster'))
        }, NEVER))
        this.audit.record({action: 'node.rebuild', result: 'done', session: session, target: name, operation: id, params: allow.length ? {lost: allow.join(', ')} : {}})
        return Result.status(202, {operation: id})
    }

    /**
     * What going on with this server alone would do, when the others are lost
     */
    @GET('/nodes/:name/recover/plan', NodeNameDTO, requires('nodes.rebuild'))
    public async planRecovery({name}: NodeNameDTO): Promise<Plan> {
        return this.limited((): Promise<Plan> => this.recovery.plan(name, this.requestSignal))
    }

    /**
     * Go on with this server alone: the others are no part of the cluster any more
     * @param input
     */
    @POST('/nodes/:name/recover', ConfirmedDTO, requires('nodes.change'))
    public async recover({name, plan, allow, confirm}: ConfirmedDTO): Promise<StatusResult> {
        const session: Session = this.current.session
        const {id} = await this.limited((): Promise<Operation> => this.recovery.recover(name, {
            by: this.by,
            plan: plan,
            allow: allow,
            ...(confirm === undefined ? {} : {confirm: confirm}),
            vouch: (): void => this.vouch('nodes.change')
        }, NEVER))
        this.audit.record({action: 'cluster.recover', result: 'done', session: session, target: name, operation: id})
        return Result.status(202, {operation: id})
    }

    /**
     * What draining a node would do
     */
    @GET('/nodes/:name/drain/plan', NodeNameDTO, requires('nodes.rebuild'))
    public async planDrain({name}: NodeNameDTO): Promise<Plan> {
        return this.limited((): Promise<Plan> => this.lifecycle.planDrain(name, this.requestSignal))
    }

    /**
     * Move the pods of a node to the others. It takes no new ones until somebody lets them
     * @param input
     */
    @POST('/nodes/:name/drain', ConfirmedDTO, requires('nodes.change'))
    public async drain({name, plan, allow, confirm}: ConfirmedDTO): Promise<StatusResult> {
        const session: Session = this.current.session
        const {id} = await this.limited((): Promise<Operation> => this.lifecycle.drainNode(name, {
            by: this.by,
            plan: plan,
            allow: allow,
            ...(confirm === undefined ? {} : {confirm: confirm}),
            vouch: (): void => this.vouch('nodes.change')
        }, NEVER))
        this.audit.record({action: 'node.drain', result: 'done', session: session, target: name, operation: id, params: allow.length ? {lost: allow.join(', ')} : {}})
        return Result.status(202, {operation: id})
    }

    @POST('/nodes/:name/power', PowerDTO, requires('nodes.power'))
    public async power({name}: PowerDTO): Promise<StatusResult> {
        const session: Session = this.current.session
        const {id} = await this.lifecycle.start(name, this.by)
        this.audit.record({action: 'node.start', result: 'done', session: session, target: name, operation: id})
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
 * What each kind of change needs
 */
const PERMISSION_OF: Readonly<Record<StructureChange['do'], Permission>> = {
    //With its address in the local network, if it gets one: that asks for no password either, as the machine itself does not
    add: 'nodes.add',
    join: 'nodes.add.external',
    role: 'nodes.change',
    resize: 'nodes.change',
    remove: 'nodes.remove'
}

/**
 * A change as the components take it: with all that belongs to it, and nothing else
 */
function changeOf({do: kind, node, role, count, cpus, memory, disk, lan, machine}: StructureChangeDTO): StructureChange {
    if (kind === 'add' && role) return {do: 'add', role: role, count: count ?? 1, ...cpus === undefined ? {} : {cpus: cpus}, ...memory === undefined ? {} : {memory: memory}, ...disk === undefined ? {} : {disk: disk}, ...lan ? {lan: lan} : {}}
    if (kind === 'join' && machine) return {do: 'join', machine: orderOf(machine)}
    if (kind === 'role' && node && role) return {do: 'role', node: node, role: role}
    if (kind === 'resize' && node && cpus && memory && disk) return {do: 'resize', node: node, cpus: cpus, memory: memory, disk: disk}
    if (kind === 'remove' && node) return {do: 'remove', node: node}
    throw new IncompleteChangeException('Something is missing in the change {change}', {change: kind})
}

/**
 * What the audit log says of a change: never what enters a machine
 */
function auditOf(change: StructureChange): Record<string, string | number> {
    switch (change.do) {
        case 'join':
            return {role: change.machine.role, host: change.machine.host, port: change.machine.port, user: change.machine.user}
        case 'remove':
            return {}
        case 'role':
            return {role: change.role}
        case 'resize':
            return {cpus: change.cpus, memory: change.memory, disk: change.disk}
        case 'add':
            return {role: change.role, ...change.cpus === undefined ? {} : {cpus: change.cpus}, ...change.memory === undefined ? {} : {memory: change.memory}, ...change.disk === undefined ? {} : {disk: change.disk}, ...change.lan ? {lan: change.lan} : {}}
    }
}

/**
 * The order as the components take it: only what was given
 */
function orderOf({host, port, hostKey, name, role, user, password, privateKey, passphrase}: MachineOrderDTO): MachineOrder {
    return {
        host: host,
        port: port,
        hostKey: hostKey,
        name: name,
        role: role,
        user: user,
        ...password ? {password: password} : {},
        ...privateKey ? {privateKey: privateKey} : {},
        ...passphrase ? {passphrase: passphrase} : {}
    }
}
