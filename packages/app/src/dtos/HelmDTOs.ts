import {DTO} from 'lakutata'
import {Expect} from 'lakutata/decorator/dto'
import {HELM} from 'shared/helm'

const CHART: RegExp = new RegExp(`${HELM.chart.source}|${HELM.registry.source}`)

/**
 * The body of a request holds no more than 256 KiB
 */
const VALUES: number = 200000

export class HelmReleasesDTO extends DTO {
    @Expect(DTO.String().pattern(HELM.namespace).optional())
    public namespace?: string
}

export class HelmReleaseDTO extends DTO {
    @Expect(DTO.String().pattern(HELM.release).required())
    public release: string

    @Expect(DTO.String().pattern(HELM.namespace).required())
    public namespace: string
}

export class HelmAboutDTO extends HelmReleaseDTO {
    @Expect(DTO.Number().integer().min(1).strict(false).optional())
    public revision?: number
}

/**
 * An installation, or an upgrade
 */
export class HelmOrderDTO extends HelmReleaseDTO {
    @Expect(DTO.String().pattern(CHART).required())
    public chart: string

    @Expect(DTO.String().pattern(HELM.version).optional())
    public version?: string

    /**
     * YAML: all values somebody gives, and none from before
     */
    @Expect(DTO.String().allow('').max(VALUES).default(''))
    public values: string

    /**
     * In minutes
     */
    @Expect(DTO.Number().integer().min(1).max(60).default(10))
    public timeout: number

    @Expect(DTO.Boolean().default(false))
    public undo: boolean

    @Expect(DTO.Boolean().default(false))
    public force: boolean
}

export class HelmInstallDTO extends HelmOrderDTO {
    @Expect(DTO.Boolean().default(false))
    public createNamespace: boolean
}

export class HelmRollbackDTO extends HelmReleaseDTO {
    @Expect(DTO.Number().integer().min(1).required())
    public revision: number

    @Expect(DTO.Number().integer().min(1).max(60).default(10))
    public timeout: number

    @Expect(DTO.Boolean().default(false))
    public force: boolean
}

export class HelmUninstallDTO extends HelmReleaseDTO {
    @Expect(DTO.Number().integer().min(1).max(60).default(10))
    public timeout: number
}

export class HelmRepositoryNameDTO extends DTO {
    @Expect(DTO.String().pattern(HELM.repository).required())
    public name: string
}

export class HelmRepositoryDTO extends HelmRepositoryNameDTO {
    @Expect(DTO.String().pattern(HELM.url).max(500).required())
    public url: string

    @Expect(DTO.String().pattern(/^[^\s\u0000-\u001f]{1,200}$/).optional())
    public user?: string

    @Expect(DTO.String().min(1).max(1000).pattern(/^[^\r\n]+$/).optional())
    public password?: string
}

export class HelmChartDTO extends DTO {
    @Expect(DTO.String().pattern(CHART).required())
    public chart: string

    @Expect(DTO.String().pattern(HELM.version).optional())
    public version?: string
}
