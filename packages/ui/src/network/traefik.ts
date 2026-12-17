import {parse, stringify} from 'yaml'
import {TRAEFIK} from 'shared/helm'
import {isDefaultIngressClass, type KubeObject, type SecretName} from 'shared/health'
import type {HelmOrder, HelmTarget} from '../helm/model'
import {HOST, isPort, setAt} from '../edit/objects.ts'
import {USUAL, type EntryPorts} from '../lib/entry.ts'
import {portsOf, type OpenPort} from './ports.ts'

/*
 * Traefik as the page Network installs and sets it, and the Gateway k3nest makes for it
 */

export const TRAEFIK_CONTROLLER: string = 'traefik.io/ingress-controller'

/**
 * What the window asks for. All else stands in the values, which Helm shows
 */
export interface TraefikSettings {
    http: string
    https: string
    replicas: number
    gateway: boolean
}

export const newSettings = (gateway: boolean): TraefikSettings => ({http: '80', https: '443', replicas: 1, gateway})

/**
 * The names the chart gives to its ports
 */
const WEB: string = 'web'
const SECURE: string = 'websecure'

/**
 * What the nodes themselves listen on. A LoadBalancer Service takes a port of every node: with 22 nobody gets into them any more,
 * with 6443 the cluster is gone
 */
const OF_NODES: readonly (readonly [from: number, to: number])[] = [[22, 22], [2379, 2381], [6443, 6443], [10248, 10260]]

export type PortProblem = 'port' | 'ofNodes' | 'taken' | 'twice'

/**
 * What is wrong with the two ports
 * @param services those that are open on the nodes
 * @param own the Service of Traefik itself, whose ports are free for it
 */
export function portProblems({http, https}: Pick<TraefikSettings, 'http' | 'https'>, services: readonly KubeObject[], own?: Pick<KubeObject, 'metadata'>): Partial<Record<'http' | 'https', { what: PortProblem, by?: string }>> {
    const others: OpenPort[] = portsOf(services.filter(({metadata}: KubeObject) => !own || metadata.name !== own.metadata.name || metadata.namespace !== own.metadata.namespace))
    const judge = (port: string): { what: PortProblem, by?: string } | undefined => {
        if (!isPort(port)) return {what: 'port'}
        const number: number = Number(port)
        if (OF_NODES.some(([from, to]) => number >= from && number <= to)) return {what: 'ofNodes'}
        const other: OpenPort | undefined = others.find((one: OpenPort) => one.port === number && one.protocol === 'TCP')
        return other && {what: 'taken', by: `${other.namespace}/${other.service}`}
    }
    const found = {http: judge(http), https: judge(https) ?? (http.trim() === https.trim() ? {what: 'twice' as const} : undefined)}
    return Object.fromEntries(Object.entries(found).filter(([, problem]) => problem))
}

type Values = Record<string, unknown>

const valuesOf = (text: string): Values => {
    const found: unknown = text.trim() ? parse(text, {version: '1.1'}) : undefined
    return found && typeof found === 'object' && !Array.isArray(found) ? found as Values : {}
}

const at = (values: Values, path: readonly string[]): unknown => path.reduce((value: unknown, key: string) => (value as Values | null | undefined)?.[key], values)

/**
 * The values with these settings. Everything else in them stays: an upgrade replaces all of them
 * @param text those there are, YAML
 */
export function valuesWith(text: string, {http, https, replicas, gateway}: TraefikSettings): string {
    let values: Values = valuesOf(text)
    const set = (path: string[], value: unknown): void => {
        values = setAt(values, path, value)
    }
    set(['ports', WEB, 'exposedPort'], Number(http))
    set(['ports', SECURE, 'exposedPort'], Number(https))
    set(['deployment', 'replicas'], replicas)
    if (gateway !== isGatewayOn(values)) {
        set(['providers', 'kubernetesGateway', 'enabled'], gateway)
        //k3nest makes the Gateway: a new certificate then is no new revision of Traefik. Only as it is switched on: where it is on already
        //and nothing is said of it, the chart has made one, which would be deleted with all its hosts
        if (gateway && at(values, ['gateway']) === undefined) set(['gateway', 'enabled'], false)
    }
    return stringify(values, {version: '1.1'})
}

const isGatewayOn = (values: Values): boolean => at(values, ['providers', 'kubernetesGateway', 'enabled']) === true

/**
 * The settings as they are: the ports from the Service, as somebody may have changed them there
 */
export function settingsOf(text: string, service: KubeObject | undefined): TraefikSettings {
    const values: Values = valuesOf(text)
    const ports = (service?.spec?.ports ?? []) as { name?: string, port: number }[]
    const portOf = (name: string, usual: number): string => String(ports.find((one) => one.name === name)?.port ?? at(values, ['ports', name, 'exposedPort']) ?? usual)
    const replicas: unknown = at(values, ['deployment', 'replicas'])
    return {http: portOf(WEB, 80), https: portOf(SECURE, 443), replicas: typeof replicas === 'number' && replicas > 0 ? replicas : 1, gateway: isGatewayOn(values)}
}

