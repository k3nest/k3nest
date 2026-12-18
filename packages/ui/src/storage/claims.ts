import {quantityOf, type KubeObject} from 'shared/health'
import {LOCAL_PATH} from './drivers.ts'

/**
 * Why something cannot be done with a claim, as the pages say it
 * noClass: it has no storage class that is there. fixed: its class does not let it grow. driver: its driver takes no snapshots.
 * absent: the add-on for snapshots is not there. unbound: it has no volume yet. leaving: it is being deleted. unknown: nothing in the cluster says how its driver takes
 * snapshots. administrator: somebody who may has to take the first one.
 * shared: its volume is not on the disk of one node. alone: there is no other node. moving: it is being moved already
 */
export type Barrier = 'noClass' | 'fixed' | 'driver' | 'absent' | 'unbound' | 'leaving' | 'unknown' | 'administrator' | 'shared' | 'alone' | 'moving'

export interface Refusal {
    not: Barrier
}

export const isRefused = (way: object): way is Refusal => 'not' in way

const named = (all: readonly KubeObject[], name: unknown): KubeObject | undefined => all.find(({metadata}: KubeObject) => metadata.name === name)

export const classOfClaim = (claim: KubeObject): string => String(claim.spec?.storageClassName ?? '')

/**
 * Who made the volume of a claim. Kubernetes writes it on the claim as well, so it is known when the class is gone
 */
export function provisionerOf(claim: KubeObject, classes: readonly KubeObject[]): string | undefined {
    const notes: Readonly<Record<string, string>> = claim.metadata.annotations ?? {}
    return named(classes, claim.spec?.storageClassName)?.provisioner as string | undefined ?? notes['volume.kubernetes.io/storage-provisioner'] ?? notes['volume.beta.kubernetes.io/storage-provisioner']
}

/**
 * Deleted, and only there for as long as something holds it: a pod that uses it, or what has to be cleared away first
 */
export const isLeaving = ({metadata}: KubeObject): boolean => !!metadata.deletionTimestamp

export const isBound = ({status}: KubeObject): boolean => status?.phase === 'Bound'

/**
 * What a claim asks for, and what it has: they differ while it grows
 */
export function sizesOf({spec, status}: KubeObject): { asked?: string, given?: string } {
    return {asked: (spec?.resources as { requests?: { storage?: string } } | undefined)?.requests?.storage, given: (status?.capacity as { storage?: string } | undefined)?.storage}
}

/**
 * Whether a claim can grow, and the least it can grow to, in GiB
 */
export function growthOf(claim: KubeObject, classes: readonly KubeObject[]): { least: number } | Refusal {
    if (isLeaving(claim)) return {not: 'leaving'}
    const its: KubeObject | undefined = named(classes, claim.spec?.storageClassName)
    if (!its) return {not: 'noClass'}
    if (its.allowVolumeExpansion !== true) return {not: 'fixed'}
    if (!isBound(claim)) return {not: 'unbound'}
    const {asked, given} = sizesOf(claim)
    return {least: Math.floor(Math.max(quantityOf(asked) ?? 0, quantityOf(given) ?? 0) / 1024 ** 3) + 1}
}

/**
 * @param claim
 * @param size GiB
 */
export function grownClaim(claim: KubeObject, size: number): KubeObject {
    const resources = claim.spec?.resources as { requests?: object } | undefined
    return {...claim, spec: {...claim.spec, resources: {...resources, requests: {...resources?.requests, storage: `${size}Gi`}}}} as KubeObject
}

/**
 * Whether the data of a claim can be moved to another node. What speaks against a certain node only the plan knows
 * @param claim
 * @param classes
 * @param others how many other nodes there are
 * @param moving whether that is being done
 */
export function moveOf(claim: KubeObject, classes: readonly KubeObject[], others: number, moving: boolean): Refusal | undefined {
    if (moving) return {not: 'moving'}
    if (isLeaving(claim)) return {not: 'leaving'}
    if (!isBound(claim)) return {not: 'unbound'}
    if (provisionerOf(claim, classes) !== LOCAL_PATH) return {not: 'shared'}
    return others ? undefined : {not: 'alone'}
}

/**
 * The node whose disk a volume is on, where it is on one only
 */
export function homeOf({spec}: KubeObject): string | undefined {
    const terms = spec?.nodeAffinity?.required?.nodeSelectorTerms as { matchExpressions?: { key: string, values?: string[] }[] }[] | undefined
    const values: string[] | undefined = terms?.length === 1 ? terms[0].matchExpressions?.find(({key}) => key === 'kubernetes.io/hostname')?.values : undefined
    return values?.length === 1 ? values[0] : undefined
}
