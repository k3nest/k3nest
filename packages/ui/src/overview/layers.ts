import {usualColumn, type LayerColumn, type LayerSpec} from 'shared/health'
import type {Messages} from '../i18n'

/**
 * What a layer is called: as somebody named it here, in the language of the reader when it is a known one, else as its label
 */
export const nameOfLayer = (id: string, layers: readonly LayerSpec[] | undefined, t: Messages): string =>
    layers?.find((layer: LayerSpec) => layer.id === id)?.name ?? (t.layer as Record<string, string>)[id] ?? id

/**
 * A layer as it is being edited
 */
export interface Drawn {
    id: string
    name: string
    column: LayerColumn
    icon?: string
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
    const layers: LayerSpec[] = drawn.map(({id, name, fresh, column, icon}: Drawn): LayerSpec => {
        const wish: string = name.trim().toLowerCase().replace(/\s+/g, '-')
        const next: string = fresh && /^[a-z0-9]([\w.-]{0,61}[a-z0-9])?$/.test(wish) && wish !== 'other' && !taken.has(wish) ? wish : id
        taken.add(next)
        ids.set(id, next)
        return {id: next, ...name.trim() === (t.layer as Record<string, string>)[next] ? {} : {name: name.trim()}, ...column === usualColumn(next) ? {} : {column}, ...icon ? {icon} : {}}
    })
    return {layers, ids}
}
