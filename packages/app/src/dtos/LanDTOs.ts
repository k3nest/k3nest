import {DTO} from 'lakutata'
import {Expect} from 'lakutata/decorator/dto'
import {LAN_ADDRESS} from 'shared/lan'
import {NodeNameDTO} from './NodeDTOs.js'

/**
 * The address of a virtual machine in the local network. Without one, it has none any more
 */
export class LanAddressDTO extends NodeNameDTO {
    @Expect(DTO.String().pattern(LAN_ADDRESS).optional())
    public address?: string
}
