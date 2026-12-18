import {isMap, isSeq, parseDocument, type Document} from 'yaml'
import {chartOf, HELM, type HelmChart, type HelmCode, type HelmRelease, type HelmRepository, type HelmRevision, type HelmStatus, isChart} from 'shared/helm'

/**
 * Where Helm keeps its repositories and what it has fetched, below the storage
 */
export interface HelmPlaces {
    directory: string
    /**
     * The certificate authority of the cluster, in a file
     */
    authority: string
}

/**
 * The file in which helm writes down the repositories (helm 4: right in its configuration, not in a directory helm below it)
 */
export const repositoriesFileOf = (directory: string): string => `${directory}/config/repositories.yaml`

/**
 * Where helm keeps the index of a repository, once read
 */
export const indexFileOf = (directory: string, repository: string): string => `${directory}/cache/repository/${repository}-index.yaml`

/**
 * The repositories a new cluster has, as they are wanted in nearly every one (user's wish, 2026-12-15). Each is added once: one that
 * is removed does not come back
 */
export const OFFERED: readonly HelmRepository[] = [
    {name: 'jetstack', url: 'https://charts.jetstack.io'},
    {name: 'prometheus-community', url: 'https://prometheus-community.github.io/helm-charts'},
    //Grafana, Loki and Tempo: those of grafana.github.io are given up
    {name: 'grafana-community', url: 'https://grafana-community.github.io/helm-charts'},
    {name: 'cnpg', url: 'https://cloudnative-pg.github.io/charts'},
    {name: 'valkey', url: 'https://valkey.io/valkey-helm'},
    //The storage drivers of the page Storage. Their images come through the image cache
    {name: 'csi-driver-nfs', url: 'https://raw.githubusercontent.com/kubernetes-csi/csi-driver-nfs/master/charts'},
    {name: 'csi-driver-smb', url: 'https://raw.githubusercontent.com/kubernetes-csi/csi-driver-smb/master/charts'},
    {name: 'longhorn', url: 'https://charts.longhorn.io'},
    //The snapshot controller and its definitions, for the add-on Volume snapshots
    {name: 'piraeus', url: 'https://piraeus.io/helm-charts/'},
    //For the add-on Usage, where a cluster k3nest connects to has no metrics-server
    {name: 'metrics-server', url: 'https://kubernetes-sigs.github.io/metrics-server/'}
]

/**
 * The repositories offered that are not written down yet, written into the file of helm without reading their indexes: that needs
 * the internet, and goes on later. A name that is there already is left as it is, whatever its address, and so is everything else in
 * the file, the passwords of private repositories among it
 * @param text the file of helm, if there is one
 * @param offers
 * @param before the names offered before, also those removed since
 * @returns the new file where something was added, what was, and the names offered from now on
 */
export function withOffered(text: string | undefined, offers: readonly HelmRepository[], before: readonly string[]): { text?: string, added: string[], offered: string[] } {
    const document: Document = parseDocument(text?.trim() ? text : 'apiVersion: ""\ngenerated: "0001-01-01T00:00:00Z"\n')
    if (document.errors.length) throw new Error(`The repositories of helm cannot be read: ${document.errors[0].message}`)
    const listed: unknown = document.get('repositories')
    const there: string[] = isSeq(listed) ? listed.items.map((item: unknown): string => String(isMap(item) ? item.get('name') : '')) : []
    const added: HelmRepository[] = offers.filter(({name}: HelmRepository): boolean => !before.includes(name) && !there.includes(name))
    const offered: string[] = [...new Set([...before, ...offers.map(({name}: HelmRepository): string => name)])]
    if (!added.length) return {added: [], offered: offered}
    const entries: HelmRepository[] = added.map(({name, url}: HelmRepository): HelmRepository => ({name: name, url: url}))
    //An empty list stands as [] in the file: a new one is written in lines
    if (isSeq(listed) && listed.items.length) for (const entry of entries) listed.add(document.createNode(entry))
    else document.set('repositories', document.createNode(entries))
    //As helm writes it, so that what was there stays as it was
    return {text: document.toString({indentSeq: false}), added: added.map(({name}: HelmRepository): string => name), offered: offered}
}

/**
 * Who asks, and how the API is reached
 */
