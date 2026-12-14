import {useMemo} from 'react'
import type {ClusterOverview, NamespaceSummary} from 'shared/health'
import type {Snapshot} from '../data/model'
import {useMay, useSnapshot} from '../data/store'

const clusterOf = (snapshot: Snapshot): ClusterOverview | undefined => snapshot.cluster

export const isAdministrator = (snapshot: Snapshot): boolean => snapshot.person?.role === 'administrator'

/**
 * The namespaces in which this person may make something
 * @param system also those of Kubernetes itself
 */
export function useNamespaces(system: boolean): string[] {
    const cluster: ClusterOverview | undefined = useSnapshot(clusterOf)
    const names: string[] = useMemo(() => (cluster?.namespaces ?? []).filter((one: NamespaceSummary) => system || !one.system).map((one: NamespaceSummary) => one.name), [cluster, system])
    const may = useMay(...names)
    return names.filter((name: string) => may(name) !== false)
}

/**
 * Where something is made when nobody has said it yet
 */
export const usualNamespace = (wanted: string | undefined, all: string[]): string => wanted && all.includes(wanted) ? wanted : all.includes('default') ? 'default' : all[0] ?? ''
