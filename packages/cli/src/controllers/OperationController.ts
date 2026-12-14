import {Controller, type EventsResult, type HTTPServiceProxy, Result} from 'lakutata/com/entrypoint'
import {CLIAction} from 'lakutata/decorator/ctrl'
import {Inject} from 'lakutata/decorator/di'
import type {Operation} from 'shared'
import {OperationDTO, OperationsDTO} from '../dtos/NodeDTOs.js'
import {follow, TIMEOUT} from '../lib/follow.js'
import {operationsTable, operationText} from '../lib/print.js'

export class OperationController extends Controller {
    @Inject('supervisor')
    protected readonly supervisor: HTTPServiceProxy

    /**
     * k3nest operations --node node2
     * @param input
     */
    @CLIAction('operations', OperationsDTO, {description: 'Show what is being done to the nodes, and what was done'})
    public async list({node}: OperationsDTO): Promise<string> {
        const operations = await this.supervisor.invoke({cmd: 'operations'}, TIMEOUT) as Operation[]
        return operationsTable(operations.filter((operation: Operation): boolean => !node || operation.node === node))
    }

    /**
     * k3nest operation mxm2yxcwwn cancel
     * @param input
     */
    @CLIAction('operation <id> [choice]', OperationDTO, {description: 'Show an operation, or decide what becomes of it: cancel, continue, force, retry, restore'})
    public async operation({id, choice, log}: OperationDTO): Promise<string | EventsResult> {
        if (choice) {
            const operation = await this.supervisor.invoke({cmd: 'operation.decide', id: id, choice: choice}, TIMEOUT) as Operation
            return Result.events((send: (data: unknown) => void): Promise<void> => follow(this.supervisor, [operation], send).catch((error: Error): void => {
                //It was asked for
                if (!['cancel', 'restore'].includes(choice)) throw error
            }))
        }
        const operation = await this.supervisor.invoke({cmd: 'operation', id: id}, TIMEOUT) as Operation
        if (!log) return operationText(operation)
        return (await this.supervisor.invoke({cmd: 'operation.log', id: id, after: 0}, TIMEOUT) as { text: string }).text
    }
}
