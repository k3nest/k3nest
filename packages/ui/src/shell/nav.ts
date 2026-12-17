import {Activity, Blocks, Boxes, Cable, Container, Cpu, Database, FileSliders, Gauge, HardDrive, KeyRound, Layers, LayoutGrid, Library, Network, Package, Plug, Puzzle, Search, Settings, TriangleAlert, UsersRound, type LucideIcon} from 'lucide-react'
import {isInstance, type RouteKind, type Running, type WorkloadKind} from 'shared/health'
import {isCustom, keyOfKind, kindOfKey, KINDS, ROUTES} from '../data/kinds.ts'
import type {Messages} from '../i18n'

export type PlaceName = keyof Messages['place']

export type SubName = keyof Messages['sub']

/**
 * A part of a place, in a menu below it (user's wish, 2026-12-15): the page shows only that part. What it adds to the address of
 * the place; the first one is what the place shows without
 */
export interface SubPlace {
    name: SubName
    query: Readonly<Record<string, string>>
    /**
     * The kinds it lists, as an address names them
     */
    of?: readonly string[]
}

/**
 * Where one can go. There is one cluster, so no path names it
 */
export interface Place {
    name: PlaceName
    path: string
    icon: LucideIcon
    /**
     * It is about one namespace, and there is none about several
     */
    ofNamespace?: true
    administrators?: true
    children?: readonly SubPlace[]
}

const place = (name: PlaceName, path: string, icon: LucideIcon, ofNamespace?: true): Place => ({name, path, icon, ofNamespace})

const parts = (...all: [name: SubName, part: string, kind?: keyof typeof KINDS][]): SubPlace[] => all.map(([name, part, kind]) => ({name, query: {part}, ...kind ? {of: [keyOfKind(KINDS[kind])]} : {}}))

const ofKinds = (...all: [SubName, keyof typeof KINDS][]): SubPlace[] => all.map(([name, kind]) => ({name, query: {res: keyOfKind(KINDS[kind])}, of: kind === 'routes' ? Object.values(ROUTES).map(keyOfKind) : [keyOfKind(KINDS[kind])]}))

/**
 * The cluster as a whole: how it stands, its machines, and what belongs to no namespace
 */
export const CLUSTER: readonly Place[] = [
    place('cluster', '/cluster/', Blocks),
    {...place('nodes', '/nodes/', Cpu), children: parts(['nodeList', 'list'], ['tailnet', 'tailnet'])},
    {...place('network', '/network/', Network), children: parts(['ingressClasses', 'classes', 'ingressClasses'], ['gateways', 'gateways', 'gateways'], ['ports', 'ports'])},
    {...place('volumes', '/volumes/', HardDrive), children: parts(['drivers', 'drivers'], ['storageClasses', 'classes', 'storageClasses'], ['persistentVolumes', 'volumes', 'volumes'])},
    place('addons', '/addons/', Plug),
    {...place('helm', '/helm/', Package), administrators: true, children: parts(['releases', 'releases'], ['charts', 'charts'], ['repositories', 'repositories'])},
    {...place('credentials', '/credentials/', KeyRound), administrators: true},
    place('kinds', '/kinds/', Library)
]

/**
 * One namespace, which is where people work
 */
export const SPACE: readonly Place[] = [
    place('overview', '/overview/', LayoutGrid, true),
    //One kind at a time (user's decision, 2026-12-17): all of them together are on the overview
    {...place('workloads', '/workloads/', Layers, true), children: (['Deployment', 'StatefulSet', 'DaemonSet', 'CronJob', 'Job'] as const).map((kind) => ({name: kind, query: {kind}}))},
    place('pods', '/pods/', Boxes, true),
    {...place('services', '/services/', Cable, true), children: ofKinds(['services', 'services'], ['routes', 'routes'], ['ingresses', 'ingresses'], ['policies', 'policies'])},
    place('scalers', '/scalers/', Gauge, true),
    {...place('config', '/config/', FileSliders, true), children: ofKinds(['configMaps', 'configMaps'], ['secrets', 'secrets'])},
    {...place('storage', '/storage/', Database, true), children: ofKinds(['claims', 'claims'], ['snapshots', 'volumeSnapshots'])},
    place('customs', '/customs/', Puzzle, true),
    place('events', '/events/', TriangleAlert, true)
]

