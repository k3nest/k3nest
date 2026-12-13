import {DTO} from 'lakutata'
import {Expect} from 'lakutata/decorator/dto'

export class RebuildDTO extends DTO {
    @Expect(DTO.String().required())
    public node: string

    /**
     * Also when the node is installed
     */
    @Expect(DTO.Boolean().default(false))
    public force: boolean
}
