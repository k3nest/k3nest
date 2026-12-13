import {DTO} from 'lakutata'
import {Expect} from 'lakutata/decorator/dto'

/**
 * k3nest rebuild <node> [--force]
 */
export class RebuildDTO extends DTO {
    @Expect(DTO.String().required().description('The name of the node, such as node2'))
    public node: string

    @Expect(DTO.Boolean().default(false).description('Also when the node is installed: everything on its disk is lost'))
    public force: boolean
}
