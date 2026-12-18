import {Controller} from 'lakutata/com/entrypoint'
import {GET, Prefix} from 'lakutata/decorator/ctrl'
import {Inject} from 'lakutata/decorator/di'
import type {UsageHistory as History} from 'shared/usage'
import type {UsageHistory} from '../components/UsageHistory.js'
import {PodUsageDTO, UsageSinceDTO} from '../dtos/UsageDTOs.js'
import {requires} from '../web/access.js'

/**
 * What pods and nodes have used over the last hours. Who may see the pages may read their metrics anyway
 */
@Prefix({route: '/api/usage'})
export class UsageController extends Controller {
    @Inject('usageHistory')
    protected readonly history: UsageHistory

    @GET('/pods', PodUsageDTO, requires('cluster.view'))
    public async pods({namespace, pods, since}: PodUsageDTO): Promise<History> {
        return this.history.pods(namespace, pods?.split(',').filter(Boolean), since)
    }

    @GET('/nodes', UsageSinceDTO, requires('cluster.view'))
    public async nodes({since}: UsageSinceDTO): Promise<History> {
        return this.history.nodes(since)
    }
}
