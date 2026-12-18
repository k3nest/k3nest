import {DTO} from 'lakutata'
import {Expect} from 'lakutata/decorator/dto'

/**
 * A claim, and the node its data is to go to
 */
export class VolumeMoveDTO extends DTO {
    @Expect(DTO.String().pattern(/^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/).required())
    public namespace: string

    @Expect(DTO.String().pattern(/^[a-z0-9]([-.a-z0-9]{0,251}[a-z0-9])?$/).required())
    public name: string

    @Expect(DTO.String().pattern(/^[a-z0-9][a-z0-9.-]{0,62}$/).required())
    public to: string
}

export class VolumeMoveOrderDTO extends VolumeMoveDTO {
    /**
     * The hash of the plan that was shown
     */
    @Expect(DTO.String().required())
    public plan: string
}
