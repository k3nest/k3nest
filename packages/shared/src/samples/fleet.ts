import type {Finding, NodeRole, NodeView, Operation, OperationKind, OperationStep, Permitted, Plan, Reason, StepCode, StructureChange, StructurePlan} from '../index.js'
import {conflictsOf, isAgent, limitOf, type Member, stagesOf} from '../structure/index.js'

export type Choice = NonNullable<Operation['choices']>[number]

/**
 * What new nodes are made of. The memory in MiB, the disk in GiB
 */
export interface FleetOrder {
    count: number
    cpus: number
    memory: number
    disk: number
    role?: NodeRole
}

/**
 * A volume that lies on the disk of a node
 */
export interface FleetVolume {
    name: string
    namespace: string
    size: string
    usedBy: string
}

/**
 * The machine they are on. The memory in MiB, the disk in GiB
 */
export const FLEET_HOST: { cpus: number, memory: number, disk: number } = {cpus: 16, memory: 24576, disk: 412}

const VERSION: string = 'v1.37.3+k3s1'

/**
 * How long each step takes here, in milliseconds. Some of it is faster than in life: nobody watches for a minute and a half
 */
const TAKES: Record<StepCode, number> = {
    k3sFiles: 5000, prepare: 1200, start: 2500, reach: 9000, copy: 6000, waitServer: 0, install: 14000, waitReady: 7000, sync: 1500,
    cordon: 800, drain: 12000, powerOff: 5000, leaveCluster: 1500, deleteDisk: 2200, forget: 500,
    access: 2000, tailnet: 4000, podTest: 8000, leaveTailnet: 1500,
    leaveEtcd: 1500, switchRole: 6000, resize: 800, stopServers: 5000, resetEtcd: 11000, hostCopy: 6000, hostInstall: 4000, hostJoin: 5000,
    holdVolume: 500, stopWorkloads: 3000, newVolume: 2500, copyVolume: 9000, compareVolume: 4000, bindVolume: 1500, startWorkloads: 5000, releaseVolume: 1500
}

const INSTALL: StepCode[] = ['prepare', 'start', 'reach', 'copy', 'install', 'waitReady', 'sync']

const JOIN: StepCode[] = ['k3sFiles', 'access', 'copy', 'tailnet', 'install', 'waitReady', 'podTest', 'sync']

const ROLE: Record<NodeRole, StepCode[]> = {server: ['switchRole', 'waitReady'], agent: ['leaveEtcd', 'switchRole', 'waitReady']}

const RESIZE: StepCode[] = ['cordon', 'drain', 'powerOff', 'resize', 'start', 'reach', 'waitReady']

const LEAVE: StepCode[] = ['cordon', 'drain', 'powerOff', 'leaveCluster', 'deleteDisk']

/**
 * What a machine writes to its console meanwhile
 */
const CONSOLE: Partial<Record<StepCode, string[]>> = {
    start: ['[    0.000000] Booting Linux on physical CPU 0x0000000000', '[    1.204511] systemd[1]: Detected virtualization kvm.'],
    reach: ['[  OK  ] Reached target network-online.target', 'cloud-init: running \'modules:final\''],
    install: ['k3s: Installing k3s to /usr/local/bin/k3s', 'k3s: systemd: Starting k3s-agent', 'k3s: Running load balancer k3s-agent-load-balancer'],
    waitReady: ['k3s: Starting flannel with backend vxlan', 'k3s: Node controller sync successful']
}

const FAILURE: string = `level=info msg="Running load balancer k3s-agent-load-balancer 127.0.0.1:6444 -> [10.89.0.11:6443]"
level=info msg="Waiting to retrieve agent configuration; server is not ready: 503 Service Unavailable"
level=warning msg="Unable to connect to 10.89.0.11:6443: dial tcp 10.89.0.11:6443: i/o timeout"
level=error msg="Remotedialer proxy error; reconnecting..." error="dial tcp 10.89.0.11:6443: i/o timeout"`

const iso = (at: number): string => new Date(at).toISOString()

const refused = (code: string, params?: Reason['params']): Permitted => ({allowed: false, reason: {code: code, ...(params ? {params: params} : {})}})

