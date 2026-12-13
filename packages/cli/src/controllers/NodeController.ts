import {Controller, type HTTPServiceProxy} from 'lakutata/com/entrypoint'
import {CLIAction} from 'lakutata/decorator/ctrl'
import {Inject} from 'lakutata/decorator/di'
import {RebuildDTO} from '../dtos/RebuildDTO.js'
import {TIMEOUT} from './StatusController.js'

export class NodeController extends Controller {
    @Inject('supervisor')
    protected readonly supervisor: HTTPServiceProxy

    /**
     * k3nest rebuild node2
     * @param input
     */
    @CLIAction('rebuild <node>', RebuildDTO, {description: 'Destroy a node whose installation failed, and build it again'})
    public async rebuild(input: RebuildDTO): Promise<unknown> {
        return this.supervisor.invoke({cmd: 'rebuild', node: input.node, force: input.force}, TIMEOUT)
    }
}
