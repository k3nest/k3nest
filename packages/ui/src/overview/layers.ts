import {
    Activity, AppWindow, Boxes, CircleDashed, Cloud, Database, Layers2, Timer, Waypoints, Workflow,
    type LucideIcon
} from 'lucide-react'
import type {LayerSpec, WorkloadView} from 'shared/health'
import type {Messages} from '../i18n'

/**
 * What a layer looks like: one knows it again by its picture before one has read its name
 */
const ICONS: Record<string, LucideIcon> = {
    web: AppWindow, gateway: Waypoints, service: Boxes, middleware: Workflow, persistence: Database, monitoring: Activity, cloud: Cloud, task: Timer, other: CircleDashed
}

export const iconOfLayer = (id: string): LucideIcon => ICONS[id] ?? Layers2

/**
 * What a layer is called: as somebody named it here, in the language of the reader when it is a known one, else as its label
 */
export const nameOfLayer = (id: string, layers: readonly LayerSpec[] | undefined, t: Messages): string =>
    layers?.find((layer: LayerSpec) => layer.id === id)?.name ?? (t.layer as Record<string, string>)[id] ?? id

/**
 * The layer that stands in the label of a workload. Nothing for one that was only put somewhere
 */
export const labelOf = ({layer, layerGuessed, kind}: WorkloadView): string | undefined =>
    layerGuessed || layer === 'task' && (kind === 'Job' || kind === 'CronJob') ? undefined : layer

/**
 * A layer as it is being edited
 */
export interface Drawn {
    id: string
    name: string
    /**
     * It is new: nothing has its id yet
     */
    fresh?: true
}

/**
 * The ids of new layers are made from their names where a label can hold those: they are easier to type for who uses kubectl
 * @returns the layers to write down, and what each id of before is now
 */
export function finished(drawn: readonly Drawn[], t: Messages): { layers: LayerSpec[], ids: ReadonlyMap<string, string> } {
    const taken: Set<string> = new Set(drawn.filter(({fresh}: Drawn) => !fresh).map(({id}: Drawn) => id))
    const ids: Map<string, string> = new Map()
    const layers: LayerSpec[] = drawn.map(({id, name, fresh}: Drawn): LayerSpec => {
        const wish: string = name.trim().toLowerCase().replace(/\s+/g, '-')
        const next: string = fresh && /^[a-z0-9]([\w.-]{0,61}[a-z0-9])?$/.test(wish) && wish !== 'other' && !taken.has(wish) ? wish : id
        taken.add(next)
        ids.set(id, next)
        return {id: next, ...name.trim() === (t.layer as Record<string, string>)[next] ? {} : {name: name.trim()}}
    })
    return {layers, ids}
}
