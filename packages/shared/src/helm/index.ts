/**
 * Helm in the pages: what is installed as a release, and the charts to install. What is written here holds on both sides, so that the
 * pages say before the supervisor does what it will not take
 */

export type HelmStatus = 'deployed' | 'failed' | 'superseded' | 'uninstalled' | 'uninstalling' | 'pending-install' | 'pending-upgrade' | 'pending-rollback' | 'unknown'

export interface HelmRelease {
    name: string
    namespace: string
    revision: number
    /**
     * ISO 8601
     */
    updated: string
    status: HelmStatus
    chart: string
    version: string
    appVersion?: string
}

export interface HelmRevision extends Omit<HelmRelease, 'name' | 'namespace'> {
    description?: string
}

export interface HelmReleaseDetail {
    release: HelmRelease
    /**
     * The newest first
     */
    history: HelmRevision[]
    notes?: string
}

/**
 * Where charts come from. A password is kept by k3nest and never told
 */
export interface HelmRepository {
    name: string
    url: string
    /**
     * Whether its index was read. Without one its charts cannot be found, and installing one of them fails until it is updated
     */
    indexed?: boolean
}

export interface HelmChart {
    /**
     * With its repository before it: jetstack/cert-manager
     */
    name: string
    version: string
    appVersion?: string
    description?: string
}

export interface HelmChartDetail {
    /**
     * The values it comes with, with their comments
     */
    values: string
    readme: string
}

export type HelmAct = 'install' | 'upgrade' | 'rollback' | 'uninstall'

/**
 * A change that Helm makes, from the moment it was ordered. Only the last ones are remembered, until the supervisor is started anew:
 * what became of a release stands in its history
 */
export interface HelmRun {
    id: string
    act: HelmAct
    release: string
    namespace: string
    chart?: string
    version?: string
    by: string
    state: 'running' | 'succeeded' | 'failed'
    /**
     * ISO 8601
     */
    began: string
    ended?: string
    code?: HelmCode
    /**
     * What Helm said when it failed
     */
    raw?: string
}

export type HelmCode =
    //Somebody else has changed a field that the chart sets
    | 'E_HELM_CONFLICT'
    //An earlier change of the release was never finished
    | 'E_HELM_PENDING'
    | 'E_HELM_EXISTS'
    //The chart makes something that is there already, and not from this release
    | 'E_HELM_OWNED'
    | 'E_HELM_UNKNOWN'
    | 'E_HELM_TIMEOUT'
    //A repository, or a chart in it, cannot be read
    | 'E_HELM_REPOSITORY'
    | 'E_HELM_VALUES'
    | 'E_HELM_FORBIDDEN'
    //Another change is under way: one at a time
    | 'E_HELM_BUSY'
    | 'E_HELM_STOPPED'
    | 'E_HELM_FAILED'

/**
 * The charts that k3s has on its server stand among those of the repositories under this name. They need no internet, and neither does
 * the image of Traefik, which is on every node
 */
export const OF_K3S: string = 'k3s'

export const TRAEFIK: string = `${OF_K3S}/traefik`

/**
 * The charts of k3s that another one of them needs first, by name without the repository, and one of the definitions each brings, by
 * which it is known to be there. Installing the one installs the other before it, but the trial before cannot: the chart of Traefik
 * checks for its definitions, which k3s leaves out with Traefik itself
 */
export const NEEDED: Readonly<Record<string, { chart: string, sign: string }>> = {traefik: {chart: 'traefik-crd', sign: 'ingressroutes.traefik.io'}}

/**
 * What a chart needs installed first, where it is one of k3s
 * @param chart such as k3s/traefik
 * @returns such as k3s/traefik-crd
 */
export function neededBy(chart: string): { chart: string, sign: string } | undefined {
    const name: string = chart.slice(OF_K3S.length + 1)
    //Not what every object has, such as constructor
    const needed: { chart: string, sign: string } | undefined = chart.startsWith(`${OF_K3S}/`) && Object.hasOwn(NEEDED, name) ? NEEDED[name] : undefined
    return needed && {chart: `${OF_K3S}/${needed.chart}`, sign: needed.sign}
}

/**
 * Everything that becomes an argument of helm has to look like what it is. None of these can begin with a dash, be a file of the
 * supervisor, or carry a password in an address
 */
export const HELM: Readonly<Record<'release' | 'namespace' | 'repository' | 'chart' | 'registry' | 'version' | 'url', RegExp>> = {
    release: /^(?=.{1,53}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?$/,
    namespace: /^(?=.{1,63}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?$/,
    repository: /^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/,
    chart: /^[A-Za-z0-9][A-Za-z0-9_-]{0,62}\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/,
    registry: /^oci:\/\/[A-Za-z0-9][A-Za-z0-9.-]*(:\d{1,5})?(\/[a-z0-9][a-z0-9._-]*)+$/,
    version: /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,127}$/,
    url: /^https?:\/\/[A-Za-z0-9][A-Za-z0-9.-]*(:\d{1,5})?(\/[A-Za-z0-9._~%+-]*)*$/
}

/**
 * Whether it is the name of a chart in a repository, or its address in a registry
 */
export const isChart = (reference: string): boolean => HELM.chart.test(reference) || HELM.registry.test(reference)

/**
 * A chart and its version stand in one word: traefik-42.4.101+up42.4.1. The version begins at the first dash that a number follows, with
 * a dot in it: k8s-1-tools-0.3.0
 */
export function chartOf(text: string): { chart: string, version: string } {
    const [, chart, version] = /^(.+?)-(v?\d+\.\d.*)$/.exec(text) ?? []
    return chart ? {chart: chart, version: version} : {chart: text, version: ''}
}

const PENDING: ReadonlySet<HelmStatus> = new Set(['pending-install', 'pending-upgrade', 'pending-rollback', 'uninstalling'])

/**
 * Whether a change of it has begun. Where none is under way any more, it was broken off
 */
export const isPending = ({status}: Pick<HelmRelease, 'status'>): boolean => PENDING.has(status)

/**
 * The revision to go back to from a change that was broken off or failed: the last one that worked
 */
export function lastGood(history: readonly HelmRevision[]): HelmRevision | undefined {
    return [...history].sort((one: HelmRevision, other: HelmRevision): number => other.revision - one.revision).find(({status}: HelmRevision): boolean => status === 'deployed' || status === 'superseded')
}
