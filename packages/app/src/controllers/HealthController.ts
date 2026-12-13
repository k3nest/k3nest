import {Controller} from 'lakutata/com/entrypoint'
import {GET} from 'lakutata/decorator/ctrl'

export class HealthController extends Controller {

    /**
     * GET /health: the supervisor answers. It says nothing of the cluster, whose failures must not restart the container
     */
    @GET('/health')
    public async health(): Promise<{ status: string }> {
        return {status: 'ok'}
    }
}
