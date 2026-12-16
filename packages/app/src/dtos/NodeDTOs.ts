import {DTO} from 'lakutata'
import {Expect} from 'lakutata/decorator/dto'
import {MACHINE_HOST, MACHINE_NAME} from 'shared'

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

    @Expect(DTO.String().valid('server', 'agent').default('agent'))
    public role: 'server' | 'agent'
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

/**
 * Where a machine is reached over SSH
 */
export class MachineAddressDTO extends DTO {
    @Expect(DTO.String().pattern(MACHINE_HOST).required())
    public host: string

    @Expect(DTO.Number().integer().min(1).max(65535).default(22))
    public port: number
}

/**
 * A machine to add, with what enters it once. The password and the key go nowhere but to the machine
 */
export class MachineOrderDTO extends MachineAddressDTO {
    /**
     * The host key that was confirmed, in base64
     */
    @Expect(DTO.String().pattern(/^[A-Za-z0-9+/]{40,4000}={0,2}$/).required())
    public hostKey: string

    @Expect(DTO.String().pattern(MACHINE_NAME).required())
    public name: string

    @Expect(DTO.String().valid('server', 'agent').default('agent'))
    public role: 'server' | 'agent'

    @Expect(DTO.String().pattern(/^[a-z_][a-z0-9_.-]{0,31}$/).required())
    public user: string

    @Expect(DTO.String().max(1024).optional())
    public password?: string

    @Expect(DTO.String().max(16384).optional())
    public privateKey?: string

    @Expect(DTO.String().max(1024).optional())
    public passphrase?: string
}

/**
 * What connects k3nest to a cluster it did not make
 */
export class KubeconfigDTO extends DTO {
    @Expect(DTO.String().min(1).max(256 * 1024).required())
    public kubeconfig: string
}