export interface HelmAccess {
    server: string
    token: string
    user: string
    groups: readonly string[]
    /**
     * The certificate authority of the cluster, and the name its certificate is checked for, where they are not the usual ones
     */
    authority?: string
    serverName?: string
}

/**
 * The environment of helm. The token and who it acts for stand here, where no list of processes shows them. KUBECONFIG is nothing on
 * purpose: without it helm would look for one of its own, and act as whoever that is
 * @param places
 * @param access nothing for what does not touch the cluster
 * @param outside the environment of the supervisor, for a proxy
 */
export function helmEnvironment({directory, authority}: HelmPlaces, access: HelmAccess | undefined, outside: NodeJS.ProcessEnv = {}): Record<string, string> {
    const proxy: Record<string, string> = Object.fromEntries(['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy'].flatMap((name: string): [string, string][] => outside[name] ? [[name, outside[name]!]] : []))
    const direct: string = [outside.NO_PROXY ?? outside.no_proxy, access && new URL(access.server).hostname].filter(Boolean).join(',')
    return {
        PATH: '/usr/bin:/bin',
        HOME: directory,
        HELM_CACHE_HOME: `${directory}/cache`,
        HELM_CONFIG_HOME: `${directory}/config`,
        HELM_DATA_HOME: `${directory}/data`,
        HELM_PLUGINS: '/nonexistent',
        KUBECONFIG: '/dev/null',
        ...proxy,
        ...(direct ? {NO_PROXY: direct} : {}),
        ...(access ? {
            HELM_KUBEAPISERVER: access.server,
            ...access.authority ? {HELM_KUBECAFILE: authority} : {},
            ...access.serverName ? {HELM_KUBETLS_SERVER_NAME: access.serverName} : {},
            HELM_KUBETOKEN: access.token,
            HELM_KUBEASUSER: access.user,
            HELM_KUBEASGROUPS: access.groups.join(',')
        } : {})
    }
}

/**
 * An argument that comes from a person
 * @throws TypeError when it does not look like what it is. The inputs were checked before: this is the last guard
 */
function checked(what: keyof typeof HELM, value: string): string {
    if (!HELM[what].test(value)) throw new TypeError(`This is no ${what} for helm`)
    return value
}

function chartArgument(reference: string): string {
    if (!isChart(reference)) throw new TypeError('This is no chart for helm')
    return reference
}

export interface HelmTarget {
    release: string
    namespace: string
}

export interface BundledFile {
    file: string
    /**
     * A file as well. What a person gives comes after it, and counts more
     */
    values?: string
}

export interface HelmOrder extends HelmTarget {
    /**
     * In a repository or a registry, or a file the supervisor has fetched itself, with the values that file needs here
     */
    chart: string | BundledFile
    version?: string
    /**
     * In minutes: for how long it is waited until everything runs
     */
    timeout: number
    /**
     * Go back when it fails
     */
    undo?: boolean
    /**
     * Take the fields that somebody else has changed
     */
    force?: boolean
    createNamespace?: boolean
    /**
     * Only say what would become of it
     */
    trial?: boolean
}

const chartArguments = ({chart, version}: Pick<HelmOrder, 'chart' | 'version'>): string[] => typeof chart === 'string'
    ? [chartArgument(chart), ...(version ? ['--version', checked('version', version)] : [])]
    : [chart.file]

/**
 * The values of a person go to the standard input: no list of processes shows them
 */
const valueArguments = ({chart}: Pick<HelmOrder, 'chart'>): string[] => [...(typeof chart !== 'string' && chart.values ? ['--values', chart.values] : []), '--values', '-', '--output', 'json']

const MOST_REVISIONS: string = '10'

const ending = ({timeout, undo, force, trial}: HelmOrder): string[] => trial
    //What is in a Secret is not told, also not to who typed it: the answer goes through more hands than the question
    ? ['--dry-run=server', '--hide-secret']
    : ['--wait', '--timeout', `${timeout}m`, ...(undo ? ['--rollback-on-failure'] : []), ...(force ? ['--force-conflicts'] : [])]

export const installArguments = (order: HelmOrder): string[] => [
    'install', checked('release', order.release), ...chartArguments(order), '--namespace', checked('namespace', order.namespace), ...(order.createNamespace ? ['--create-namespace'] : []), ...valueArguments(order), ...ending(order)
]

/**
 * --reset-values: the values are the ones that were sent, all of them, and no others from the last time that nobody has seen
 */
