import {Component} from 'lakutata'
import {Inject} from 'lakutata/decorator/di'
import {createHash} from 'node:crypto'
import {type ClusterRanges, type Finding, lossKey, type Operation, type Plan, type StructureChange, type StructurePlan} from 'shared'
import {bringsServer, conflictsOf, isAgent, type Member, outcomeOf, stagesOf} from 'shared/structure'
import {LanTakenException, NotConfirmedException, PlanChangedException, RangesException, RefusedException} from '../exceptions/RefusedException.js'
import {SetupException} from '../exceptions/SetupException.js'
import {type MachineSize, type NodeRecord} from '../lib/nodes.js'
import type {ExternalMachines} from './ExternalMachines.js'
import type {HostCapacity} from './HostCapacity.js'
import type {LanAddresses} from './LanAddresses.js'
import type {NodeLifecycle, Planned} from './NodeLifecycle.js'
import type {NodeRegistry} from './NodeRegistry.js'

/**
 * One of the changes, read and ready to be ordered
 */
interface Part {
    change: number
    nodes: string[]
    plan: Plan
    /**
     * Order it
     * @param by
     * @param after the operations that have to have succeeded before
     */
    start: (by: Operation['by'], after: string[]) => Promise<Operation[]>
}

/**
 * What a person agreed to, with the order of a set of changes
 */
export interface StructureConfirmation {
    by: Operation['by']
    plan: string
    /**
     * The losses that were accepted, by lossKey()
     */
    allow: string[]
    confirm?: string
    /**
     * Throws when the one who ordered it may not, or not any more
     */
    vouch?: () => void
}

/**
 * Changes of the structure of the cluster, several at once: nodes that come, go, and get another role or another size. Each is
 * an operation of its own, and waits for those that have to come before it. When one of them does not succeed, the rest waits
 * for a person
 */
export class Structure extends Component {
    @Inject('registry')
    protected readonly registry: NodeRegistry

    @Inject('lifecycle')
    protected readonly lifecycle: NodeLifecycle

    @Inject('externalMachines')
    protected readonly externalMachines: ExternalMachines

    @Inject('capacity')
    protected readonly capacity: HostCapacity

    @Inject('lanAddresses')
    protected readonly lanAddresses: Pick<LanAddresses, 'check'>

    /**
     * The addresses of the cluster
     */
    public get ranges(): ClusterRanges {
        const {prefix, pods, services} = this.registry.network
        return {pods: pods, services: services, machines: `${prefix}.0/24`}
    }

    /**
     * Give a cluster that has no node yet other addresses
     * @param ranges
     */
    public async setRanges({pods, services}: Omit<ClusterRanges, 'machines'>): Promise<void> {
        await this.registry.setNetwork({...this.registry.network, pods: pods, services: services}).catch((error: Error): never => {
            if (error instanceof SetupException) throw new RangesException(error.message)
            throw error
        })
    }

    /**
     * What a set of changes would do. Nothing is changed
     * @param changes
     * @param signal
     */
    public async plan(changes: StructureChange[], signal: AbortSignal): Promise<StructurePlan> {
        return (await this.read(changes, signal)).plan
    }

    /**
     * Carry out a set of changes, as a person ordered it after having seen the plan
     * @param changes
     * @param confirmation
     * @param signal
     * @param told what is called with each operation as soon as it is ordered, and the change it is of
     * @returns the operations, in order
     */
    public async apply(changes: StructureChange[], {by, plan: hash, allow, confirm, vouch}: StructureConfirmation, signal: AbortSignal, told: (operation: Operation, change: StructureChange) => void = (): void => undefined): Promise<Operation[]> {
        const {plan, stages} = await this.read(changes, signal)
        if (plan.hash !== hash) throw new PlanChangedException('The situation has changed since the plan was made: look at it again')
        if (!plan.startable) throw new RefusedException('The changes cannot be made: {problems}', {
            problems: [...plan.findings, ...plan.parts.flatMap(({plan: {findings}}): Finding[] => findings)].filter(({level}: Finding): boolean => level === 'blocker').map(({code}: Finding): string => code).join(', ')
        })
        const missing: string[] = plan.parts.flatMap(({nodes: [node], plan: {findings}}): string[] => findings.flatMap(({allow: key}: Finding): string[] => key ? [lossKey(node, key)] : [])).filter((key: string): boolean => !allow.includes(key))
        if (missing.length) throw new NotConfirmedException('What would be lost was not accepted: {losses}', {losses: missing.join(', ')})
        if (plan.confirm !== undefined && confirm !== plan.confirm) throw new NotConfirmedException('Something would be lost: {confirm} has to be typed', {confirm: plan.confirm})
        //Nothing is waited for from here until the first order is taken
        vouch?.()
        const operations: Operation[] = []
        let before: string[] = []
        for (const {parts, together} of stages) {
            const ids: string[] = []
            let after: string[] = before
            for (const {start, change} of parts) {
                const ordered: Operation[] = await start(by, after)
                for (const operation of ordered) told(operation, changes[change])
                operations.push(...ordered)
                ids.push(...ordered.map(({id}: Operation): string => id))
                if (!together) after = ordered.map(({id}: Operation): string => id)
            }
            before = ids
        }
        return operations
    }

