import type {EntryView} from 'shared/health'

/**
 * The ports people reach the applications of the cluster at
 */
export interface EntryPorts {
    http: number
    https: number
}

/**
 * The usual ones, until it is known which the ingress controller has
 */
export const USUAL: EntryPorts = {http: 80, https: 443}

/**
 * Whether a browser can open it: what is behind the other routes speaks another language
 */
export const isPage = ({by}: Pick<EntryView, 'by'>): boolean => !by || by.kind === 'Ingress' || by.kind === 'HTTPRoute'

/**
 * Where an entry leads: to the ingress controller, at the port it has on the nodes. That is said where it is not the one a browser takes
 * by itself
 */
export function hrefOf({host, path, tls}: Pick<EntryView, 'host' | 'path' | 'tls'>, ports: EntryPorts = USUAL): string {
    const port: number = tls ? ports.https : ports.http
    return `${tls ? 'https' : 'http'}://${host}${port === (tls ? USUAL.https : USUAL.http) ? '' : `:${port}`}${path}`
}
