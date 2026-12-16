import {DTO} from 'lakutata'
import {Expect} from 'lakutata/decorator/dto'
import {K3S_SOURCES, SOURCE_URL} from 'shared/releases'

/**
 * Where the files of k3s are downloaded from
 */
export class K3sSourceDTO extends DTO {
    @Expect(DTO.String().valid(...K3S_SOURCES).required())
    public from: typeof K3S_SOURCES[number]

    /**
     * Of a source of one's own
     */
    @Expect(DTO.String().max(300).pattern(SOURCE_URL).optional())
    public url?: string
}
