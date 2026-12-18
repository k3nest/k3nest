import {DTO} from 'lakutata'
import {Expect} from 'lakutata/decorator/dto'

/**
 * The history after a time that is known already, in milliseconds since 1970. Without: all
 */
export class UsageSinceDTO extends DTO {
    @Expect(DTO.Number().integer().min(0).strict(false).optional())
    public since?: number
}

export class PodUsageDTO extends UsageSinceDTO {
    @Expect(DTO.String().pattern(/^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/).required())
    public namespace: string

    /**
     * Some pods only, with commas between them. Without: all of the namespace
     */
    @Expect(DTO.String().pattern(/^[a-z0-9.,-]{1,20000}$/).optional())
    public pods?: string
}
