import {DTO} from 'lakutata'
import {Expect} from 'lakutata/decorator/dto'
import {CREDENTIAL_DAYS, CREDENTIAL_PURPOSE} from 'shared/credentials'

export class TokenOrderDTO extends DTO {
    @Expect(DTO.String().pattern(CREDENTIAL_PURPOSE).required())
    public purpose: string

    /**
     * The id of the account it is for
     */
    @Expect(DTO.String().max(128).required())
    public account: string

    @Expect(DTO.Number().valid(...CREDENTIAL_DAYS).required())
    public days: number
}

export class TokenIdDTO extends DTO {
    @Expect(DTO.String().pattern(/^[0-9a-f]{10}$/).required())
    public id: string
}