/**
 * Whether an operation still has its node: it is going on, or somebody has to decide
 */
const isOpen = ({state, choices}: Operation): boolean => !['succeeded', 'cancelled'].includes(state) && (state !== 'failed' || !!choices?.length)

function stepsOf(codes: readonly StepCode[], done: number, startedAt: number): OperationStep[] {
    let at: number = startedAt
    return codes.map((code: StepCode, index: number): OperationStep => {
        const step: OperationStep = {code: code, state: index < done ? 'done' : index === done ? 'running' : 'pending', ...(code === limitOf(codes) ? {limit: true} : {})}
        if (index <= done) step.startedAt = iso(at)
        if (index < done) step.endedAt = iso(at += TAKES[code])
        return step
    })
}

/**
 * The nodes of a supervisor that does not exist, and what is done with them. It plays by itself: steps end after their time,
 * pods move one after the other, bytes are copied. The answers have the codes and the parameters of the real one
 */
export class Fleet {
    public nodes: NodeView[]

    /**
     * The newest first
     */
    public operations: Operation[]

    /**
     * The last line of the console of the nodes that are being installed
     */
    public lastLines: Record<string, string> = {}

    /**
     * How many pods a node carries, as the cluster says
     */
    public podsOf: (node: string) => number = (): number => 0

    /**
     * The volumes that are lost with a node
     */
    public volumesOf: (node: string) => FleetVolume[] = (): FleetVolume[] => []

    /**
     * When a node has left or joined, the workloads follow
     */
    public onMoved: (node: string, what: 'left' | 'joined') => void = (): void => undefined

    /**
     * What is written down of each operation
     */
    readonly #logs: Map<string, string> = new Map()

    /**
     * The operations that have to be over before one begins, and what it makes of its node
     */
    readonly #orders: Map<string, { after: string[], role?: NodeRole, size?: { cpus: number, memory: number, disk: string } }> = new Map()

    #next: number

    #count: number = 0

    /**
     * @param names the nodes that are there
     * @param now
     * @param calm whether nothing is going on, and nothing has failed
     */
    constructor(names: readonly string[], now: number, calm: boolean) {
        const indices: number[] = names.map((name: string): number => Number(name.replace(/\D/g, '')) || 1)
        this.nodes = indices.map((index: number): NodeView => this.machine(index))
        this.#next = Math.max(0, ...indices) + 1
        const day: number = 24 * 3600000
        this.operations = [
            this.record('node.add', names[names.length - 1], stepsOf(INSTALL, INSTALL.length, now - 1.1 * day), now - 1.1 * day, {state: 'succeeded', endedAt: iso(now - 1.1 * day + 42000)})
        ]
        if (calm) return
        //One that is being built, as somebody has just added it
        const building: string = `node${this.#next++}`
        const begun: Operation = this.record('node.add', building, stepsOf(INSTALL, 4, now - 19500), now - 19500, {cancellable: true})
        this.nodes.push(this.machine(Number(building.slice(4)), {installation: 'installing', kubernetes: {ready: false, schedulable: false, version: ''}, operation: begun.id}))
        //And one that did not work out
        const broken: string = `node${this.#next++}`
        const failure: Reason = {code: 'E_NOT_READY', raw: FAILURE}
        const steps: OperationStep[] = stepsOf(INSTALL, 5, now - 52 * 60000)
        steps[5] = {...steps[5], state: 'failed', endedAt: iso(now - 36 * 60000)}
        this.nodes.push(this.machine(Number(broken.slice(4)), {installation: 'failed', failure: failure, kubernetes: {ready: false, schedulable: false, version: ''}}))
        this.operations = [begun, this.record('node.add', broken, steps, now - 52 * 60000, {state: 'failed', error: failure, endedAt: iso(now - 36 * 60000)}), ...this.operations]
    }

