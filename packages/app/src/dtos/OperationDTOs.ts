import {DTO} from 'lakutata'
import {Expect} from 'lakutata/decorator/dto'
import type {Choice} from '../lib/operations.js'

export class OperationIdDTO extends DTO {
    @Expect(DTO.String().pattern(/^[a-z0-9]{8,16}$/).required())
    public id: string
}

export class OperationLogDTO extends OperationIdDTO {
    /**
     * How many bytes of the log are known already
     */
    @Expect(DTO.Number().integer().min(0).strict(false).default(0))
    public after: number
}

export class DecideDTO extends OperationIdDTO {
    @Expect(DTO.String().valid('continue', 'cancel', 'force', 'retry', 'restore').required())
    public choice: Choice
}

/**
 * Which operations to list
 */
export class OperationsDTO extends DTO {
    @Expect(DTO.String().optional())
    public node?: string

    /**
     * The id of the last one known: those before it follow
     */
    @Expect(DTO.String().optional())
    public cursor?: string
}