export const upgradeArguments = (order: HelmOrder): string[] => [
    'upgrade', checked('release', order.release), ...chartArguments(order), '--namespace', checked('namespace', order.namespace), '--reset-values', '--history-max', MOST_REVISIONS, ...valueArguments(order), ...ending(order)
]

/**
 * What has to be there before a chart of k3s: installed when it is not, and brought to the same version when it is
 */
export const beforeArguments = (release: string, file: string, {namespace, timeout}: Pick<HelmOrder, 'namespace' | 'timeout'>): string[] => [
    'upgrade', checked('release', release), file, '--install', '--namespace', checked('namespace', namespace), '--create-namespace', '--output', 'json', '--wait', '--timeout', `${timeout}m`
]

export const rollbackArguments = ({release, namespace, revision, timeout, force}: HelmTarget & { revision: number, timeout: number, force?: boolean }): string[] => [
    'rollback', checked('release', release), String(Math.trunc(revision)), '--namespace', checked('namespace', namespace), '--wait', '--timeout', `${timeout}m`, '--history-max', MOST_REVISIONS, ...(force ? ['--force-conflicts'] : [])
]

export const uninstallArguments = ({release, namespace, timeout}: HelmTarget & { timeout: number }): string[] => [
    'uninstall', checked('release', release), '--namespace', checked('namespace', namespace), '--wait', '--timeout', `${timeout}m`
]

/**
 * Every state: helm leaves out some when it is not asked for them
 */
export const listArguments = (namespace?: string): string[] => [
    'list', ...(namespace ? ['--namespace', checked('namespace', namespace)] : ['--all-namespaces']), '--deployed', '--failed', '--pending', '--uninstalled', '--uninstalling', '--max', '1000', '--time-format', '2006-01-02T15:04:05Z07:00', '--output', 'json'
]

export const aboutArguments = (what: 'history' | 'status' | 'values' | 'manifest', {release, namespace}: HelmTarget, revision?: number): string[] => {
    const [name, place]: string[] = [checked('release', release), checked('namespace', namespace)]
    const at: string[] = revision === undefined ? [] : ['--revision', String(Math.trunc(revision))]
    if (what === 'history') return ['history', name, '--namespace', place, '--output', 'json']
    if (what === 'status') return ['status', name, '--namespace', place, ...at, '--output', 'json']
    return ['get', what, name, '--namespace', place, ...at, ...(what === 'values' ? ['--output', 'yaml'] : [])]
}

export const repositoryArguments = {
    list: (): string[] => ['repo', 'list', '--output', 'json'],
    //The password goes to the standard input
    add: (name: string, url: string, user?: string): string[] => ['repo', 'add', checked('repository', name), checked('url', url), ...(user ? [`--username=${user}`, '--password-stdin'] : [])],
    remove: (name: string): string[] => ['repo', 'remove', checked('repository', name)],
    update: (name?: string): string[] => ['repo', 'update', ...(name === undefined ? [] : [checked('repository', name)])]
}

/**
 * The charts of the repositories that were added, each in its newest version; or all versions of one, among others whose names hold its
 * name
 */
export const searchArguments = (chart?: string): string[] => ['search', 'repo', ...(chart === undefined ? [] : [checked('chart', chart), '--versions']), '--output', 'json']

export const chartPartArguments = (part: 'values' | 'readme' | 'chart', chart: string | BundledFile, version?: string): string[] => ['show', part, ...chartArguments({chart: chart, ...(version ? {version: version} : {})})]

// ------------------------------------------------------------------------------------------------------------ the answers

interface RawRelease {
    name?: string
    namespace?: string
    revision: string | number
    updated: string
    status: string
    chart: string
    app_version?: string
    description?: string
}

const stateOf = ({revision, updated, status, chart, app_version}: RawRelease): Omit<HelmRelease, 'name' | 'namespace'> => ({
    revision: Number(revision),
    updated: new Date(updated).toISOString(),
    status: status as HelmStatus,
    ...chartOf(chart),
    ...(app_version ? {appVersion: app_version} : {})
})

export const releasesIn = (output: string): HelmRelease[] => (JSON.parse(output || '[]') as RawRelease[] | null ?? [])
    .map((raw: RawRelease): HelmRelease => ({name: raw.name!, namespace: raw.namespace!, ...stateOf(raw)}))
    .sort((one: HelmRelease, other: HelmRelease): number => one.namespace.localeCompare(other.namespace) || one.name.localeCompare(other.name))

