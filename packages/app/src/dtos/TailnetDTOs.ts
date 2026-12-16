import {DTO} from 'lakutata'
import {Expect} from 'lakutata/decorator/dto'
import {API_KEY, CONTROL_URL, TAILNET_NAME} from 'shared/tailnet'

/**
 * The network of the external nodes. The key of the API is left out to keep the one there is
 */
export class TailnetSettingsDTO extends DTO {
    @Expect(DTO.String().max(300).pattern(CONTROL_URL).required())
    public url: string

    @Expect(DTO.String().pattern(TAILNET_NAME).required())
    public name: string

    @Expect(DTO.String().pattern(API_KEY).optional())
    public key?: string
}
