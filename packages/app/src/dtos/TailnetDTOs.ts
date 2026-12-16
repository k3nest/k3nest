import {DTO} from 'lakutata'
import {Expect} from 'lakutata/decorator/dto'
import {MachineAddressDTO} from './NodeDTOs.js'
import {API_KEY, AUTHORITY, CONTROL_URL, TAILNET_NAME} from 'shared/tailnet'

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

    /**
     * The certificate its own one comes from, where that is not one every system knows
     */
    @Expect(DTO.String().max(8192).pattern(AUTHORITY).optional())
    public authority?: string
}

/**
 * A host to install headscale on, with what enters it once. The password and the key go nowhere but to the host
 */
export class HeadscaleOrderDTO extends MachineAddressDTO {
    /**
     * The host key that was confirmed, in base64
     */
    @Expect(DTO.String().pattern(/^[A-Za-z0-9+/]{40,4000}={0,2}$/).required())
    public hostKey: string

    @Expect(DTO.String().pattern(TAILNET_NAME).required())
    public name: string

    @Expect(DTO.String().pattern(/^[a-z_][a-z0-9_.-]{0,31}$/).required())
    public user: string

    @Expect(DTO.String().max(1024).optional())
    public password?: string

    @Expect(DTO.String().max(16384).optional())
    public privateKey?: string

    @Expect(DTO.String().max(1024).optional())
    public passphrase?: string
}

export class HeadscaleInstallDTO extends HeadscaleOrderDTO {
    /**
     * The hash of the plan that was shown
     */
    @Expect(DTO.String().required())
    public plan: string
}
