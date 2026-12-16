import {DTO} from 'lakutata'
import {Expect} from 'lakutata/decorator/dto'
import {BRAND_NAME, LOGO_LENGTH} from 'shared/brand'

export class BrandDTO extends DTO {
    @Expect(DTO.String().pattern(BRAND_NAME).required())
    public name: string

    /**
     * Looked at by Branding: a pattern that does not match would be answered with all of it
     */
    @Expect(DTO.String().max(LOGO_LENGTH).optional())
    public logo?: string
}
