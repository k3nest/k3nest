import type {KubeObject} from 'shared/health'
import {cleaned, referencesOf} from '../carry/model.ts'
import {templateOf, type Target} from '../change/orders.ts'
import {valueAt} from '../change/patch.ts'
import {serviceDraft, type ServiceEntry} from './entries.ts'
import {draftFrom, NAMED, RULES, sizeOf, type Bundle, type Draft, type VolumeEntry} from './model.ts'
import {newKey, selects, setAt} from './objects.ts'
import {routesTo} from './routes.ts'

/*
 * A new workload that begins as another one. It is the other one in everything that nobody changes, also in what the form does
 * not know, but never in what would tie the two together: the labels by which one is found, the disk, and the way in
 */

type Labels = Record<string, string>

interface Selector {
    matchLabels?: Labels
    matchExpressions?: { key: string, operator: string, values?: string[] }[]
}

/**
 * Whether a selector means the pods with some labels
 */
function means({matchLabels = {}, matchExpressions = []}: Selector, labels: Labels): boolean {
    if (!Object.keys(matchLabels).length && !matchExpressions.length) return false
    return Object.entries(matchLabels).every(([name, value]) => labels[name] === value) && matchExpressions.every(({key, operator, values = []}) => {
        const there: boolean = key in labels
        return operator === 'Exists' ? there : operator === 'DoesNotExist' ? !there : operator === 'In' ? there && values.includes(labels[key]) : !there || !values.includes(labels[key])
    })
}

/**
 * Rules such as "not two of mine on one node" mean the pods of the original. In a copy they mean its own, which have no name yet:
 * it is put in when the copy is made
 */
function turned(value: unknown, labels: Labels): unknown {
    if (Array.isArray(value)) return value.map((each: unknown) => turned(each, labels))
    if (typeof value !== 'object' || !value) return value
    return Object.fromEntries(Object.entries(value).map(([name, each]) => [name, name === 'labelSelector' && each && means(each as Selector, labels) ? {matchLabels: {[NAMED]: ''}} : turned(each, labels)]))
}

const isShared = ({spec}: KubeObject): boolean => ((spec?.accessModes ?? []) as string[]).some((mode: string) => mode === 'ReadWriteMany' || mode === 'ReadOnlyMany')

/**
 * What a person should know of a copy before making it
 */
export interface Told {
    /**
     * The labels that the copy does not have: the original is found by them
     */
    labels: Labels
    /**
     * The claims of the original whose data the copy does not share
     */
    claims: string[]
    /**
     * Two entries cannot lead from the same address to two places
     */
    ingresses: string[]
    routes: string[]
}

export interface Copy {
    source: Target
    /**
     * The original without what makes it that one
     */
    base: KubeObject
    draft: Draft
    told: Told
}

/**
 * @param source
 * @param bundle the original, with the Services and the Ingresses of its namespace
 * @param claims the claims its pods use, as far as they are there
 */
export function copyOf(source: Target, {workload, services, ingresses, routes}: Bundle, claims: readonly KubeObject[]): Copy {
    const {kind, name} = source
    const at: string[] = templateOf(kind)
    let base: KubeObject = cleaned({...workload, kind})
    const labels: Labels = (valueAt(base, [...at, 'metadata', 'labels']) ?? {}) as Labels
    const selector: Selector = (workload.spec?.selector ?? {}) as Selector
    const mine: KubeObject[] = services.filter(({spec}: KubeObject) => selects(spec?.selector, labels))
    //One Service may go by fewer labels than the workload, or by others
    const finders: ReadonlySet<string> = new Set([NAMED, ...Object.keys(selector.matchLabels ?? {}), ...(selector.matchExpressions ?? []).map(({key}) => key), ...mine.flatMap(({spec}: KubeObject) => Object.keys(spec?.selector ?? {}))])
    const gone: Labels = Object.fromEntries(Object.entries(labels).filter(([key]) => finders.has(key)))
    const left = (all: Labels | undefined): Labels | undefined => {
        const rest: [string, string][] = Object.entries(all ?? {}).filter(([key, value]) => gone[key] !== value)
        return rest.length ? Object.fromEntries(rest) : undefined
    }
    const set = (path: string[], value: unknown): void => {
        base = setAt(base, path, value)
    }
    set(['metadata', 'name'], '')
    for (const path of [['metadata', 'labels'], [...at, 'metadata', 'labels']]) set(path, left(valueAt(base, path) as Labels | undefined))
    if (base.spec?.selector) set(['spec', 'selector'], {matchLabels: {}})
    for (const field of RULES) {
        const rules: unknown = valueAt(base, [...at, 'spec', field])
        if (rules) set([...at, 'spec', field], turned(rules, labels))
    }
    const templates: KubeObject[] = (base.spec?.volumeClaimTemplates ?? []) as KubeObject[]
    if (kind === 'StatefulSet') {
        set(['spec', 'serviceName'], undefined)
        set(['spec', 'volumeClaimTemplates'], undefined)
    }

    const draft: Draft = draftFrom({workload: base, services: [], ingresses: [], routes: []}, kind)
    const fresh: string[] = []
    const volumes: VolumeEntry[] = draft.volumes.map((volume: VolumeEntry): VolumeEntry => {
        if (volume.kind !== 'claim') return volume
        const claim: KubeObject | undefined = claims.find(({metadata}: KubeObject) => metadata.name === volume.source)
        if (claim && isShared(claim)) return volume
        fresh.push(volume.source)
        return {...volume, kind: 'newClaim', source: '', size: sizeOf(claim), ...claim ? {claim: cleaned(claim)} : {}}
    })
    const names: ReadonlySet<string> = new Set(mine.map(({metadata}: KubeObject) => metadata.name))
    return {
        source, base,
        draft: {
            ...draft,
            volumes: [...templates.map((claim: KubeObject): VolumeEntry => ({key: claim.metadata.name, name: claim.metadata.name, kind: 'newTemplate', source: '', size: sizeOf(claim), claim})), ...volumes],
            services: mine.map((service: KubeObject): ServiceEntry => {
                const like: KubeObject = cleaned(service)
                const called: string = service.metadata.name
                return {...serviceDraft(like), key: newKey(), name: '', origin: undefined, like, tail: called === name ? '' : called.startsWith(`${name}-`) ? called.slice(name.length) : `-${called}`}
            })
        },
        told: {
            labels: gone, claims: [...new Set(fresh)], routes: routes.filter((route: KubeObject) => routesTo(route, names)).map(({metadata}: KubeObject) => metadata.name),
            ingresses: ingresses.filter(({spec}: KubeObject) => ((spec?.rules ?? []) as { http?: { paths?: { backend?: { service?: { name?: string } } }[] } }[]).some(({http}) => http?.paths?.some(({backend}) => names.has(backend?.service?.name ?? '')))).map(({metadata}: KubeObject) => metadata.name)
        }
    }
}

/**
 * The claims that have to be read for a copy
 */
export const claimsOf = (workload: KubeObject, kind: Target['kind']): string[] => referencesOf(workload, kind).claims
