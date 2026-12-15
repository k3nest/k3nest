import type {KubeObject, LayerColumn, LayerSpec, Layout} from './types.js'

/**
 * The label that holds the layer of a workload. It stands on the workload itself only: a selector could not be changed
 * later, and a change of the pod template starts all pods again
 */
export const LAYER_LABEL: string = 'k3nest.dev/layer'

/**
 * The annotation with what people call a workload. A label could not hold Chinese, nor a space
 */
export const DESCRIPTION: string = 'k3nest.dev/description'

/**
 * Where a workload stands that nobody has put anywhere. It is a layer like the others, with a name, a place and an icon to choose,
 * but it cannot be taken away, and no label says it: a workload is never put into a layer by what it looks like
 */
export const DEFAULT_LAYER: string = 'other'

/**
 * The layers there are unless somebody has chosen others, from the people down to the data as on a drawing of the application,
 * then what stands beside it
 */
export const LAYERS = ['web', 'gateway', 'service', 'middleware', 'persistence', 'monitoring', 'cloud', 'task', 'other'] as const

export type Layer = typeof LAYERS[number]

const COLUMNS: readonly string[] = ['left', 'middle', 'right']

/**
 * Where a layer usually stands: what watches over the others at the left, what several of them use at the right
 */
export const usualColumn = (id: string): LayerColumn => id === 'monitoring' ? 'left' : id === 'middleware' ? 'right' : 'middle'

export const columnOf = ({id, column}: LayerSpec): LayerColumn => column ?? usualColumn(id)

/**
 * Where somebody has written down other layers: a ConfigMap of this name, in the namespace they are for, or in LAYOUT_HOME for
 * all that have none of their own. Who may change what is in a namespace can change its layers
 */
export const LAYOUT_NAME: string = 'k3nest-layers'

export const LAYOUT_HOME: string = 'kube-system'

export const LAYOUT_KEY: string = 'layers.json'

const MOST_LAYERS: number = 40

/**
 * What a label can hold
 */
const ID: RegExp = /^[A-Za-z0-9]([\w.-]{0,61}[A-Za-z0-9])?$/

/**
 * The name of an icon. Whether there is one of this name is known to the pages only
 */
const ICON: RegExp = /^[a-z][a-z0-9-]{0,63}$/

function specsOf(object: KubeObject | undefined): LayerSpec[] | undefined {
    let found: unknown
    try {
        found = (JSON.parse((object?.data as Record<string, string> | undefined)?.[LAYOUT_KEY] ?? '') as { layers?: unknown }).layers
    } catch {
        return undefined
    }
    if (!Array.isArray(found)) return undefined
    const specs: Map<string, LayerSpec> = new Map()
    for (const {id, name, column, icon} of found.slice(0, MOST_LAYERS).map((each: unknown): Partial<Record<keyof LayerSpec, unknown>> => each && typeof each === 'object' ? each : {})) {
        if (typeof id !== 'string' || !ID.test(id) || specs.has(id)) continue
        specs.set(id, {
            id: id,
            ...(typeof name === 'string' && name.trim() ? {name: name.trim().slice(0, 40)} : {}),
            ...(COLUMNS.includes(column as string) ? {column: column as LayerColumn} : {}),
            ...(typeof icon === 'string' && ICON.test(icon) ? {icon: icon} : {})
        })
    }
    if (specs.size && !specs.has(DEFAULT_LAYER)) specs.set(DEFAULT_LAYER, {id: DEFAULT_LAYER})
    return specs.size ? [...specs.values()] : undefined
}

/**
 * The layers of a namespace: its own, those for all, or the ones everybody begins with. What cannot be read counts as not there
 * @param layouts the ConfigMaps called LAYOUT_NAME
 * @param namespace
 */
export function layoutOf(layouts: readonly KubeObject[] | undefined, namespace: string): Layout {
    const at = (name: string): KubeObject | undefined => layouts?.find(({metadata}: KubeObject): boolean => metadata.name === LAYOUT_NAME && metadata.namespace === name)
    const [own, common]: (KubeObject | undefined)[] = [at(namespace), at(LAYOUT_HOME)]
    const versions: Pick<Layout, 'own' | 'common'> = {...(own ? {own: own.metadata.resourceVersion ?? ''} : {}), ...(common ? {common: common.metadata.resourceVersion ?? ''} : {})}
    const [mine, all]: (LayerSpec[] | undefined)[] = [specsOf(own), specsOf(common)]
    if (mine) return {layers: mine, from: 'namespace', ...versions}
    if (all) return {layers: all, from: 'cluster', ...versions}
    return {layers: LAYERS.map((id: Layer): LayerSpec => ({id: id})), from: 'default', ...versions}
}

/**
 * The label of Kuboard is read, so that what was made for it keeps its place, and never written
 */
const KUBOARD_LABELS: string[] = ['k8s.kuboard.cn/layer', 'k8s.eip.work/layer']

const KUBOARD_LAYERS: Record<string, Layer> = {
    web: 'web', gateway: 'gateway', svc: 'service', db: 'persistence', monitor: 'monitoring',
    //There it is the name for middleware
    cloud: 'middleware'
}

/**
 * The layer a workload was given. One that is none of LAYERS is told as it is
 * @param object
 */
export function layerOf(object: KubeObject): string | undefined {
    const labels: Record<string, string> = object.metadata.labels ?? {}
    if (labels[LAYER_LABEL]) return labels[LAYER_LABEL]
    const kuboard: string | undefined = KUBOARD_LABELS.map((label: string): string => labels[label]).find(Boolean)
    return kuboard === undefined || kuboard === 'default' ? undefined : KUBOARD_LAYERS[kuboard] ?? kuboard
}

/**
 * The application a workload is part of, as Helm charts and others tell it
 * @param object
 */
export function applicationOf(object: KubeObject): string | undefined {
    const {labels, annotations} = object.metadata
    return labels?.['app.kubernetes.io/part-of'] ?? labels?.['app.kubernetes.io/instance'] ?? annotations?.['meta.helm.sh/release-name']
}