/**
 * k3nest itself
 */
export const BASE: readonly Place[] = [
    place('activity', '/activity/', Activity),
    {...place('users', '/users/', UsersRound), administrators: true},
    place('settings', '/settings/', Settings)
]

export const PLACES: readonly Place[] = [...CLUSTER, ...SPACE, ...BASE]

/**
 * The same model where there is little room: five entries, in the tab bar of a phone and in the rail of a tablet. The lists of a
 * namespace are behind one of them, and what belongs to the cluster behind another
 */
export const FIVE: readonly Place[] = [
    place('overview', '/overview/', LayoutGrid, true),
    place('resources', '/resources/', Container, true),
    place('cluster', '/cluster/', Blocks),
    place('activity', '/activity/', Activity),
    place('search', '/search/', Search, true)
]

const UNDER: Record<string, PlaceName> = {'/': 'overview', '/workload/': 'overview', '/edit/': 'workloads', '/create/': 'workloads', '/entry/': 'services', '/images/': 'workloads', '/export/': 'workloads', '/node/': 'nodes', '/helm/install/': 'helm', '/helm/release/': 'helm', '/licences/': 'settings'}

/**
 * The kinds that stand in a list of the navigation. All others are found under the resources of the cluster
 */
const LISTS: Record<string, PlaceName> = Object.fromEntries((Object.entries({pods: ['pods'], services: ['services', 'routes', 'grpcRoutes', 'tlsRoutes', 'tcpRoutes', 'udpRoutes', 'ingresses', 'policies'], network: ['ingressClasses', 'gateways', 'gatewayClasses'], scalers: ['scalers'], config: ['configMaps', 'secrets'], storage: ['claims', 'volumeSnapshots'], volumes: ['volumes', 'storageClasses']}) as [PlaceName, (keyof typeof KINDS)[]][])
    .flatMap(([name, kinds]) => kinds.map((kind) => [keyOfKind(KINDS[kind]), name])))

/**
 * The list an object of a kind is in
 * @param res
 * @param within whether it belongs to a namespace: what somebody added has a list there, or stands among all kinds
 */
export const listOfKind = (res: string, within: boolean): PlaceName => LISTS[res] ?? (within && isCustom(kindOfKey(res)) ? 'customs' : 'kinds')

/**
 * The list the form of a kind belongs to, as an address names it
 */
export const listOfForm = (kind: string | undefined): string | undefined => {
    //The routes of every kind are in one list
    const found = kind && kind in ROUTES ? KINDS.routes : Object.values(KINDS).find((each) => each.kind === kind)
    return found && keyOfKind(found)
}

const isIn = (places: readonly Place[], name: PlaceName | undefined): boolean => places.some((each: Place) => each.name === name)

/**
 * The entry that is lit for a path. Where there are only five, one of them stands for all that are behind it
 */
export function placeOf(path: string, places: readonly Place[], res: string = '', within: boolean = false): PlaceName | undefined {
    const exact: PlaceName | undefined = path === '/object/' ? listOfKind(res, within) : UNDER[path] ?? [...places, ...PLACES].find((each: Place) => each.path === path)?.name
    if (isIn(places, exact)) return exact
    const behind: PlaceName | undefined = isIn(SPACE, exact) ? 'resources' : isIn(CLUSTER, exact) ? 'cluster' : undefined
    return isIn(places, behind) ? behind : undefined
}

export function hrefOf(to: Place, namespace: string | undefined): string {
    return to.ofNamespace && namespace ? `${to.path}?ns=${encodeURIComponent(namespace)}` : to.path
}

/**
 * The address of a part of a place
 */
export function subHref(to: Place, sub: SubPlace, namespace: string | undefined): string {
    const base: string = hrefOf(to, namespace)
    return `${base}${base.includes('?') ? '&' : '?'}${new URLSearchParams({...sub.query})}`
}

