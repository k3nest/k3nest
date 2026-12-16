import {DTO} from 'lakutata'
import {Expect} from 'lakutata/decorator/dto'

/**
 * What every command that orders something takes
 */
export class OrderDTO extends DTO {
    @Expect(DTO.Boolean().default(false).description('Do it. Without it, only what would happen is shown'))
    public yes: boolean

    @Expect(DTO.Boolean().default(true).description('Wait until it is done, and show how far it is'))
    public wait: boolean
}

/**
 * k3nest node add
 */
export class AddDTO extends OrderDTO {
    @Expect(DTO.Number().integer().min(1).optional().description('The processors of each node; as the cluster was made with by default'))
    public cpus?: number

    @Expect(DTO.Number().integer().min(512).optional().description('The memory of each node, in MiB; as the cluster was made with by default'))
    public memory?: number

    @Expect(DTO.String().pattern(/^\d+[MGT]$/).optional().description('The size of the disk of each node, such as 20G; as the cluster was made with by default'))
    public disk?: string

    @Expect(DTO.Number().integer().min(1).default(1).description('How many nodes'))
    public count: number

    @Expect(DTO.String().valid('server', 'agent').default('agent').description('server runs the control plane, agent the workloads. A new cluster begins with a server'))
    public role: 'server' | 'agent'

    @Expect(DTO.Boolean().default(false).description('Also when this host has no room for it: a node may be ended when the memory runs out'))
    public force: boolean
}

/**
 * k3nest node start <node>
 */
export class StartDTO extends DTO {
    @Expect(DTO.String().required().description('The name of the node, such as node2'))
    public node: string

    @Expect(DTO.Boolean().default(true).description('Wait until it is done, and show how far it is'))
    public wait: boolean
}

/**
 * k3nest node remove <node>, k3nest node rebuild <node>
 */
export class RemoveDTO extends OrderDTO {
    @Expect(DTO.String().required().description('The name of the node, such as node2'))
    public node: string

    @Expect(DTO.Array(DTO.String()).default([]).description('What may be lost, by the names in the plan, such as localVolumes'))
    public lose: string[]
}

/**
 * k3nest operations
 */
export class OperationsDTO extends DTO {
    @Expect(DTO.String().optional().description('Only those of this node'))
    public node?: string
}

/**
 * k3nest operation <id> [choice]
 */
export class OperationDTO extends DTO {
    @Expect(DTO.String().required().description('The id of the operation, see k3nest operations'))
    public id: string

    @Expect(DTO.String().valid('continue', 'cancel', 'force', 'retry', 'restore').optional().description('What to do about it'))
    public choice?: string

    @Expect(DTO.Boolean().default(false).description('Show its log'))
    public log: boolean
}
