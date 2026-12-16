import type {K3sSource} from 'shared/releases'

/**
 * Where the files of k3s are downloaded from
 */
export interface ReleasesApi {
    source(signal?: AbortSignal): Promise<K3sSource>
    setSource(source: K3sSource): Promise<K3sSource>
}