/**
 * The part of a place that lists a kind: what stands in the menu leads back to it
 */
export const partOf = (place: Place, res: string): SubPlace | undefined => place.children?.find((sub: SubPlace) => sub.of?.includes(res))

/**
 * Whether a part is the one shown, by the address: the first one where it names none
 * @param asked what the address says, by key
 */
export function isSubHere(to: Place, sub: SubPlace, asked: Readonly<Record<string, string | undefined>>): boolean {
    const first: SubPlace = to.children![0]
    return Object.entries(sub.query).every(([key, value]) => (asked[key] ?? first.query[key]) === value)
}

export function overviewHref(namespace: string): string {
    return `/overview/?ns=${encodeURIComponent(namespace)}`
}

/**
 * Pages that stay the same for another namespace, only with what is in that one. Others are about something that is not there
 */
export const staysFor = (path: string, query: string): boolean => SPACE.some((each: Place) => each.path === path) || path === '/images/' || path === '/export/' || path === '/kinds/' && new URLSearchParams(query).has('res')

/**
 * The kinds somebody has added, or those of one kind, in a namespace
 */
export const customHref = (namespace: string, res?: string): string => `/customs/?ns=${encodeURIComponent(namespace)}${res ? `&res=${encodeURIComponent(res)}` : ''}`

export function workloadHref(one: { namespace: string, kind: WorkloadKind, name: string }): string {
    return `/workload/?ns=${encodeURIComponent(one.namespace)}&kind=${one.kind}&name=${encodeURIComponent(one.name)}`
}

/**
 * The page of something that runs and is no workload. Its kind is known, but not where the API has it: the page finds that out
 */
export function instanceHref({apiVersion, kind, namespace, name}: { apiVersion: string, kind: string, namespace: string, name: string }): string {
    return apiVersion === 'v1' && kind === 'Pod' ? podHref(namespace, name) : `/object/?of=${encodeURIComponent(`${apiVersion}/${kind}`)}&ns=${encodeURIComponent(namespace)}&name=${encodeURIComponent(name)}`
}

export const runningHref = (one: Running): string => isInstance(one) ? instanceHref(one) : workloadHref(one)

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
 * @param kind what it begins as; none: a Deployment
 */
export function createHref(namespace: string, kind?: WorkloadKind): string {
    return `/create/?ns=${encodeURIComponent(namespace)}${kind ? `&kind=${kind}` : ''}`
}

/**
 * The same page, beginning as another workload
 */
export function copyHref({namespace, kind, name}: { namespace: string, kind: WorkloadKind, name: string }): string {
    return `/create/?ns=${encodeURIComponent(namespace)}&of=${encodeURIComponent(namespace)}&from=${encodeURIComponent(`${kind}/${name}`)}`
}

export const listOfWorkloads = (namespace: string, kind?: WorkloadKind): string => `/workloads/?ns=${encodeURIComponent(namespace)}${kind ? `&kind=${kind}` : ''}`

/**
 * The kind of the first one of those a page is about: the list it was opened from
 */
export const kindPicked = (pick: string | undefined): WorkloadKind | undefined => pick?.split('/')[0] as WorkloadKind | undefined

/**
 * A page about some workloads of a namespace: to change their images, or to take them along as a file. Without any, all of them
 */
export function severalHref(page: 'images' | 'export', namespace: string, some: readonly { kind: WorkloadKind, name: string }[] = []): string {
    const query: URLSearchParams = new URLSearchParams({ns: namespace, ...some.length ? {pick: some.map(({kind, name}) => `${kind}/${name}`).join(',')} : {}})
    return `/${page}/?${query}`
}

/**
 * The page for a Service, an Ingress or a route: a new one, or the one of this name
 */
export function entryHref(kind: 'Service' | 'Ingress' | RouteKind, namespace: string, name?: string): string {
    return `/entry/?kind=${kind}&ns=${encodeURIComponent(namespace)}${name ? `&name=${encodeURIComponent(name)}` : ''}`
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
