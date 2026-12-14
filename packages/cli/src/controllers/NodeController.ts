import {Controller, type EventsResult, type HTTPServiceProxy, Result} from 'lakutata/com/entrypoint'
import {CLIAction} from 'lakutata/decorator/ctrl'
import {Inject} from 'lakutata/decorator/di'
import type {NodeView, Operation, Plan} from 'shared'
import {AddDTO, RemoveDTO, StartDTO} from '../dtos/NodeDTOs.js'
import {follow, TIMEOUT} from '../lib/follow.js'
import {lossesOf, nodesTable, planText} from '../lib/print.js'

export class NodeController extends Controller {
    @Inject('supervisor')
    protected readonly supervisor: HTTPServiceProxy

    /**
     * k3nest node list
     */
    @CLIAction('node list', {description: 'Show the nodes'})
    public async list(): Promise<string> {
        return nodesTable(await this.supervisor.invoke({cmd: 'node.list'}, TIMEOUT) as NodeView[])
    }

    /**
     * k3nest node add --count 2 --yes
     * @param input
     */
    @CLIAction('node add', AddDTO, {description: 'Add virtual machines to the cluster'})
    public async add({yes, wait, force, ...wanted}: AddDTO): Promise<string | EventsResult> {
        const plan = await this.supervisor.invoke({cmd: 'node.add.plan', ...wanted}, TIMEOUT) as Plan
        const options: string = [...Object.entries(wanted).map(([name, value]): string => ` --${name} ${value}`), force ? ' --force' : ''].join('')
        if (!yes) return `${planText(plan)}\n${plan.startable || force ? this.howTo(`node add${options} --yes`) : 'It cannot be done.'}`
        return this.order(plan, wait, (): Promise<Operation[]> => this.supervisor.invoke({cmd: 'node.add', ...wanted, force: force}, TIMEOUT) as Promise<Operation[]>)
    }

    /**
     * k3nest node remove node2 --yes --lose localVolumes
     * @param input
     */
    @CLIAction('node remove <node>', RemoveDTO, {description: 'Move the pods of a node away, take it out of the cluster and delete its disk'})
    public async remove(input: RemoveDTO): Promise<string | EventsResult> {
        return this.replace('remove', input)
    }

    /**
     * k3nest node rebuild node2 --yes
     * @param input
     */
    @CLIAction('node rebuild <node>', RemoveDTO, {description: 'Delete the disk of a node and build it again under the same name'})
    public async rebuild(input: RemoveDTO): Promise<string | EventsResult> {
        return this.replace('rebuild', input)
    }

    /**
     * k3nest node start node2
     * @param input
     */
    @CLIAction('node start <node>', StartDTO, {description: 'Start a node whose machine has ended'})
    public async start({node, wait}: StartDTO): Promise<string | EventsResult> {
        return this.watch([await this.supervisor.invoke({cmd: 'node.start', name: node}, TIMEOUT) as Operation], wait)
    }

    protected async replace(what: 'remove' | 'rebuild', {node, yes, wait, lose}: RemoveDTO): Promise<string | EventsResult> {
        const plan = await this.supervisor.invoke({cmd: 'node.plan', name: node, for: what}, TIMEOUT) as Plan
        const losses: string[] = lossesOf(plan)
        const how: string = this.howTo(`node ${what} ${node} --yes${losses.map((loss: string): string => ` --lose ${loss}`).join('')}`)
        if (!yes) return `${planText(plan)}\n${plan.startable ? how : 'It cannot be done.'}`
        const missing: string[] = losses.filter((loss: string): boolean => !lose.includes(loss))
        if (missing.length) throw new Error(`something would be lost that was not named: ${missing.join(', ')}\n${planText(plan)}\n${how}`)
        return this.order(plan, wait, async (): Promise<Operation[]> => [await this.supervisor.invoke({
            cmd: `node.${what}`,
            name: node,
            plan: plan.hash,
            allow: lose,
            //Typed with the command
            confirm: node
        }, TIMEOUT) as Operation])
    }

    /**
     * Show what will happen, then make it happen
     */
    protected async order(plan: Plan, wait: boolean, give: () => Promise<Operation[]>): Promise<string | EventsResult> {
        const operations: Operation[] = await give()
        return this.watch(operations, wait, planText(plan))
    }

    protected watch(operations: Operation[], wait: boolean, first?: string): string | EventsResult {
        if (!wait) return [...(first ? [first] : []), ...operations.map(({id, node}: Operation): string => `${node}: operation ${id}`)].join('\n')
        return Result.events(async (send: (data: unknown) => void): Promise<void> => {
            if (first) send(first)
            await follow(this.supervisor, operations, send)
        })
    }

    protected howTo(command: string): string {
        return `Nothing was done. To do it: k3nest ${command}`
    }
}
