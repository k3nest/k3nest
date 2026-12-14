import {Controller} from 'lakutata/com/entrypoint'
import {GET} from 'lakutata/decorator/ctrl'
import {requires} from '../web/access.js'

export class HealthController extends Controller {

    /**
     * GET /health: the supervisor answers. It says nothing of the cluster, whose failures must not restart the container
     */
    @GET('/health', requires('public'))
    public async health(): Promise<{ status: string }> {
        return {status: 'ok'}
    }
}
