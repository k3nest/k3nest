import {GatewayException} from '../../exceptions/GatewayException.js'

/**
 * What a path of the Kubernetes API is about, cut up as the API server does it
 */
export interface KubeResource {
    /**
     * '' for the first API of Kubernetes, /api/v1
     */
    group: string
    version: string
    namespace?: string
    resource: string
    name?: string
    subresource?: string
}

/**
 * A path from a browser that was found harmless, and written again from what was understood of it: two programs never read
 * the same odd path in two ways
 */
export interface KubeTarget {
    /**
     * The path, encoded, without the query
     */
    path: string
    /**
     * The path with the query, as it is sent
     */
    url: string
    query: URLSearchParams
    /**
     * undefined for what is no resource: the list of the APIs, their description, the version
     */
    resource?: KubeResource
}

const LONGEST_URL: number = 8192

/**
 * What no part of a path may have once it is decoded: what separates parts, what could be decoded once more, and the
 * control characters
 */
// eslint-disable-next-line no-control-regex
const FORBIDDEN_CHARACTERS: RegExp = /[/\\%\u0000-\u001f\u007f]/

/**
 * The parts after the version that are no resource but old ways to watch, and to reach into a workload
 */
const OLD_PREFIXES: readonly string[] = ['watch', 'proxy']

/**
 * These open a connection into a container. proxy serves the pages of any workload as if they were pages of k3nest: never.
 * The others need a ticket, but for portforward, which has no use in a browser
 */
const CONNECTING: readonly string[] = ['proxy', 'exec', 'attach', 'portforward']

const READING: readonly string[] = ['limit', 'continue', 'labelSelector', 'fieldSelector', 'resourceVersion', 'resourceVersionMatch', 'includeObject']

const WRITING: readonly string[] = ['dryRun', 'fieldManager', 'fieldValidation', 'force', 'gracePeriodSeconds', 'propagationPolicy']

const LOG: readonly string[] = ['container', 'previous', 'sinceSeconds', 'sinceTime', 'timestamps', 'tailLines', 'limitBytes', 'stream']

const TERMINAL: readonly string[] = ['container', 'stdin', 'stdout', 'stderr', 'tty']