    protected machine(index: number, changes: Partial<NodeView> = {}): NodeView {
        return {
            name: `node${index}`,
            kind: 'vm',
            role: index === 1 ? 'server' : 'agent',
            architecture: 'aarch64',
            address: `10.89.0.${10 + index}`,
            installation: 'installed',
            machine: {state: 'running', cpus: 2, memory: index === 1 ? 4096 : 3072, disk: '20G'},
            kubernetes: {ready: true, schedulable: true, version: VERSION},
            operation: null,
            can: {console: {allowed: true}, power: refused('E_RUNNING'), rebuild: {allowed: true}, remove: {allowed: true}, role: {allowed: true}, resize: {allowed: true}, drain: refused('E_REFUSED'), recover: refused('E_REFUSED')},
            ...changes
        }
    }

    protected record(kind: OperationKind, node: string | undefined, steps: OperationStep[], now: number, changes: Partial<Operation> = {}): Operation {
        const operation: Operation = {
            id: `${Math.round(now).toString(36)}${String(this.#count++).padStart(2, '0')}`,
            kind: kind,
            ...(node ? {node: node} : {}),
            by: {kind: 'user', name: 'admin'},
            state: 'running',
            steps: steps,
            cancellable: false,
            createdAt: iso(now),
            ...changes
        }
        this.#logs.set(operation.id, steps.filter(({startedAt}: OperationStep): boolean => !!startedAt).map(({code, state, startedAt}: OperationStep): string => `${startedAt} ${code}: ${state}`).join('\n').concat('\n', operation.error?.raw ? `${operation.error.raw}\n` : ''))
        return operation
    }

    /**
     * The nodes with what can be done with them now
     */
    public get views(): NodeView[] {
        return this.nodes.map((node: NodeView): NodeView => {
            const operation: Operation | undefined = this.operations.find((each: Operation): boolean => each.node === node.name && isOpen(each))
            const busy: Permitted | undefined = operation && refused('E_BUSY', {operation: operation.id, kind: operation.kind})
            const server: Permitted | undefined = node.role === 'server' && this.nodes.filter(({role}: NodeView): boolean => role === 'server').length === 1 ? refused('E_ONLY_SERVER') : undefined
            const installed: boolean = node.installation === 'installed'
            return {
                ...node,
                operation: operation?.id ?? null,
                can: {
                    console: node.machine?.state === 'running' ? {allowed: true} : refused('E_STOPPED'),
                    power: busy ?? (!installed ? refused('E_NOT_INSTALLED') : node.machine?.state === 'running' ? refused('E_RUNNING') : {allowed: true}),
                    rebuild: (installed ? server : undefined) ?? busy ?? {allowed: true},
                    remove: busy ?? {allowed: true},
                    role: installed ? busy ?? {allowed: true} : refused('E_NOT_INSTALLED'),
                    resize: node.kind === 'external' ? refused('E_EXTERNAL') : installed ? busy ?? {allowed: true} : refused('E_NOT_INSTALLED'),
                    //Not played
                    drain: refused('E_REFUSED'),
                    //The sample cluster always answers
                    recover: refused('E_REFUSED')
                }
            }
        })
    }

    public logOf(id: string): string {
        return this.#logs.get(id) ?? ''
    }

    /**
     * A node that has started k3s and is not ready yet: the last part of its installation
     */
    public joining(name: string, now: number): void {
        const at: number = INSTALL.indexOf('waitReady')
        const begun: number = now - INSTALL.slice(0, at).reduce((sum: number, code: StepCode): number => sum + TAKES[code], 0)
        const operation: Operation = this.record('node.add', name, stepsOf(INSTALL, at, begun), begun, {cancellable: true})
        this.operations = [operation, ...this.operations]
        this.change(name, {installation: 'installing', kubernetes: {ready: false, schedulable: true, version: VERSION}})
    }

