import {
    Activity, Boxes, Cable, Container, Cpu, FileSliders, HardDrive, Layers, LayoutGrid, Library, Search, Settings, TriangleAlert,
    type LucideIcon
} from 'lucide-react'
import type {WorkloadKind} from 'shared/health'
import {keyOfKind, KINDS} from '../data/kinds'
import type {Messages} from '../i18n'

export type PlaceName = keyof Messages['place']

/**
 * Where one can go. There is one cluster, so no path names it
 */
export interface Place {
    name: PlaceName
    path: string
    icon: LucideIcon
    /**
     * It shows one namespace, or all
     */
    ofNamespace?: true
}

const place = (name: PlaceName, path: string, icon: LucideIcon, ofNamespace?: true): Place => ({name, path, icon, ofNamespace})

/**
 * The cluster, and below it what the container runs: the second part works when the first does not
 */
export const CLUSTER: readonly Place[] = [
    place('overview', '/overview/', LayoutGrid, true),
    place('workloads', '/workloads/', Layers, true),
    place('pods', '/pods/', Boxes, true),
    place('services', '/services/', Cable, true),
    place('config', '/config/', FileSliders, true),
    place('storage', '/storage/', HardDrive, true),
    place('events', '/events/', TriangleAlert, true),
    place('cluster', '/cluster/', Library)
]

export const BASE: readonly Place[] = [
    place('nodes', '/nodes/', Cpu),
    place('activity', '/activity/', Activity),
    place('settings', '/settings/', Settings)
]

/**
 * The same model where there is little room: five entries, in the tab bar of a phone and in the rail of a tablet
 */
export const FIVE: readonly Place[] = [
    place('overview', '/overview/', LayoutGrid, true),
    place('resources', '/resources/', Container, true),
    place('nodes', '/nodes/', Cpu),
    place('activity', '/activity/', Activity),
    place('search', '/search/', Search, true)
]

const UNDER: Record<string, PlaceName> = {'/': 'overview', '/workload/': 'overview', '/edit/': 'workloads', '/create/': 'workloads', '/node/': 'nodes', '/licences/': 'settings'}

/**
 * The kinds that stand in a list of the navigation. All others are found under the resources of the cluster
 */
const LISTS: Record<string, PlaceName> = Object.fromEntries((Object.entries({pods: ['pods'], services: ['services', 'ingresses'], config: ['configMaps', 'secrets'], storage: ['claims', 'volumes', 'storageClasses']}) as [PlaceName, (keyof typeof KINDS)[]][])
    .flatMap(([name, kinds]) => kinds.map((kind) => [keyOfKind(KINDS[kind]), name])))

/**
 * The list an object of a kind is in
 */
export const listOfKind = (res: string): PlaceName => LISTS[res] ?? 'cluster'

/**
 * The entry that is lit for a path
 */
export function placeOf(path: string, places: readonly Place[], res: string = ''): PlaceName | undefined {
    const exact: PlaceName | undefined = path === '/object/' ? listOfKind(res) : UNDER[path] ?? places.find((each: Place) => each.path === path)?.name
    if (exact && places.some((each: Place) => each.name === exact)) return exact
    return (path === '/object/' || CLUSTER.some((each: Place) => each.path === path)) && places.some((each: Place) => each.name === 'resources') ? 'resources' : undefined
}

export function hrefOf(to: Place, namespace: string | undefined): string {
    return to.ofNamespace && namespace ? `${to.path}?ns=${encodeURIComponent(namespace)}` : to.path
}

export function overviewHref(namespace?: string): string {
    return namespace ? `/overview/?ns=${encodeURIComponent(namespace)}` : '/overview/'
}

export function workloadHref(one: { namespace: string, kind: WorkloadKind, name: string }): string {
    return `/workload/?ns=${encodeURIComponent(one.namespace)}&kind=${one.kind}&name=${encodeURIComponent(one.name)}`
}

/**
 * A terminal in a window of its own
 */
export function terminalHref(namespace: string, pod: string, container: string): string {
    return `/terminal/?ns=${encodeURIComponent(namespace)}&pod=${encodeURIComponent(pod)}&container=${encodeURIComponent(container)}`
}

/**
 * The editor of a workload
 * @param part the one it opens with
 */
export function editHref(one: { namespace: string, kind: WorkloadKind, name: string }, part?: string): string {
    return `/edit/?ns=${encodeURIComponent(one.namespace)}&kind=${one.kind}&name=${encodeURIComponent(one.name)}${part ? `&part=${part}` : ''}`
}

/**
 * The page for a new workload
 */
export function createHref(namespace: string | undefined): string {
    return namespace ? `/create/?ns=${encodeURIComponent(namespace)}` : '/create/'
}

export function nodeTerminalHref(node: string): string {
    return `/terminal/?node=${encodeURIComponent(node)}`
}

/**
 * The page of a pod
 */
export function podHref(namespace: string, name: string): string {
    return objectHref('v1/pods', namespace, name)
}

export function nodeHref(name: string): string {
    return `/node/?name=${encodeURIComponent(name)}`
}

/**
 * The page of an object of any kind: res is the kind, as keyOfKind gives it
 */
export function objectHref(res: string, namespace: string | undefined, name: string): string {
    return `/object/?res=${encodeURIComponent(res)}${namespace ? `&ns=${encodeURIComponent(namespace)}` : ''}&name=${encodeURIComponent(name)}`
}
