import type {KubeObject} from 'shared/health'
import {DRIVERS, type Driver} from './drivers.ts'

/**
 * The drivers that take snapshots, by their provisioner
 */
export const snapshotDriverOf = (provisioner: string | undefined): Driver | undefined => DRIVERS.find((one: Driver) => one.provisioner === provisioner && one.snapshots)

/**
 * The VolumeSnapshotClass the page makes for a driver where there is none: snapshots go when they are deleted
 */
export function snapshotClassFor(driver: Driver): KubeObject {
    return {
        apiVersion: 'snapshot.storage.k8s.io/v1', kind: 'VolumeSnapshotClass', metadata: {name: `${driver.name}-snapshots`},
        driver: driver.provisioner, deletionPolicy: 'Delete', ...Object.keys(driver.snapshots ?? {}).length ? {parameters: driver.snapshots} : {}
    } as KubeObject
}

const two = (value: number): string => String(value).padStart(2, '0')

/**
 * The name a snapshot is proposed: its claim, and when it is taken
 */
export function snapshotName(claim: string, now: Date): string {
    const at: string = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}`
    return `${claim.slice(0, 63 - at.length - 1)}-${at}`
}

export function snapshotOf(namespace: string, name: string, claim: string, className: string): KubeObject {
    return {apiVersion: 'snapshot.storage.k8s.io/v1', kind: 'VolumeSnapshot', metadata: {name, namespace}, spec: {volumeSnapshotClassName: className, source: {persistentVolumeClaimName: claim}}} as KubeObject
}

/**
 * A new claim with the data of a snapshot. It is at least as large as the snapshot says
 */
export function restoredClaim(snapshot: KubeObject, name: string, storageClass: string, size: string, accessModes: readonly string[]): KubeObject {
    return {
        apiVersion: 'v1', kind: 'PersistentVolumeClaim', metadata: {name, namespace: snapshot.metadata.namespace},
        spec: {
            storageClassName: storageClass, accessModes: [...accessModes], resources: {requests: {storage: size}},
            dataSource: {apiGroup: 'snapshot.storage.k8s.io', kind: 'VolumeSnapshot', name: snapshot.metadata.name}
        }
    } as KubeObject
}

const NAME: RegExp = /^(?=.{1,63}$)[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/
const SIZE: RegExp = /^\d+(\.\d+)?(Ki|Mi|Gi|Ti|Pi|k|M|G|T|P)?$/

export const isName = (name: string): boolean => NAME.test(name.trim())

export const isSize = (size: string): boolean => SIZE.test(size.trim())