export const historyIn = (output: string): HelmRevision[] => (JSON.parse(output || '[]') as RawRelease[] | null ?? [])
    .map((raw: RawRelease): HelmRevision => ({...stateOf(raw), ...(raw.description ? {description: raw.description} : {})}))
    .sort((one: HelmRevision, other: HelmRevision): number => other.revision - one.revision)

/**
 * helm says as an error that there are none
 */
export const repositoriesIn = (output: string): HelmRepository[] => (JSON.parse(output || '[]') as HelmRepository[] | null ?? []).map(({name, url}: HelmRepository): HelmRepository => ({name: name, url: url}))

export const chartsIn = (output: string): HelmChart[] => (JSON.parse(output || '[]') as (HelmChart & { app_version?: string })[] | null ?? [])
    .map(({name, version, app_version, description}): HelmChart => ({name: name, version: version, ...(app_version ? {appVersion: app_version} : {}), ...(description ? {description: description} : {})}))

/**
 * The charts in the listing that the API server gives of /static/charts/, where k3s has its own
 */
export const bundledIn = (listing: string): { name: string, version: string, path: string }[] => [...listing.matchAll(/href="([^"/]+)\.tgz"/g)].flatMap(([, encoded]: RegExpMatchArray) => {
    const {chart, version} = chartOf(decodeURIComponent(encoded))
    return HELM.release.test(chart) && HELM.version.test(version) ? [{name: chart, version: version, path: `/static/charts/${encodeURIComponent(`${chart}-${version}`)}.tgz`}] : []
})

/**
 * What a chart of k3s has to be told so that it runs with what is on the nodes. The chart of Traefik names another image than the one
 * that k3s brings, which is the one of its application version
 * @param name
 * @param about what helm says of the chart, YAML
 */
export function bundledValues(name: string, about: string): string | undefined {
    const version: string | undefined = /^appVersion: "?v?([\w.-]+)"?\s*$/m.exec(about)?.[1]
    if (name !== 'traefik' || !version) return undefined
    return [
        'image:', '  repository: rancher/mirrored-library-traefik', `  tag: "${version}"`,
        //The addresses of its Service stand at the Ingresses
        'providers:', '  kubernetesIngress:', '    publishedService:', '      enabled: true',
        //Also where there is only the server
        'tolerations:', '  - key: node-role.kubernetes.io/control-plane', '    operator: Exists', '    effect: NoSchedule', ''
    ].join('\n')
}

const LONGEST: number = 4000

/**
 * What helm said last: without the lines of its own log, and not longer than somebody reads
 */
export function saidBy(stderr: string): string {
    const lines: string[] = stderr.split('\n').filter((line: string): boolean => !!line.trim() && !/^(level=|time=|WARNING: )/.test(line))
    return lines.join('\n').replace(/^Error: /, '').slice(0, LONGEST)
}

const CAUSES: readonly [HelmCode, RegExp][] = [
    ['E_HELM_CONFLICT', /Apply failed with \d+ conflict|conflict occurred while applying/],
    ['E_HELM_PENDING', /another operation \(install\/upgrade\/rollback\) is in progress/],
    ['E_HELM_OWNED', /cannot be imported into the current release|invalid ownership metadata/],
    ['E_HELM_EXISTS', /cannot re-?use a name that is still in use/],
    ['E_HELM_UNKNOWN', /release: not found|has no deployed releases|release .* not found/],
    ['E_HELM_FORBIDDEN', / is forbidden: /],
    ['E_HELM_VALUES', /values don't meet the specifications|failed to parse -|cannot unmarshal|error converting YAML|execution error at/],
    ['E_HELM_REPOSITORY', /no such host|is not a valid chart repository|failed to fetch|no chart name found|chart ".*" .*not found|repo .* not found|no cached repo found|x509:|unexpected status from|failed to perform|looks like/],
    ['E_HELM_TIMEOUT', /context deadline exceeded|timed out|would exceed context deadline|i\/o timeout/]
]

/**
 * Why helm failed, as a code the pages have words for
 */
export const causeOf = (said: string): HelmCode => CAUSES.find(([, pattern]: [HelmCode, RegExp]): boolean => pattern.test(said))?.[0] ?? 'E_HELM_FAILED'
