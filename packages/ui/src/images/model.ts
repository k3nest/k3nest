import type {KubeObject, WorkloadKind} from 'shared/health'
import {keeperOf, templateOf, type ImageChange, type Keeper, type Order, type Target} from '../change/orders.ts'
import {valueAt} from '../change/patch.ts'

/**
 * One container of a workload, with the image it has now
 */
export interface ImageRow {
    key: string
    target: Target
    container: string
    init: boolean
    image: string
    paused: boolean
    keeper?: Keeper
}

/**
 * The containers of workloads, the ones that work first. The pods of a Job cannot be changed, so it has none here
 */
export function imageRows(kind: Exclude<WorkloadKind, 'Job'>, objects: readonly KubeObject[]): ImageRow[] {
    return objects.flatMap((object: KubeObject): ImageRow[] => {
        const {name, namespace = ''} = object.metadata
        const spec = (valueAt(object, templateOf(kind)) as KubeObject | undefined)?.spec
        const keeper: Keeper | undefined = keeperOf(object)
        const list = (init: boolean): ImageRow[] => ((spec?.[init ? 'initContainers' : 'containers'] ?? []) as { name: string, image?: string }[]).map((container): ImageRow => ({
            key: `${kind}/${name}/${init ? 'init' : 'work'}/${container.name}`, target: {namespace, kind, name}, container: container.name, init, image: container.image ?? '', paused: !!object.spec?.paused, ...keeper ? {keeper} : {}
        }))
        return [...list(false), ...list(true)]
    })
}

/**
 * What was typed for a container, when it is another image than it has
 */
export const changedTo = ({key, image}: ImageRow, typed: Readonly<Record<string, string>>): string | undefined => {
    const next: string | undefined = typed[key]?.trim()
    return next && next !== image ? next : undefined
}

export interface ImageOrder {
    target: Target
    rows: ImageRow[]
    order: Extract<Order, { what: 'image' }>
}

/**
 * One order for each workload in which something changes
 */
export function imageOrders(rows: readonly ImageRow[], typed: Readonly<Record<string, string>>): ImageOrder[] {
    const found: Map<string, ImageOrder> = new Map()
    for (const row of rows) {
        const to: string | undefined = changedTo(row, typed)
        if (!to) continue
        const {kind, name} = row.target
        const one: ImageOrder = found.get(`${kind}/${name}`) ?? {target: row.target, rows: [], order: {what: 'image', images: []}}
        const change: ImageChange = {container: row.container, init: row.init, from: row.image, to}
        found.set(`${kind}/${name}`, {...one, rows: [...one.rows, row], order: {what: 'image', images: [...one.order.images, change]}})
    }
    return [...found.values()]
}

/**
 * The others that have the same image as a container had, and shall not have the new one yet
 */
export const alike = (row: ImageRow, rows: readonly ImageRow[], typed: Readonly<Record<string, string>>): ImageRow[] => {
    const to: string | undefined = changedTo(row, typed)
    return to ? rows.filter((other: ImageRow) => other.key !== row.key && other.image === row.image && changedTo(other, typed) !== to) : []
}

/**
 * An image that Kubernetes would take and no registry has: with a space in it
 */
export const isImage = (text: string): boolean => /^\S+$/.test(text.trim())
