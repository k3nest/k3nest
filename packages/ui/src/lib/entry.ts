import type {EntryView} from 'shared/health'

/**
 * The ports people reach the applications of the cluster at
 */
export interface IngressPorts {
    http: number
    https: number
}

/**
 * The usual ones, where nobody has told others: the demonstration
 */
export const USUAL: IngressPorts = {http: 80, https: 443}

/**
 * Where an entry leads. Its port is said where it is not the one a browser takes by itself: 80 and 443 of this host belong to
 * k3nest
 */
export function hrefOf({host, path, tls}: Pick<EntryView, 'host' | 'path' | 'tls'>, ports: IngressPorts = USUAL): string {
    const port: number = tls ? ports.https : ports.http
    return `${tls ? 'https' : 'http'}://${host}${port === (tls ? USUAL.https : USUAL.http) ? '' : `:${port}`}${path}`
}
