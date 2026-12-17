import {DTO} from 'lakutata'
import {Expect} from 'lakutata/decorator/dto'
import {LAN_ADDRESS} from 'shared/lan'
import {POD_RANGE, SERVICE_RANGE} from 'shared/structure'
import {MachineOrderDTO} from './NodeDTOs.js'

/**
 * One change of the structure of the cluster. Which of the fields belong to which change is checked where it is read
 */
export class StructureChangeDTO extends DTO {
    @Expect(DTO.String().valid('add', 'join', 'role', 'resize', 'remove').required())
    public do: 'add' | 'join' | 'role' | 'resize' | 'remove'

    /**
     * The node it is about, of those that are there
     */
    @Expect(DTO.String().pattern(/^[a-z0-9][a-z0-9.-]{0,62}$/).optional())
    public node?: string

    @Expect(DTO.String().valid('server', 'agent').optional())
    public role?: 'server' | 'agent'

    @Expect(DTO.Number().integer().min(1).max(20).optional())
    public count?: number

    @Expect(DTO.Number().integer().min(1).max(256).optional())
    public cpus?: number

    /**
     * In MiB
     */
    @Expect(DTO.Number().integer().min(512).max(4194304).optional())
    public memory?: number

    @Expect(DTO.String().pattern(/^\d{1,6}[MGT]$/).optional())
    public disk?: string

    @Expect(DTO.String().pattern(LAN_ADDRESS).optional())
    public lan?: string

    @Expect(MachineOrderDTO.optional())
    public machine?: MachineOrderDTO
}

/**
 * A set of changes, to see what they would do
 */
export class StructurePlanDTO extends DTO {
    @Expect(DTO.Array(StructureChangeDTO.Schema()).min(1).max(40).required())
    public changes: StructureChangeDTO[]
}

/**
 * The ranges of a cluster that has no node yet. Whether they go together is checked with the others
 */
export class RangesDTO extends DTO {
    @Expect(DTO.String().pattern(POD_RANGE).required())
    public pods: string

    @Expect(DTO.String().pattern(SERVICE_RANGE).required())
    public services: string
}

/**
 * The order to carry them out
 */
export class StructureOrderDTO extends StructurePlanDTO {
    /**
     * The hash of the plan that was shown
     */
    @Expect(DTO.String().pattern(/^[0-9a-f]{16}$/).required())
    public plan: string

    /**
     * The losses accepted
     */
    @Expect(DTO.Array(DTO.String().max(200)).max(200).default([]))
    public allow: string[]

    /**
     * What has to be typed when something is lost
     */
    @Expect(DTO.String().allow('').max(63).optional())
    public confirm?: string
}
