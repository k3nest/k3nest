import {Controller, type HTTPServiceProxy} from 'lakutata/com/entrypoint'
import {CLIAction} from 'lakutata/decorator/ctrl'
import {Inject} from 'lakutata/decorator/di'

/**
 * How long the supervisor has to answer, in milliseconds
 */
export const TIMEOUT: number = 10000

export class StatusController extends Controller {
    @Inject('supervisor')
    protected readonly supervisor: HTTPServiceProxy

    /**
     * k3nest status
     */
    @CLIAction('status', {description: 'Show the state of the supervisor'})
    public async status(): Promise<unknown> {
        return this.supervisor.invoke({cmd: 'status'}, TIMEOUT)
    }
}