const METHODS: readonly string[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']

function refusePath(why: string): never {
    throw new GatewayException('E_KUBE_PATH', `This path is not passed on: ${why}`)
}

function decodePart(part: string): string {
    let decoded: string
    try {
        decoded = decodeURIComponent(part)
    } catch {
        return refusePath('it is not encoded properly')
    }
    if (!decoded || decoded === '.' || decoded === '..' || FORBIDDEN_CHARACTERS.test(decoded)) return refusePath('a part of it is empty, or has characters that no name has')
    return decoded
}

function resourceOf(parts: string[]): KubeResource | undefined {
    const [root, ...rest] = parts
    const group: string | undefined = root === 'api' ? '' : rest.shift()
    const version: string | undefined = rest.shift()
    if (group === undefined || version === undefined || !rest.length) return undefined
    if (OLD_PREFIXES.includes(rest[0])) return refusePath('it is one of the old forms of watch and proxy')
    let namespace: string | undefined
    //namespaces/<name>, with status and finalize, is the namespace itself; what else follows its name is in it
    if (rest[0] === 'namespaces' && rest.length > 2 && !['status', 'finalize'].includes(rest[2])) {
        namespace = rest[1]
        rest.splice(0, 2)
    }
    if (rest.length > 3) return refusePath('it goes deeper than any resource')
    const [resource, name, subresource] = rest
    return {group: group, version: version, namespace: namespace, resource: resource, name: name, subresource: subresource}
}

/**
 * Read a path as a browser sends it, with its query
 * @param url
 */
export function parseKubePath(url: string): KubeTarget {
    if (url.length > LONGEST_URL) return refusePath('it is too long')
    const [raw, search = '', more] = url.split('?', 3)
    if (more !== undefined) return refusePath('it has two queries')
    if (!raw.startsWith('/')) return refusePath('it does not start with a slash')
    if (url.includes('#')) return refusePath('it has a fragment')
    const parts: string[] = raw.slice(1).split('/').map(decodePart)
    const [root] = parts
    const description: boolean = root === 'openapi' && parts[1] === 'v3'
    if (!['api', 'apis'].includes(root) && !description && !(root === 'version' && parts.length === 1)) return refusePath('only /api, /apis, /openapi/v3 and /version are')
    const query: URLSearchParams = new URLSearchParams(search)
    const path: string = `/${parts.map(encodeURIComponent).join('/')}`
    return {
        path: path,
        url: query.size ? `${path}?${query}` : path,
        query: query,
        resource: ['api', 'apis'].includes(root) ? resourceOf(parts) : undefined
    }
}

/**
 * Let only these parameters pass, each once
 */
function allowQuery(target: KubeTarget, allowed: readonly string[], repeated: readonly string[] = []): void {
    for (const name of new Set(target.query.keys())) {
        if (![...allowed, ...repeated].includes(name)) throw new GatewayException('E_KUBE_QUERY', 'The parameter {name} is not passed on', {name: name.slice(0, 64)})
        if (!repeated.includes(name) && target.query.getAll(name).length > 1) throw new GatewayException('E_KUBE_QUERY', 'The parameter {name} is there twice', {name: name})
    }
}

/**
 * Whether the API server takes a parameter for true: everything but these two, the empty text too
 */
function isSet(query: URLSearchParams, name: string): boolean {
    return query.has(name) && !['false', '0'].includes(query.get(name)!.toLowerCase())
}

/**
 * Whether a path gives the Secrets, all those of a place or one
 * @param target
 */
function isSecrets(target: KubeTarget): boolean {
    return target.resource?.group === '' && target.resource.resource === 'secrets'
}

export interface KubeCall extends KubeTarget {
    method: string
    /**
     * A list of Secrets is answered as a table without objects, whatever was asked for. Reading one is written down
     */
    secrets?: 'list' | 'one'
    /**
     * Whether the answer can have the values of a Secret: also the one to a change of it
     */
    ofSecrets: boolean
}

/**
 * The rules for a table of Secrets: the type and the number of keys, no value. The metadata is left out as well, as an
 * annotation of kubectl apply holds the values
 */
function asTableOfSecrets(target: KubeTarget): void {
    if (!target.resource!.namespace) throw new GatewayException('E_SECRETS_NAMESPACE', 'Secrets are listed by namespace')
    target.query.set('includeObject', 'None')
    target.url = `${target.path}?${target.query}`
}

/**
 * A request of a browser to /api/k8s: what may pass as it is, answered at once. What stays open needs a ticket
 * @param method
 * @param url the path in Kubernetes, with its query
 */
export function kubeCall(method: string, url: string): KubeCall {
    if (!METHODS.includes(method)) throw new GatewayException('E_KUBE_METHOD', 'The method {method} is not passed on', {method: method.slice(0, 16)})
    const target: KubeTarget = parseKubePath(url)
    const {resource} = target
    if (!resource) {
        if (method !== 'GET') throw new GatewayException('E_KUBE_METHOD', 'This can only be read')
        allowQuery(target, ['hash'])
        return {...target, method: method, ofSecrets: false}
    }
    if (resource.subresource === 'proxy') return refusePath('proxy would show the pages of a workload as if they came from k3nest')
    if (CONNECTING.includes(resource.subresource ?? '')) throw new GatewayException('E_KUBE_TICKET', '{what} needs a ticket', {what: resource.subresource!})
    if (isSet(target.query, 'watch')) throw new GatewayException('E_KUBE_TICKET', '{what} needs a ticket', {what: 'watch'})
    if (isSet(target.query, 'follow')) throw new GatewayException('E_KUBE_TICKET', '{what} needs a ticket', {what: 'follow'})
    if (method === 'GET') allowQuery(target, resource.subresource === 'log' ? [...LOG, 'follow'] : [...READING, 'watch'])
    else allowQuery(target, WRITING)
    if (method === 'DELETE' && !resource.name) throw new GatewayException('E_KUBE_METHOD', 'Only one object at a time can be deleted')
    const call: KubeCall = {...target, method: method, ofSecrets: isSecrets(target)}
    if (method !== 'GET' || !call.ofSecrets) return call
    if (resource.name) return {...call, secrets: 'one'}
    asTableOfSecrets(call)
    return {...call, secrets: 'list'}
}

/**
 * A list to follow on the live channel
 * @param url the path of the list; the query is made here, from the other parameters
 * @param options
 */
export function kubeWatch(url: string, options: { from: string, includeObject?: string, labelSelector?: string, fieldSelector?: string }): KubeCall {
    const target: KubeTarget = parseKubePath(url)
    if (!target.resource || target.resource.name) return refusePath('only lists can be followed')
    if (target.query.size) throw new GatewayException('E_KUBE_QUERY', 'A path to follow has no query')
    if (!/^\d{1,20}$/.test(options.from)) throw new GatewayException('E_KUBE_QUERY', 'A list is followed from the version it was read at')
    target.query.set('watch', '1')
    target.query.set('allowWatchBookmarks', 'true')
    target.query.set('resourceVersion', options.from)
    for (const name of ['labelSelector', 'fieldSelector', 'includeObject'] as const) if (options[name]) target.query.set(name, options[name])
    target.url = `${target.path}?${target.query}`
    if (target.url.length > LONGEST_URL) return refusePath('it is too long')
    const call: KubeCall = {...target, method: 'GET', ofSecrets: isSecrets(target)}
    if (!call.ofSecrets) return call
    asTableOfSecrets(call)
    return {...call, secrets: 'list'}
}

export interface KubeStream extends KubeTarget {
    kind: 'exec' | 'attach' | 'log'
    resource: KubeResource & { namespace: string, name: string }
}

/**
 * Something of a pod that a ticket is given for
 */
function podStream(url: string, kinds: readonly KubeStream['kind'][]): KubeStream {
    const target: KubeTarget = parseKubePath(url)
    const {group, resource, namespace, name, subresource} = target.resource ?? {}
    const kind: KubeStream['kind'] | undefined = kinds.find((candidate: string): boolean => candidate === subresource)
    if (group !== '' || resource !== 'pods' || !namespace || !name || !kind) return refusePath(`a ticket of this kind is for ${kinds.join(', ')} of a pod`)
    return {...target, kind: kind, resource: {...target.resource!, namespace: namespace, name: name}}
}

/**
 * A terminal or a followed log, piped to the API server
 * @param url the path in Kubernetes, with its query
 */
export function kubeChannel(url: string): KubeStream {
    const stream: KubeStream = podStream(url, ['exec', 'attach', 'log'])
    if (stream.kind === 'log') allowQuery(stream, [...LOG, 'follow'])
    else allowQuery(stream, TERMINAL, stream.kind === 'exec' ? ['command'] : [])
    return stream
}

/**
 * The log of a container, to keep as a file
 * @param url the path in Kubernetes, with its query
 */
export function kubeDownload(url: string): KubeStream {
    const stream: KubeStream = podStream(url, ['log'])
    allowQuery(stream, LOG)
    return stream
}
