import type {KubeObject} from 'shared/health'

/**
 * The claims for volumes whose data is gone, by what becomes of them
 */
export interface LostClaims {
    /**
     * An operator looks after them and has the same data on another node: without the claim it makes the instance again from there
     */
    renewed: KubeObject[]
    /**
     * They stay, and what uses them waits. A StatefulSet would start again with an empty volume: a database looks well then and has lost
     * everything, and where the first pod is always the primary, its replicas would copy the empty one. That is for a person to decide
     */
    kept: KubeObject[]
}

interface Owner {
    apiVersion?: string
    uid?: string
}

/**
 * Who looks after a claim, where that is a resource somebody has added: Kubernetes itself has no data to copy
 */
function operatorOf({metadata}: KubeObject): string | undefined {
    return (metadata.ownerReferences as Owner[] | undefined)?.find(({apiVersion = ''}: Owner): boolean => /^[^/]+\.[^/]+\//.test(apiVersion) && !/^([^/]+\.)?k8s\.io\//.test(apiVersion))?.uid
}

/**
 * Whether a claim has a volume. The name in a volume says little: it may have been left there by a former claim, or be kept for one that
 * got another volume meanwhile
 */
const has = ({metadata, spec}: KubeObject, volume: KubeObject): boolean => spec?.volumeName === volume.metadata.name && [undefined, metadata.uid].includes(volume.spec?.claimRef?.uid)

/**
 * @param claims all of the cluster
 * @param lost the volumes whose data is gone
 */
export function sortClaims(claims: readonly KubeObject[], lost: readonly KubeObject[]): LostClaims {
    const gone: KubeObject[] = claims.filter((claim: KubeObject): boolean => lost.some((volume: KubeObject): boolean => has(claim, volume)))
    const elsewhere: ReadonlySet<string | undefined> = new Set(claims.filter((claim: KubeObject): boolean => !gone.includes(claim) && claim.status?.phase === 'Bound' && !claim.metadata.deletionTimestamp).map(operatorOf))
    const renewed = (claim: KubeObject): boolean => !!operatorOf(claim) && elsewhere.has(operatorOf(claim))
    return {renewed: gone.filter(renewed), kept: gone.filter((claim: KubeObject): boolean => !renewed(claim))}
}
