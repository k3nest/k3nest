import type {KubeObject} from 'shared/health'
import type {Target} from './orders.ts'
import {put, type PatchOperation} from './patch.ts'

/*
 * The autoscaler of a workload: a HorizontalPodAutoscaler that names it
 */

interface Metric {
    type?: string
    resource?: { name?: string, target?: { type?: string, averageUtilization?: number, averageValue?: string }, current?: { averageUtilization?: number, averageValue?: string } }
}

type Measured = 'cpu' | 'memory'

export interface ScalerView {
    name: string
    min: number
    max: number
    /**
     * How many it wants now
     */
    wanted?: number
    /**
     * Shares of what the pods request, in percent
     */
    targets: { of: Measured, target: number, current?: number }[]
    /**
     * How many other measures it goes by, which the form leaves as they are
     */
    others: number
    /**
     * Why it cannot do its work
     */
    trouble?: { reason: string, message: string }
}

export interface ScalerDraft {
    min: number
    max: number
    /**
     * In percent; undefined: not by this
     */
    cpu?: number
    memory?: number
}

/**
 * The one that sets the number of replicas of a workload
 */
export function scalerOf(all: readonly KubeObject[] | undefined, {kind, name}: Pick<Target, 'kind' | 'name'>): KubeObject | undefined {
    return all?.find(({spec}: KubeObject) => spec?.scaleTargetRef?.kind === kind && spec.scaleTargetRef.name === name)
}

const isOurs = ({type, resource}: Metric): boolean => type === 'Resource' && resource?.target?.type === 'Utilization' && (resource.name === 'cpu' || resource.name === 'memory')

const metricsOf = ({spec}: KubeObject): Metric[] => spec?.metrics ?? []

export function scalerView(object: KubeObject): ScalerView {
    const {minReplicas = 1, maxReplicas = 1} = object.spec ?? {}
    const {desiredReplicas, currentMetrics = [], conditions = []} = (object.status ?? {}) as { desiredReplicas?: number, currentMetrics?: Metric[], conditions?: { type: string, status: string, reason?: string, message?: string }[] }
    const metrics: Metric[] = metricsOf(object)
    const broken = conditions.find(({type, status}) => (type === 'ScalingActive' || type === 'AbleToScale') && status === 'False')
    return {
        name: object.metadata.name, min: minReplicas, max: maxReplicas, ...desiredReplicas ? {wanted: desiredReplicas} : {},
        targets: metrics.filter(isOurs).map(({resource}: Metric) => {
            const current: number | undefined = currentMetrics?.find((each: Metric) => each.type === 'Resource' && each.resource?.name === resource!.name)?.resource?.current?.averageUtilization
            return {of: resource!.name as Measured, target: resource!.target!.averageUtilization ?? 0, ...current === undefined ? {} : {current}}
        }),
        others: metrics.filter((metric: Metric) => !isOurs(metric)).length,
        //Switched off by zero replicas is no trouble
        ...broken && broken.reason !== 'ScalingDisabled' ? {trouble: {reason: broken.reason ?? '', message: broken.message ?? ''}} : {}
    }
}

const metric = (name: Measured, share: number): Metric => ({type: 'Resource', resource: {name, target: {type: 'Utilization', averageUtilization: share}}})

/**
 * A new one, with the name of the workload
 */
export function newScaler({namespace, kind, name}: Target, {min, max, cpu, memory}: ScalerDraft): KubeObject {
    return {
        apiVersion: 'autoscaling/v2', kind: 'HorizontalPodAutoscaler', metadata: {name, namespace},
        spec: {scaleTargetRef: {apiVersion: 'apps/v1', kind, name}, minReplicas: min, maxReplicas: max, metrics: [...cpu ? [metric('cpu', cpu)] : [], ...memory ? [metric('memory', memory)] : []]}
    }
}

/**
 * What to change of one that is there. What it goes by beside the two shares stays
 */
export function scalerPatch(object: KubeObject, {min, max, cpu, memory}: ScalerDraft): PatchOperation[] {
    const wanted: Record<Measured, number | undefined> = {cpu, memory}
    const before: Metric[] = metricsOf(object)
    const kept: Metric[] = before.flatMap((each: Metric) => {
        if (!isOurs(each)) return [each]
        const name = each.resource!.name as Measured
        const share: number | undefined = wanted[name]
        delete wanted[name]
        return share ? [{...each, resource: {...each.resource, target: {...each.resource!.target, averageUtilization: share}}}] : []
    })
    const next: Metric[] = [...kept, ...(['cpu', 'memory'] as const).flatMap((name: Measured) => wanted[name] ? [metric(name, wanted[name])] : [])]
    return [...put(object, ['spec', 'minReplicas'], min), ...put(object, ['spec', 'maxReplicas'], max), ...put(object, ['spec', 'metrics'], next)]
}

/**
 * The containers that request nothing of a measure: without that there is no share of it, and the autoscaler does nothing
 */
export function withoutRequest(template: KubeObject, of: Measured): string[] {
    return ((template.spec?.containers ?? []) as { name: string, resources?: { requests?: Record<string, string>, limits?: Record<string, string> } }[])
        //Without a request the limit counts as one
        .filter(({resources}) => !resources?.requests?.[of] && !resources?.limits?.[of]).map(({name}) => name)
}
