import type {HelmChart, HelmChartDetail, HelmRelease, HelmReleaseDetail, HelmRepository, HelmRun} from 'shared/helm'

/**
 * What somebody wants to install, or to upgrade a release to
 */
export interface HelmOrder {
    release: string
    namespace: string
    chart: string
    version?: string
    /**
     * YAML
     */
    values: string
    /**
     * In minutes
     */
    timeout: number
    undo: boolean
    createNamespace?: boolean
    force?: boolean
}

export interface HelmTarget {
    release: string
    namespace: string
}

/**
 * Helm, as the supervisor runs it for this person. A question is dropped when its signal says so: only a few are answered at a time
 */
export interface HelmApi {
    releases(signal?: AbortSignal): Promise<HelmRelease[]>
    release(target: HelmTarget, signal?: AbortSignal): Promise<HelmReleaseDetail>
    /**
     * Written down by k3nest: they may hold passwords
     */
    about(what: 'values' | 'manifest', target: HelmTarget, revision?: number, signal?: AbortSignal): Promise<string>
    /**
     * What would become of it. Nothing is changed
     */
    attempt(act: 'install' | 'upgrade', order: HelmOrder): Promise<{ manifest: string, notes: string }>
    /**
     * These begin, and go on by themselves
     */
    install(order: HelmOrder): Promise<HelmRun>
    upgrade(order: HelmOrder): Promise<HelmRun>
    rollback(target: HelmTarget, revision: number, timeout: number, force: boolean): Promise<HelmRun>
    uninstall(target: HelmTarget, timeout: number): Promise<HelmRun>
    runs(): Promise<HelmRun[]>
    repositories(): Promise<HelmRepository[]>
    addRepository(repository: HelmRepository & { user?: string, password?: string }): Promise<void>
    removeRepository(name: string): Promise<void>
    updateRepositories(): Promise<void>
    charts(signal?: AbortSignal): Promise<HelmChart[]>
    versions(chart: string, signal?: AbortSignal): Promise<HelmChart[]>
    details(chart: string, version?: string, signal?: AbortSignal): Promise<HelmChartDetail>
}

export const releaseHref = ({release, namespace}: HelmTarget): string => `/helm/release/?ns=${encodeURIComponent(namespace)}&name=${encodeURIComponent(release)}`

/**
 * The page to install a chart
 */
export const installHref = (chart?: string): string => `/helm/install/${chart ? `?chart=${encodeURIComponent(chart)}` : ''}`

export const upgradeHref = ({release, namespace}: HelmTarget): string => `/helm/install/?ns=${encodeURIComponent(namespace)}&release=${encodeURIComponent(release)}`
