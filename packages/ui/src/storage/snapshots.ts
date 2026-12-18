import {quantityOf, type KubeObject, type Mark} from 'shared/health'
import {classOfClaim, isBound, isLeaving, provisionerOf, sizesOf, type Refusal} from './claims.ts'
import {DRIVERS, isDefaultStorageClass, LOCAL_PATH, type Driver} from './drivers.ts'

/**
 * The VolumeSnapshotClass the page makes for a driver where there is none: snapshots go when they are deleted
 */
export function snapshotClassFor(driver: Driver): KubeObject {
    return {
        apiVersion: 'snapshot.storage.k8s.io/v1', kind: 'VolumeSnapshotClass', metadata: {name: `${driver.name}-snapshots`},
        driver: driver.provisioner, deletionPolicy: 'Delete', ...Object.keys(driver.snapshots ?? {}).length ? {parameters: driver.snapshots} : {}
    } as KubeObject
}

/**
 * What the cluster has for snapshots
 */
export interface Grounds {
    storageClasses: readonly KubeObject[]
    /**
     * Nothing: the add-on is not there
     */
    snapshotClasses?: readonly KubeObject[]
    /**
     * Whether this person may make a class for snapshots
     */
    mayMakeClass: boolean
}

const USUAL: string = 'snapshot.storage.kubernetes.io/is-default-class'

/**
 * How a snapshot of a claim can be taken, or why not. Any driver will do that has a class for snapshots, whether the add-ons know it
 * or not
 * @returns the class to use, and the one that has to be made first
 */
export function snapshotWay(claim: KubeObject, {storageClasses, snapshotClasses, mayMakeClass}: Grounds): { className: string, make?: KubeObject } | Refusal {
    const provisioner: string | undefined = provisionerOf(claim, storageClasses)
    if (isLeaving(claim)) return {not: 'leaving'}
    if (!provisioner) return {not: 'noClass'}
    const known: Driver | undefined = DRIVERS.find((one: Driver) => one.provisioner === provisioner)
    if (provisioner === LOCAL_PATH || known && !known.snapshots) return {not: 'driver'}
    if (!snapshotClasses) return {not: 'absent'}
    if (!isBound(claim)) return {not: 'unbound'}
    const fitting: KubeObject[] = snapshotClasses.filter(({driver}: KubeObject) => driver === provisioner)
    const existing: KubeObject | undefined = fitting.find(({metadata}: KubeObject) => metadata.annotations?.[USUAL] === 'true') ?? fitting[0]
    if (existing) return {className: existing.metadata.name}
    if (!known) return {not: 'unknown'}
    if (!mayMakeClass) return {not: 'administrator'}
    const make: KubeObject = snapshotClassFor(known)
    return {className: make.metadata.name, make}
}

/**
 * The claim a snapshot was taken of. Nothing: it was not made of a claim here, but brought in by its content, as tools for backups do
 */
export const sourceOf = ({spec}: KubeObject): string => String((spec?.source as { persistentVolumeClaimName?: string } | undefined)?.persistentVolumeClaimName ?? '')

interface SnapshotStatus {
    readyToUse?: boolean
    restoreSize?: string
    error?: { message?: string }
}

export type SnapshotState = 'ready' | 'failed' | 'going' | 'leaving'

export const MARK_OF: Readonly<Record<SnapshotState, Mark>> = {ready: 'ok', failed: 'failed', going: 'progress', leaving: 'idle'}

/**
 * How a snapshot stands. Its driver may go on after it has failed once, so one that is ready is ready, until it is being deleted
 */
export function stateOf(snapshot: KubeObject): { state: SnapshotState, message?: string } {
    const {readyToUse, error} = (snapshot.status ?? {}) as SnapshotStatus
    if (isLeaving(snapshot)) return {state: 'leaving'}
    return readyToUse ? {state: 'ready'} : error ? {state: 'failed', ...error.message ? {message: error.message} : {}} : {state: 'going'}
}

export const restoreSizeOf = ({status}: KubeObject): string | undefined => ((status ?? {}) as SnapshotStatus).restoreSize

/**
 * The snapshots of a claim, the youngest first
 */
export const snapshotsOf = (claim: string, all: readonly KubeObject[]): KubeObject[] => youngest(all.filter((one: KubeObject) => sourceOf(one) === claim))

/**
 * Those whose claim is gone, or that never had one: no page of a claim has them
 */
export function orphansOf(all: readonly KubeObject[], claims: readonly KubeObject[]): KubeObject[] {
    const there: ReadonlySet<string> = new Set(claims.map(({metadata}: KubeObject) => metadata.name))
    return youngest(all.filter((one: KubeObject) => !there.has(sourceOf(one))))
}

export const youngest = (all: readonly KubeObject[]): KubeObject[] => all.toSorted((one: KubeObject, other: KubeObject) => (other.metadata.creationTimestamp ?? '').localeCompare(one.metadata.creationTimestamp ?? '') || one.metadata.name.localeCompare(other.metadata.name))

