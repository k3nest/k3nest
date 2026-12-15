import type {KubeObject} from 'shared/health'

export interface Clash {
    /**
     * The host and the path, empty when it is every host
     */
    address: string
    /**
     * Who has it: <namespace> / <name>
     */
    by: string
}

interface Rule {
    host?: string
    http?: { paths?: { path?: string }[] }
}

const addressesOf = ({spec}: KubeObject): string[] => ((spec?.rules ?? []) as Rule[]).flatMap(({host = '', http}: Rule) => (http?.paths ?? []).map(({path}) => `${host}${path === '/' || !path ? '' : path}`))

/**
 * The addresses of some Ingresses that others have already. Those of the same name in the same namespace are the same
 * @param objects of any kind: only the Ingresses are looked at
 */
export function clashesOf(objects: readonly KubeObject[], all: readonly KubeObject[]): Clash[] {
    const found: Map<string, Clash> = new Map()
    for (const object of objects) {
        if (object.kind !== 'Ingress') continue
        const mine: ReadonlySet<string> = new Set(addressesOf(object))
        for (const other of all) {
            if (other.metadata.name === object.metadata.name && other.metadata.namespace === object.metadata.namespace) continue
            for (const address of addressesOf(other)) {
                const by: string = `${other.metadata.namespace} / ${other.metadata.name}`
                if (mine.has(address)) found.set(`${address}|${by}`, {address, by})
            }
        }
    }
    return [...found.values()]
}