    /**
     * Read everything the changes are about
     */
    protected async read(changes: StructureChange[], signal: AbortSignal): Promise<{ plan: StructurePlan, stages: { parts: Part[], together: boolean }[] }> {
        const nodes: Member[] = this.registry.nodes.map(({name, role}: NodeRecord): Member => ({name: name, role: role}))
        const addresses: string[] = changes.flatMap((change: StructureChange): string[] => change.do === 'add' && change.lan ? Array<string>(change.count).fill(change.lan) : [])
        const twice: string | undefined = addresses.find((address: string, i: number): boolean => addresses.indexOf(address) !== i)
        if (twice) throw new LanTakenException('{address} is meant for two machines', {address: twice})
        const order: number[][] = stagesOf(changes, nodes)
        const {servers, nodes: left} = outcomeOf(changes, nodes)
        const findings: Finding[] = conflictsOf(changes, nodes)
        const sequence: number[] = order.flat()
        //With the last node goes the cluster: there is no etcd to leave then
        const last: number | undefined = left ? undefined : sequence.at(-1)
        const stages: { parts: Part[], together: boolean }[] = []
        for (const stage of order) {
            const parts: Part[] = []
            for (const index of stage) {
                const former: StructureChange[] = sequence.slice(0, sequence.indexOf(index)).map((at: number): StructureChange => changes[at])
                parts.push(await this.part(changes[index], index, {server: former.some(bringsServer), machines: former.reduce((sum: number, change: StructureChange): number => sum + (change.do === 'add' ? change.count : 0), 0), others: left > 0, ...index === last ? {last: true} : {}}, signal))
            }
            stages.push({parts: parts, together: isAgent(changes[stage[0]])})
        }
        const parts: Part[] = stages.flatMap(({parts: some}): Part[] => some)
        //Each part was looked at alone: together they may want more than the host has
        const sizes: MachineSize[] = changes.flatMap((change: StructureChange): MachineSize[] => change.do === 'add' ? Array.from({length: change.count}, (): MachineSize => this.lifecycle.sizeOf(change)) : [])
        if (changes.filter((change: StructureChange): boolean => change.do === 'add').length > 1) findings.push(...(await this.capacity.assessAll(sizes)).filter(({level, code}: Finding): boolean => level === 'blocker' && !parts.some(({plan}: Part): boolean => plan.findings.some((found: Finding): boolean => found.level === 'blocker' && found.code === code))))
        const losing: string[] = parts.filter(({plan}: Part): boolean => plan.confirm === 'typed').flatMap(({nodes: names}: Part): string[] => names)
        return {
            stages: stages,
            plan: {
                hash: createHash('sha256').update(JSON.stringify([findings.map(({code, params}: Finding): unknown[] => [code, params]), parts.map(({change, plan}: Part): unknown[] => [change, plan.hash]), servers, left])).digest('hex').slice(0, 16),
                findings: findings,
                parts: parts.map(({change, nodes: names, plan}: Part): StructurePlan['parts'][number] => ({change: change, nodes: names, plan: plan})),
                startable: !!parts.length && [...findings, ...parts.flatMap(({plan}: Part): Finding[] => plan.findings)].every(({level}: Finding): boolean => level !== 'blocker'),
                ...losing.length ? {confirm: losing.length === 1 ? losing[0] : String(losing.length)} : {}
            }
        }
    }

    /**
     * Read what one of the changes is about
     */
    protected async part(change: StructureChange, index: number, planned: Planned, signal: AbortSignal): Promise<Part> {
        switch (change.do) {
            case 'add': {
                const {role, count, cpus, memory, disk, lan} = change
                if (lan) await this.lanAddresses.check(undefined, lan)
                const size: Partial<MachineSize> = {...cpus === undefined ? {} : {cpus: cpus}, ...memory === undefined ? {} : {memory: memory}, ...disk === undefined ? {} : {disk: disk}}
                const plan: Plan = await this.lifecycle.planAdd(size, count, role, signal, planned)
                return {change: index, nodes: String(plan.findings.find(({code}: Finding): boolean => code === 'NAMES')?.params?.names ?? '').split(', ').filter(Boolean), plan: plan, start: (by: Operation['by'], after: string[]): Promise<Operation[]> => this.lifecycle.enlist(size, count, role, by, {force: false, after: after, ...(lan ? {lan: lan} : {})}, signal)}
            }
            case 'join': {
                const {plan, start} = await this.externalMachines.prepare(change.machine, signal, planned.server)
                return {change: index, nodes: [change.machine.name], plan: plan, start: async (by: Operation['by'], after: string[]): Promise<Operation[]> => [await start(by, after)]}
            }
            case 'role': {
                const {node, role} = change
                const plan: Plan = await this.lifecycle.planRole(node, role, signal, planned)
                return {change: index, nodes: [node], plan: plan, start: async (by: Operation['by'], after: string[]): Promise<Operation[]> => [await this.lifecycle.change(plan, node, {role: role}, by, after)]}
            }
            case 'resize': {
                const {node, cpus, memory, disk} = change
                const size: MachineSize = {cpus: cpus, memory: memory, disk: disk}
                const plan: Plan = await this.lifecycle.planResize(node, size, signal)
                return {change: index, nodes: [node], plan: plan, start: async (by: Operation['by'], after: string[]): Promise<Operation[]> => [await this.lifecycle.change(plan, node, {size: size}, by, after)]}
            }
            case 'remove': {
                const {node} = change
                const plan: Plan = await this.lifecycle.planRemoval(node, 'node.remove', signal, planned)
                return {change: index, nodes: [node], plan: plan, start: async (by: Operation['by'], after: string[]): Promise<Operation[]> => [await this.lifecycle.takeOut(plan, node, by, after)]}
            }
        }
    }
}