export const HOME: HelmTarget = {release: 'traefik', namespace: 'traefik'}

/**
 * In minutes: the image is on the nodes, so it is quick, but a slow machine takes its time
 */
const TIMEOUT: number = 10

export const installOrder = (settings: TraefikSettings, createNamespace: boolean): HelmOrder => ({...HOME, chart: TRAEFIK, values: valuesWith('', settings), timeout: TIMEOUT, undo: false, createNamespace})

export const settingOrder = (target: HelmTarget, values: string, settings: TraefikSettings): HelmOrder => ({...target, chart: TRAEFIK, values: valuesWith(values, settings), timeout: TIMEOUT, undo: true})

/**
 * The release of Helm an object belongs to
 */
export function releaseOf({metadata: {annotations}}: Pick<KubeObject, 'metadata'>): HelmTarget | undefined {
    const release: string | undefined = annotations?.['meta.helm.sh/release-name']
    const namespace: string | undefined = annotations?.['meta.helm.sh/release-namespace']
    return release && namespace ? {release, namespace} : undefined
}

/**
 * What the objects of one installation have in common
 */
export const INSTANCE: string = 'app.kubernetes.io/instance'

/**
 * A port of the controller: its own number, and the one it is open at on the nodes
 */
export interface Door {
    name: string
    inner: number
    outer: number
}

interface Named {
    name?: string
    containerPort: number
    protocol?: string
}

/**
 * The ports inside the controller and the ones they are open at. The Gateway API wants the inner one in a listener
 */
export function doorsOf(service: KubeObject | undefined, workload: KubeObject | undefined, of: string = 'TCP'): Door[] {
    const inside: Named[] = ((workload?.spec?.template?.spec?.containers ?? []) as { ports?: Named[] }[]).flatMap(({ports = []}) => ports)
    return ((service?.spec?.ports ?? []) as { name?: string, port: number, targetPort?: number | string, protocol?: string }[]).filter(({protocol = 'TCP'}) => protocol === of).flatMap(({name = '', port, targetPort = port}) => {
        const inner: number | undefined = typeof targetPort === 'number' ? targetPort : inside.find((one: Named) => one.name === targetPort)?.containerPort
        return inner ? [{name, inner, outer: port}] : []
    })
}

/**
 * The ports of the nodes at which the ingress controller takes the requests for the applications: those of the Service that was
 * installed with its class, the default one first. The usual ones while it is not known. One controller is the rule: with several, the
 * links to what the others serve have the ports of the first one
 */
export function entryPortsOf(classes: readonly KubeObject[] = [], services: readonly KubeObject[] = []): EntryPorts {
    for (const one of classes.toSorted((first, second) => Number(isDefaultIngressClass(second)) - Number(isDefaultIngressClass(first)))) {
        const release: HelmTarget | undefined = releaseOf(one)
        const service: KubeObject | undefined = release && services.find((each: KubeObject) => {
            const of: HelmTarget | undefined = releaseOf(each)
            return of?.release === release.release && of.namespace === release.namespace
        })
        if (!service) continue
        const ports = (service.spec?.ports ?? []) as { name?: string, port: number }[]
        //As the charts of Traefik and of ingress-nginx name them
        const portOf = (names: readonly string[], usual: number): number => ports.find(({name = ''}) => names.includes(name))?.port ?? usual
        return {http: portOf(['web', 'http'], USUAL.http), https: portOf(['websecure', 'https'], USUAL.https)}
    }
    return USUAL
}

/**
 * Whether somebody else than Helm has written the ports of the Service. Then Helm adds its new ones beside those, under the same
 * names, and Kubernetes refuses that: they have to be changed there first
 */
export const isChangedBeside = ({metadata}: KubeObject): boolean => ((metadata as { managedFields?: { manager?: string, fieldsV1?: { 'f:spec'?: { 'f:ports'?: object } } }[] }).managedFields ?? [])
    .some(({manager, fieldsV1}) => manager !== 'helm' && !!fieldsV1?.['f:spec']?.['f:ports'])

export function withPorts(service: KubeObject, {http, https}: Pick<TraefikSettings, 'http' | 'https'>): KubeObject {
    const wanted: Readonly<Record<string, number>> = {[WEB]: Number(http), [SECURE]: Number(https)}
    return setAt(service, ['spec', 'ports'], ((service.spec?.ports ?? []) as { name?: string, port: number }[]).map((one) => one.name && wanted[one.name] && wanted[one.name] !== one.port ? {...one, port: wanted[one.name]} : one))
}

/**
 * What k3nest has made, and may take away again
 */
const MANAGED: Readonly<Record<string, string>> = {'app.kubernetes.io/managed-by': 'k3nest'}

const API: string = 'gateway.networking.k8s.io/v1'

/**
 * A Gateway for all namespaces, plain HTTP first: each certificate adds a listener
 * @param port the one inside Traefik
 */
export const newGateway = (className: string, namespace: string, port: number): KubeObject => ({
    apiVersion: API, kind: 'Gateway', metadata: {name: 'k3nest-gateway', namespace, labels: {...MANAGED}},
    spec: {gatewayClassName: className, listeners: [{name: 'http', port, protocol: 'HTTP', allowedRoutes: {namespaces: {from: 'All'}}}]}
}) as unknown as KubeObject