/**
 * What a claim made of a snapshot has to be like, and what is proposed for it
 */
export interface Restoration {
    source: string
    /**
     * The storage classes of the driver that has the snapshot. None: nobody can restore it
     */
    classes: string[]
    storageClass: string
    modes: string[]
    /**
     * Where it is not the usual one, which is a file system
     */
    volumeMode?: string
    /**
     * GiB
     */
    size: number
    least: number
    /**
     * Its driver takes this size only, as the snapshot says it
     */
    exact?: string
}

/**
 * Whole ones, that hold it all
 */
const gibibytes = (size: string | undefined): number => Math.max(1, Math.ceil((quantityOf(size) ?? 0) / 1024 ** 3))

/**
 * The driver is that of the class of the snapshot, so it is known when the claim is gone. A claim of that name that is of another driver is
 * not the one it was taken of
 */
export function restorationOf(snapshot: KubeObject, {storageClasses, snapshotClasses = []}: Pick<Grounds, 'storageClasses' | 'snapshotClasses'>, claims: readonly KubeObject[]): Restoration {
    const source: string = sourceOf(snapshot)
    const found: KubeObject | undefined = claims.find(({metadata}: KubeObject) => metadata.name === source)
    const its: KubeObject | undefined = snapshotClasses.find(({metadata}: KubeObject) => metadata.name === snapshot.spec?.volumeSnapshotClassName)
    const driver: string | undefined = its ? String(its.driver) : found && provisionerOf(found, storageClasses)
    const claim: KubeObject | undefined = found && provisionerOf(found, storageClasses) === driver ? found : undefined
    const fitting: KubeObject[] = storageClasses.filter(({provisioner}: KubeObject) => provisioner === driver)
    const classes: string[] = fitting.map(({metadata}: KubeObject) => metadata.name)
    const wanted: string = claim ? classOfClaim(claim) : ''
    const restoreSize: string | undefined = restoreSizeOf(snapshot)
    const least: number = gibibytes(restoreSize)
    return {
        source, classes, least,
        storageClass: classes.includes(wanted) ? wanted : fitting.find(isDefaultStorageClass)?.metadata.name ?? classes[0] ?? '',
        modes: (claim?.spec?.accessModes as string[] | undefined) ?? ['ReadWriteOnce'], ...claim?.spec?.volumeMode === 'Block' ? {volumeMode: 'Block'} : {},
        //As large as the original, where that holds the snapshot: NFS says the size of its archive, not of the volume
        size: Math.max(least, gibibytes(claim && sizesOf(claim).asked)),
        ...restoreSize && DRIVERS.some((one: Driver) => one.provisioner === driver && one.exact) ? {exact: restoreSize} : {}
    }
}

const two = (value: number): string => String(value).padStart(2, '0')

/**
 * The name a snapshot is proposed: its claim, and when it is taken
 */
export function snapshotName(claim: string, now: Date): string {
    const at: string = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}`
    return `${claim.slice(0, 63 - at.length - 1)}-${at}`
}

/**
 * The name a restored claim is proposed: that of the one that is gone, as the workloads ask for it by that name. Otherwise one that nobody has
 */
export function restoredName(source: string, claims: readonly KubeObject[]): string {
    const there: ReadonlySet<string> = new Set(claims.map(({metadata}: KubeObject) => metadata.name))
    if (!there.has(source)) return source
    const first: string = `${source.slice(0, 50)}-restored`
    for (let i: number = 1; ; i++) {
        const name: string = i === 1 ? first : `${first}-${i}`
        if (!there.has(name)) return name
    }
}

export function snapshotOf(namespace: string, name: string, claim: string, className: string): KubeObject {
    return {apiVersion: 'snapshot.storage.k8s.io/v1', kind: 'VolumeSnapshot', metadata: {name, namespace}, spec: {volumeSnapshotClassName: className, source: {persistentVolumeClaimName: claim}}} as KubeObject
}

/**
 * A new claim with the data of a snapshot
 */
export function restoredClaim(snapshot: KubeObject, name: string, storageClass: string, size: string, modes: readonly string[], volumeMode?: string): KubeObject {
    return {
        apiVersion: 'v1', kind: 'PersistentVolumeClaim', metadata: {name, namespace: snapshot.metadata.namespace},
        spec: {
            storageClassName: storageClass, accessModes: [...modes], ...volumeMode ? {volumeMode} : {}, resources: {requests: {storage: size}},
            dataSource: {apiGroup: 'snapshot.storage.k8s.io', kind: 'VolumeSnapshot', name: snapshot.metadata.name}
        }
    } as KubeObject
}

const NAME: RegExp = /^(?=.{1,63}$)[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/

export const isName = (name: string): boolean => NAME.test(name.trim())
