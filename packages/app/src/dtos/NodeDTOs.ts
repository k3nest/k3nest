import {DTO} from 'lakutata'
import {Expect} from 'lakutata/decorator/dto'

/**
 * The name of a node
 */
export class NodeNameDTO extends DTO {
    @Expect(DTO.String().pattern(/^[a-z0-9][a-z0-9.-]{0,62}$/).required())
    public name: string
}

/**
 * New nodes: what is left out is as the cluster was made with
 */
export class NewNodesDTO extends DTO {
    @Expect(DTO.String().valid('vm').default('vm'))
    public kind: 'vm'

    @Expect(DTO.Number().integer().min(1).max(256).optional())
    public cpus?: number

    /**
     * In MiB
     */
    @Expect(DTO.Number().integer().min(512).max(4194304).optional())
    public memory?: number

    @Expect(DTO.String().pattern(/^\d{1,6}[MGT]$/).optional())
    public disk?: string

    @Expect(DTO.Number().integer().min(1).max(20).default(1))
    public count: number
}

/**
 * The order to add nodes
 */
export class AddNodesDTO extends NewNodesDTO {
    /**
     * The hash of the plan that was shown
     */
    @Expect(DTO.String().optional())
    public plan?: string
}

export class ForceAddNodesDTO extends AddNodesDTO {
    /**
     * Although the host has no room
     */
    @Expect(DTO.Boolean().default(false))
    public force: boolean
}

/**
 * What removing a node or building it again would do
 */
export class NodePlanDTO extends NodeNameDTO {
    @Expect(DTO.String().valid('remove', 'rebuild').required())
    public for: 'remove' | 'rebuild'
}

/**
 * The order to remove a node or to build it again
 */
export class ConfirmedDTO extends NodeNameDTO {
    /**
     * The hash of the plan that was shown
     */
    @Expect(DTO.String().required())
    public plan: string

    /**
     * The losses accepted
     */
    @Expect(DTO.Array(DTO.String()).default([]))
    public allow: string[]

    /**
     * The name of the node again, when something is lost
     */
    @Expect(DTO.String().allow('').optional())
    public confirm?: string
}

export class PowerDTO extends NodeNameDTO {
    @Expect(DTO.String().valid('start').required())
    public action: 'start'
}