/**
 * What becomes of the encryption. https: the Gateway ends it and looks into the requests. terminate: it ends it, and passes on what is
 * inside, whatever it is. passthrough: the application has the certificate
 */
export type HostWay = 'https' | 'terminate' | 'passthrough'

export interface HostDraft {
    /**
     * Empty: every host that has no listener of its own. Only over HTTPS: the others are told apart by it
     */
    host: string
    way?: HostWay
    secret?: SecretName
}

interface Listener {
    name: string
    port: number
    protocol: string
    hostname?: string
    tls?: { certificateRefs?: { name: string, namespace?: string }[] }
}

const listenersOf = ({spec}: KubeObject): Listener[] => (spec?.listeners ?? []) as Listener[]

export function hostProblem({host, way = 'https'}: HostDraft, gateway: KubeObject, port?: number): 'host' | 'twice' | 'required' | undefined {
    const wanted: string = host.trim().toLowerCase()
    if (wanted && !HOST.test(wanted)) return 'host'
    if (!wanted && way !== 'https') return 'required'
    //On one port only the host says which one is meant
    return listenersOf(gateway).some((one: Listener) => (one.protocol === 'HTTPS' || one.protocol === 'TLS') && (one.hostname ?? '') === wanted && (port === undefined || one.port === port)) ? 'twice' : undefined
}

/**
 * The name of a listener: what it is for, as far as a name may say it
 */
function nameFor(way: HostWay, host: string, taken: readonly string[]): string {
    const plain: string = `${way === 'https' ? 'https' : 'tls'}${host ? `-${host.replace('*.', 'all-')}` : ''}`.slice(0, 240)
    for (let i: number = 1; ; i++) {
        const name: string = i === 1 ? plain : `${plain}-${i}`
        if (!taken.includes(name)) return name
    }
}

/**
 * The Gateway with HTTPS or TLS for one more host
 * @param port the one inside Traefik
 */
export function withHost(gateway: KubeObject, {host, way = 'https', secret}: HostDraft, port: number): KubeObject {
    const all: Listener[] = listenersOf(gateway)
    const wanted: string = host.trim().toLowerCase()
    const near: boolean = secret?.namespace === gateway.metadata.namespace
    return setAt(gateway, ['spec', 'listeners'], [...all, {
        name: nameFor(way, wanted, all.map(({name}: Listener) => name)), port, protocol: way === 'https' ? 'HTTPS' : 'TLS', ...wanted ? {hostname: wanted} : {}, allowedRoutes: {namespaces: {from: 'All'}},
        tls: way === 'passthrough' ? {mode: 'Passthrough'} : {mode: 'Terminate', certificateRefs: [{group: '', kind: 'Secret', name: secret!.name, ...near ? {} : {namespace: secret!.namespace}}]}
    }])
}

export const withoutListener = (gateway: KubeObject, name: string): KubeObject => setAt(gateway, ['spec', 'listeners'], listenersOf(gateway).filter((one: Listener) => one.name !== name))

/**
 * Lets the Gateway take a certificate of another namespace, that one only
 */
export const grantFor = ({metadata}: KubeObject, secret: SecretName): KubeObject => ({
    //Every version of the Gateway API that has been released has this one
    apiVersion: 'gateway.networking.k8s.io/v1beta1', kind: 'ReferenceGrant', metadata: {name: `${metadata.namespace}-${metadata.name}-${secret.name}`.slice(0, 253), namespace: secret.namespace, labels: {...MANAGED}},
    spec: {from: [{group: 'gateway.networking.k8s.io', kind: 'Gateway', namespace: metadata.namespace}], to: [{group: '', kind: 'Secret', name: secret.name}]}
}) as unknown as KubeObject

/**
 * Whether a grant was made by k3nest for a certificate that no Gateway names any more
 * @param gateways all of the cluster, as they are now: one grant may be for several of a namespace
 */
export const isOver = ({metadata, spec}: KubeObject, gateways: readonly KubeObject[]): boolean => {
    const to = (spec?.to ?? []) as { name?: string }[]
    const from = (spec?.from ?? []) as { kind?: string, namespace?: string }[]
    const uses = (gateway: KubeObject): boolean => from.some((one) => one.kind === 'Gateway' && one.namespace === gateway.metadata.namespace)
        && listenersOf(gateway).some(({tls}: Listener) => tls?.certificateRefs?.some((ref) => ref.namespace === metadata.namespace && to.some(({name}) => !name || name === ref.name)))
    return metadata.labels?.['app.kubernetes.io/managed-by'] === 'k3nest' && !gateways.some(uses)
}

/**
 * Whether the page can set it: it upgrades with the chart of k3s, and another one would be put in the place of the one that is there
 */
export const isOfK3s = ({metadata: {labels}}: Pick<KubeObject, 'metadata'>): boolean => /^traefik-.*_up/.test(labels?.['helm.sh/chart'] ?? '')
