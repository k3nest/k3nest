import {kube, kubeJson} from '../api/http'
import {kindsOfDiscovery, kindsOfVersion, type Kind} from '../data/kinds'
import {Turns} from './turns'

const ALL: string = 'application/json;g=apidiscovery.k8s.io;v=v2;as=APIGroupDiscoveryList,application/json'

const turns: Turns = new Turns(4)

interface Groups {
    kind?: string
    groups?: { name: string, preferredVersion?: { version: string } }[]
}

let known: { at: number, kinds: Promise<Kind[]> } | undefined

/**
 * Somebody may add a kind while the page is open
 */
const LASTS: number = 60_000

async function ask(): Promise<Kind[]> {
    const [core, groups] = await Promise.all(['/api', '/apis'].map(async (path: string) => await (await kube(path, {accept: ALL})).json() as Groups))
    if (groups.kind === 'APIGroupDiscoveryList') return [...kindsOfDiscovery(core as object), ...kindsOfDiscovery(groups as object)]
    //One request for each group, from an API that cannot tell all at once
    const places: [group: string, version: string][] = [['', 'v1'], ...(groups.groups ?? []).flatMap(({name, preferredVersion}): [string, string][] => preferredVersion ? [[name, preferredVersion.version]] : [])]
    return (await Promise.all(places.map(([group, version]: [string, string]) => turns.take(0, async () => {
        //One whose server is gone does not hide the others
        const answer = await kubeJson<object>(group ? `/apis/${group}/${version}` : `/api/${version}`).catch(() => ({}))
        return kindsOfVersion(group, version, answer)
    })))).flat()
}

/**
 * Ask anew the next time: a kind was added or taken away
 */
export function forgetKinds(): void {
    known = undefined
}

/**
 * How many objects there are at a path. One is read, and the API says how many remain
 */
export async function count(path: string): Promise<number> {
    const {items = [], metadata} = await kubeJson<{ items?: unknown[], metadata?: { remainingItemCount?: number } }>(`${path}?limit=1`)
    return items.length + (metadata?.remainingItemCount ?? 0)
}

/**
 * The kinds of objects this cluster has
 */
export function kinds(): Promise<Kind[]> {
    if (known && Date.now() - known.at < LASTS) return known.kinds
    const asked = {at: Date.now(), kinds: ask()}
    asked.kinds.catch(() => {
        if (known === asked) known = undefined
    })
    known = asked
    return asked.kinds
}
