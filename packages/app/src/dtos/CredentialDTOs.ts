import {DTO} from 'lakutata'
import {Expect} from 'lakutata/decorator/dto'
import {API_ADDRESS, CREDENTIAL_DAYS, CREDENTIAL_PURPOSE, CREDENTIAL_RIGHTS, type CredentialRight} from 'shared/credentials'

/**
 * A credential to make. The namespace belongs to the rights that are about one: the action looks at it
 */
export class CredentialOrderDTO extends DTO {
    @Expect(DTO.String().pattern(CREDENTIAL_PURPOSE).required())
    public purpose: string

    @Expect(DTO.String().valid(...CREDENTIAL_RIGHTS).required())
    public right: CredentialRight

    @Expect(DTO.String().pattern(/^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/).optional())
    public namespace?: string

    @Expect(DTO.Number().valid(...CREDENTIAL_DAYS).required())
    public days: number

    @Expect(DTO.String().max(260).pattern(API_ADDRESS).required())
    public address: string
}

export class CredentialIdDTO extends DTO {
    @Expect(DTO.String().pattern(/^[0-9a-f]{10}$/).required())
    public id: string
}