    /**
     * Go on to now
     * @returns whether something has changed
     */
    public tick(now: number): boolean {
        let changed: boolean = false
        for (const operation of [...this.operations]) {
            if (operation.state === 'cancelling') {
                this.takenBack(operation, now)
                changed = true
            }
            if (operation.state === 'queued') {
                const before: (Operation | undefined)[] = (this.#orders.get(operation.id)?.after ?? []).map((id: string): Operation | undefined => this.operations.find((each: Operation): boolean => each.id === id))
                if (before.some((each: Operation | undefined): boolean => !!each && isOpen(each))) continue
                const failed: Operation | undefined = before.find((each: Operation | undefined): each is Operation => !!each && each.state !== 'succeeded')
                if (failed) this.update(operation.id, {state: 'interrupted', waitingFor: {code: 'WAIT_BEFORE', params: {kind: failed.kind, node: failed.node ?? ''}}, choices: ['continue']})
                else this.update(operation.id, {state: 'running', waitingFor: undefined, steps: operation.steps.map((step: OperationStep, index: number): OperationStep => index ? step : {...step, state: 'running', startedAt: iso(now)})})
                changed = true
                continue
            }
            if (operation.state !== 'running') continue
            const at: number = operation.steps.findIndex(({state}: OperationStep): boolean => state === 'running')
            const step: OperationStep | undefined = operation.steps[at]
            if (!step) continue
            const share: number = (now - Date.parse(step.startedAt!)) / (TAKES[step.code] || 1)
            if (share < 0) continue
            if (share >= 1) this.advance(operation, at, now)
            else if (step.code === 'copy') this.progress(operation, at, {done: Math.round(238 * share) * 1024 ** 2, total: 238 * 1024 ** 2, unit: 'bytes'})
            else if (step.code === 'drain') {
                const total: number = step.progress?.total ?? Math.max(1, this.podsOf(operation.node!))
                this.progress(operation, at, {done: Math.min(total, Math.floor((total + .5) * share)), total: total, unit: 'pods'})
            } else if (!this.write(operation, step, share)) continue
            changed = true
        }
        return changed
    }

    /**
     * What a set of changes would do
     */
    public planStructure(changes: StructureChange[]): StructurePlan {
        const members: Member[] = this.nodes.map(({name, role}: NodeView): Member => ({name: name, role: role}))
        const findings: Finding[] = conflictsOf(changes, members)
        const parts: StructurePlan['parts'] = stagesOf(changes, members).flat().map((index: number): StructurePlan['parts'][number] => {
            const change: StructureChange = changes[index]
            if (change.do === 'add') {
                const plan: Plan = this.planAddition({count: change.count, cpus: change.cpus ?? 2, memory: change.memory ?? 2048, disk: parseInt(change.disk ?? '20G'), role: change.role})
                return {change: index, nodes: String(plan.findings[0].params!.names).split(', '), plan: plan}
            }
            if (change.do === 'join') return {change: index, nodes: [change.machine.name], plan: this.simple('node.join', JOIN, [{code: 'MACHINE_NAME', level: 'ok', group: 'name', params: {name: change.machine.name}}])}
            const {node: name} = change
            const params: Record<string, string> = {node: name}
            if (change.do === 'remove') return {change: index, nodes: [name], plan: this.planRemoval(name, 'node.remove', !findings.length)!}
            if (change.do === 'role') return {change: index, nodes: [name], plan: this.simple('node.role', ROLE[change.role], [{code: 'ROLE_RESTARTS', level: 'note', group: 'cluster', params: params}])}
            return {change: index, nodes: [name], plan: this.simple('node.resize', RESIZE, [{code: 'NODE_RESTARTS', level: 'note', group: 'cluster', params: params}, {code: 'PODS_MOVE', level: 'note', group: 'pods', params: {...params, count: this.podsOf(name)}}])}
        })
        const losing: string[] = parts.filter(({plan}): boolean => plan.confirm === 'typed').flatMap(({nodes}): string[] => nodes)
        return {
            hash: JSON.stringify([changes.map((change: StructureChange): unknown => change.do === 'join' ? change.machine.name : change), parts.map(({plan}): string => plan.hash)]),
            findings: findings,
            parts: parts,
            startable: !!parts.length && !findings.length && parts.every(({plan}): boolean => plan.startable),
            ...(losing.length ? {confirm: losing.length === 1 ? losing[0] : String(losing.length)} : {})
        }
    }

    protected simple(kind: OperationKind, steps: StepCode[], findings: Finding[]): Plan {
        return {kind: kind, hash: `${kind}/${steps.length}`, findings: findings, steps: steps, startable: true, confirm: 'simple'}
    }

    /**
     * Carry out a set of changes: each waits for those before it
     * @returns the operations, in order
     */
    public applyStructure(changes: StructureChange[], by: Operation['by'], now: number): string[] {
        const all: string[] = []
        let before: string[] = []
        const order = (id: string, after: string[], what: { role?: NodeRole, size?: { cpus: number, memory: number, disk: string } } = {}): string => {
            this.#orders.set(id, {after: after, ...what})
            this.update(id, {state: 'queued'})
            all.push(id)
            return id
        }
        const parts = this.planStructure(changes).parts
        for (const stage of stagesOf(changes, this.nodes.map(({name, role}: NodeView): Member => ({name: name, role: role})))) {
            const ids: string[] = []
            for (const index of stage) {
                const change: StructureChange = changes[index]
                const after: string[] = isAgent(change) ? before : ids.length ? [ids.at(-1)!] : before
                if (change.do === 'add') for (const id of this.add({count: change.count, cpus: change.cpus ?? 2, memory: change.memory ?? 2048, disk: parseInt(change.disk ?? '20G'), role: change.role}, by, now)) ids.push(order(id, change.role === 'server' && ids.length ? [ids.at(-1)!] : after))
                else if (change.do === 'join') {
                    const {name, role, host, port} = change.machine
                    this.nodes = [...this.nodes, {...this.machine(0), name: name, kind: 'external', role: role, architecture: 'x86_64', address: '100.64.0.7', machine: null, external: {host: host, port: port, os: 'Ubuntu 24.04.5 LTS', tailnet: '100.64.0.7'}, installation: 'waiting', kubernetes: {ready: false, schedulable: false, version: ''}}]
                    ids.push(order(this.begin('node.join', name, JOIN, by, now, true), after))
                } else {
                    const {plan} = parts.find(({change: at}): boolean => at === index)!
                    ids.push(order(this.begin(plan.kind, change.node, plan.steps, by, now, true), after, change.do === 'role' ? {role: change.role} : change.do === 'resize' ? {size: {cpus: change.cpus, memory: change.memory, disk: change.disk}} : {}))
                }
            }
            before = ids
        }
        return all
    }

    public planAddition({count, cpus, memory, disk, role = 'agent'}: FleetOrder): Plan {
        const overhead: number = 256
        const machines: NonNullable<NodeView['machine']>[] = this.nodes.flatMap(({machine}: NodeView) => machine ? [machine] : [])
        const promised: number = machines.reduce((sum: number, machine): number => sum + machine.memory + overhead, 0)
        const wanted: number = count * (memory + overhead)
        const left: number = FLEET_HOST.memory - promised - wanted
        const given: number = machines.reduce((sum: number, machine): number => sum + machine.cpus, 0)
        const bytes: Record<string, number> = {wanted: disk * count, needed: 5 * count, free: FLEET_HOST.disk, promised: 18 * machines.length}
        const cores: Record<string, number> = {wanted: cpus * count, given: given, host: FLEET_HOST.cpus}
        const short: boolean = left < 512
        const tight: boolean = left < FLEET_HOST.memory / 10
        const crowded: boolean = cores.wanted + given > 2 * FLEET_HOST.cpus
        const findings: Finding[] = [
            {code: 'NAMES', level: 'ok', group: 'name', params: {names: Array.from({length: count}, (_: unknown, index: number): string => `node${this.#next + index}`).join(', '), count: count, cpus: cpus, memory: memory, disk: `${disk}G`}},
            this.nodes.length ? {code: 'SERVER_READY', level: 'ok', group: 'cluster', params: {node: 'node1'}} : {code: role === 'server' ? 'FIRST_SERVER' : 'SERVER_PLANNED', level: 'ok', group: 'cluster'},
            {code: 'FILES_CACHED', level: 'ok', group: 'host', params: {version: VERSION}},
            {code: short ? 'MEMORY_SHORT' : tight ? 'MEMORY_TIGHT' : 'MEMORY_OK', level: short ? 'blocker' : tight ? 'warning' : 'ok', group: 'host', params: {wanted: wanted, available: FLEET_HOST.memory, promised: promised, left: left, reserve: 512}},
            {code: disk * count > FLEET_HOST.disk ? 'DISK_TIGHT' : 'DISK_OK', level: disk * count > FLEET_HOST.disk ? 'warning' : 'ok', group: 'host', params: bytes},
            {code: crowded ? 'CPU_TIGHT' : 'CPU_OK', level: crowded ? 'warning' : 'ok', group: 'host', params: cores}
        ]
        return {kind: 'node.add', hash: `${count}x${cpus}x${memory}x${disk}/${this.#next}`, findings: findings, steps: INSTALL, startable: !short, confirm: 'simple'}
    }

    public add({count, cpus, memory, disk, role = 'agent'}: FleetOrder, by: Operation['by'], now: number): string[] {
        return Array.from({length: count}, (_: unknown, added: number): string => {
            const index: number = this.#next++
            this.nodes = [...this.nodes, this.machine(index, {role: role, installation: 'waiting', kubernetes: {ready: false, schedulable: false, version: ''}, machine: {state: 'stopped', cpus: cpus, memory: memory, disk: `${disk}G`}})]
            //They start one after the other, as on a machine without much to spare
            const operation: Operation = this.record('node.add', `node${index}`, stepsOf(INSTALL, 0, now + added * 2500), now, {by: by, cancellable: true})
            this.operations = [operation, ...this.operations]
            return operation.id
        })
    }

    /**
     * @param name
     * @param kind
     * @param replaced whether another server is there when this one goes
     */
    public planRemoval(name: string, kind: 'node.remove' | 'node.rebuild', replaced: boolean = false): Plan | undefined {
        const node: NodeView | undefined = this.views.find((each: NodeView): boolean => each.name === name)
        if (!node) return undefined
        const after: StepCode[] = kind === 'node.remove' ? ['forget'] : INSTALL
        const params: Record<string, string> = {node: name}
        const plan = (findings: Finding[], steps: StepCode[]): Plan => ({
            kind: kind,
            hash: `${kind}/${name}/${findings.map(({code, items}: Finding): string => `${code}${items?.length ?? ''}`).join()}`,
            findings: findings,
            steps: steps,
            startable: !findings.some(({level}: Finding): boolean => level === 'blocker'),
            confirm: findings.some(({level}: Finding): boolean => level === 'loss') ? 'typed' : 'simple'
        })
        if (node.operation) return plan([{code: 'NODE_BUSY', level: 'blocker', group: 'cluster', params: {...params, ...node.can.remove.reason?.params}}], ['powerOff', 'deleteDisk', ...after])
        if (node.role === 'server' && !node.can.rebuild.allowed && !replaced) return plan([{code: 'ONLY_SERVER', level: 'blocker', group: 'cluster', params: params}], ['powerOff', 'deleteDisk', ...after])
        if (!node.kubernetes?.version) return plan([{code: 'NOT_IN_CLUSTER', level: 'ok', group: 'cluster', params: params}], ['powerOff', 'deleteDisk', ...after])
        const silent: boolean = !node.kubernetes.ready
        const volumes: FleetVolume[] = this.volumesOf(name)
        return plan([
            {code: 'PODS_MOVE', level: 'note', group: 'pods', params: {...params, count: this.podsOf(name)}},
            {code: 'PODS_STAY', level: 'note', group: 'pods', params: {...params, count: 3}},
            {code: 'PODS_UNMANAGED', level: 'loss', group: 'pods', allow: 'unmanaged', params: {...params, count: 1}, items: [{name: 'debug-shell-x7', namespace: 'shop'}]},
            ...(volumes.length ? [{
                code: 'VOLUMES_LOST', level: 'loss' as const, group: 'volumes' as const, allow: 'localVolumes', params: {...params, count: volumes.length},
                items: volumes.map(({name: volume, namespace, size, usedBy}: FleetVolume) => ({name: volume, namespace: namespace, detail: {code: 'VOLUME', params: {volume: volume, size: size, usedBy: usedBy}}}))
            }] : []),
            {code: 'PODS_SCRATCH', level: 'warning', group: 'pods', params: {...params, count: 4}},
            ...(silent ? [{code: 'NODE_SILENT', level: 'loss' as const, group: 'cluster' as const, allow: 'unreachable', params: params}] : [])
        ], [...LEAVE.filter((code: StepCode): boolean => code !== 'drain' || !silent), ...after])
    }

    /**
     * Remove a node, or build it again
     * @param plan as it was shown
     * @param by
     * @param now
     */
    public take(name: string, plan: Plan, by: Operation['by'], now: number): string {
        return this.begin(plan.kind, name, plan.steps, by, now, true)
    }

    /**
     * Start the machine of a node that has ended
     */
    public start(name: string, by: Operation['by'], now: number): string {
        return this.begin('node.start', name, ['start', 'reach', 'waitReady'], by, now, false)
    }

    protected begin(kind: OperationKind, name: string, steps: readonly StepCode[], by: Operation['by'], now: number, cancellable: boolean): string {
        const operation: Operation = this.record(kind, name, stepsOf(steps, 0, now), now, {by: by, cancellable: cancellable})
        this.operations = [operation, ...this.operations]
        this.change(name, {failure: undefined})
        return operation.id
    }

    /**
     * What can be answered now
     */
    public choicesOf(id: string): Choice[] {
        const operation: Operation | undefined = this.operations.find((each: Operation): boolean => each.id === id)
        return operation ? [...new Set([...operation.choices ?? [], ...(operation.cancellable ? ['cancel' as const] : [])])] : []
    }

    /**
     * Answer an operation that waits, that has failed or that was interrupted
     * @returns whether the choice was one of those it offers
     */
    public decide(id: string, choice: Choice, now: number): boolean {
        if (!this.choicesOf(id).includes(choice)) return false
        const operation: Operation = this.operations.find((each: Operation): boolean => each.id === id)!
        this.note(id, now, `decided: ${choice}`)
        const open: Partial<Operation> = {waitingFor: undefined, choices: undefined, error: undefined}
        if (choice === 'cancel' || choice === 'restore') this.update(id, {...open, state: 'cancelling', cancellable: false})
        else {
            const past: boolean = operation.steps.some(({limit, state}: OperationStep): boolean => !!limit && state !== 'pending')
            const at: number = operation.steps.findIndex(({state}: OperationStep): boolean => state === 'running' || state === 'failed')
            //Who forces the pods off does not wait for them any more
            const startedAt: string = iso(choice === 'force' ? now - TAKES.drain : now)
            this.update(id, {...open, state: 'running', cancellable: !past && operation.kind !== 'node.start', steps: operation.steps.map((step: OperationStep, index: number): OperationStep => index === at ? {...step, state: 'running', startedAt: startedAt, endedAt: undefined} : step)})
        }
        return true
    }

    /**
     * Bring the newest operation that runs into a state in which somebody has to decide
     * @param what wait: a disruption budget keeps the pods; interrupt: the supervisor was restarted; fail: the step has failed
     * @returns whether there was one
     */
    public trouble(what: 'wait' | 'interrupt' | 'fail', now: number): boolean {
        const operation: Operation | undefined = this.operations.find(({state}: Operation): boolean => state === 'running')
        if (!operation) return false
        const back: Choice[] = operation.cancellable ? ['restore'] : []
        if (what === 'wait') this.update(operation.id, {state: 'waiting', waitingFor: {code: 'WAIT_BUDGET', params: {pods: 'shop/postgres-0, shop/rabbitmq-1'}}, choices: ['continue', 'force', 'cancel']})
        else if (what === 'interrupt') this.update(operation.id, {state: 'interrupted', waitingFor: {code: 'E_INTERRUPTED', raw: 'it was interrupted by the end of the supervisor'}, choices: ['continue', ...back], cancellable: false})
        else {
            const error: Reason = {code: 'E_UNREACHABLE', raw: 'ssh: connect to host 10.89.0.12 port 22: No route to host'}
            this.update(operation.id, {state: 'failed', error: error, choices: ['retry', ...back], cancellable: false, steps: operation.steps.map((step: OperationStep): OperationStep => step.state === 'running' ? {...step, state: 'failed', endedAt: iso(now)} : step)})
        }
        this.note(operation.id, now, `${what}: somebody has to decide`)
        return true
    }

    /**
     * Back to where it was: only before the step from which there is no way back
     */
    protected takenBack({id, kind, node, steps}: Operation, now: number): void {
        this.update(id, {state: 'cancelled', endedAt: iso(now), steps: steps.map((step: OperationStep): OperationStep => step.state === 'done' || step.state === 'failed' ? step : {...step, state: 'skipped'})})
        this.note(id, now, 'cancelled')
        if (kind === 'node.add' || kind === 'node.join') {
            this.nodes = this.nodes.filter(({name}: NodeView): boolean => name !== node)
            return
        }
        const before: NodeView | undefined = this.nodes.find(({name}: NodeView): boolean => name === node)
        if (before) this.change(before.name, {kubernetes: before.kubernetes && {...before.kubernetes, ready: !!before.kubernetes.version, schedulable: !!before.kubernetes.version}, machine: before.machine && {...before.machine, state: 'running'}})
    }

    protected change(name: string, changes: Partial<NodeView>): void {
        this.nodes = this.nodes.map((node: NodeView): NodeView => node.name === name ? {...node, ...changes} : node)
    }

    protected update(id: string, changes: Partial<Operation>): void {
        this.operations = this.operations.map((operation: Operation): Operation => operation.id === id ? Object.fromEntries(Object.entries({...operation, ...changes}).filter(([, value]: [string, unknown]): boolean => value !== undefined)) as unknown as Operation : operation)
    }

    protected note(id: string, now: number, text: string): void {
        this.#logs.set(id, `${this.logOf(id)}${iso(now)} ${text}\n`)
    }

    protected progress({id, steps}: Operation, at: number, progress: NonNullable<OperationStep['progress']>): void {
        this.update(id, {steps: steps.map((step: OperationStep, index: number): OperationStep => index === at ? {...step, progress: progress} : step)})
    }

    protected write({id, node}: Operation, {code}: OperationStep, share: number): boolean {
        const lines: string[] = CONSOLE[code] ?? []
        const line: string | undefined = lines[Math.min(lines.length - 1, Math.floor(share * lines.length))]
        if (!line || this.lastLines[node!] === line) return false
        this.lastLines = {...this.lastLines, [node!]: line}
        this.#logs.set(id, `${this.logOf(id)}${line}\n`)
        return true
    }

    protected advance({id, steps, node}: Operation, at: number, now: number): void {
        const name: string = node!
        const {code} = steps[at]
        const after: OperationStep | undefined = steps[at + 1]
        this.update(id, {
            steps: steps.map((step: OperationStep, index: number): OperationStep => index === at
                ? {...step, state: 'done', endedAt: iso(now), ...(step.progress ? {progress: {...step.progress, done: step.progress.total ?? step.progress.done}} : {})}
                : index === at + 1 ? {...step, state: 'running', startedAt: iso(now)} : step),
            ...(after?.limit ? {cancellable: false} : {}),
            ...(after ? {} : {state: 'succeeded', cancellable: false, endedAt: iso(now)})
        })
        this.note(id, now, `${code}: done`)
        const machine: NodeView['machine'] = this.nodes.find((each: NodeView): boolean => each.name === name)!.machine
        const {role, size} = this.#orders.get(id) ?? {}
        if (code === 'cordon') this.change(name, {kubernetes: {ready: true, schedulable: false, version: VERSION}})
        if (code === 'drain') this.onMoved(name, 'left')
        if (code === 'resize' && machine && size) this.change(name, {machine: {...machine, ...size}})
        if (code === 'switchRole' && role) this.change(name, {role: role})
        if (code === 'powerOff') this.change(name, {machine: machine && {...machine, state: 'stopped'}, kubernetes: {ready: false, schedulable: false, version: ''}})
        if (code === 'deleteDisk') this.change(name, {installation: 'waiting'})
        if (code === 'start') this.change(name, {machine: machine && {...machine, state: 'running'}})
        if (code === 'copy') this.change(name, {installation: 'installing'})
        if (code === 'forget') this.nodes = this.nodes.filter((each: NodeView): boolean => each.name !== name)
        if (code === 'sync' || (code === 'waitReady' && !after)) {
            this.change(name, {installation: 'installed', kubernetes: {ready: true, schedulable: true, version: VERSION, ...(machine ? {} : {capacity: {cpus: 4, memory: 7936}})}})
            this.onMoved(name, 'joined')
        }
    }
}
