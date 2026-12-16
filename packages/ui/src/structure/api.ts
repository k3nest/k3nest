import type {ClusterRanges, StructureChange, StructurePlan} from 'shared'

/**
 * Sets of changes of the structure of the cluster, where the supervisor has nodes
 */
export interface StructureApi {
    /**
     * What they would do, in order. Nothing is changed
     */
    plan(changes: StructureChange[], signal?: AbortSignal): Promise<StructurePlan>
    /**
     * @param plan the hash of the one that was shown
     * @param allow the losses that were accepted, by lossKey()
     * @param confirm what was typed, when something is lost
     */
    apply(changes: StructureChange[], plan: string, allow: string[], confirm: string | undefined): Promise<void>
    /**
     * The addresses of the cluster, which can be chosen as long as it has no node
     */
    ranges(signal?: AbortSignal): Promise<ClusterRanges>
    setRanges(ranges: Omit<ClusterRanges, 'machines'>): Promise<void>
}
