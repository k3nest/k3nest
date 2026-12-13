import {Application} from 'lakutata'
import {Controller} from 'lakutata/com/entrypoint'
import {ServiceAction} from 'lakutata/decorator/ctrl'
import {Inject} from 'lakutata/decorator/di'
import {VERSION} from '../lib/version.js'

export interface SupervisorStatus {
    version: string
    mode: string
    /**
     * Seconds since the supervisor started
     */
    uptime: number
}

/**
 * The actions of the control channel, called by the k3nest command, when the supervisor does not run the cluster
 */
export class StatusController extends Controller {
    @Inject(Application)
    protected readonly app: Application

    @ServiceAction({cmd: 'status'})
    public async status(): Promise<SupervisorStatus> {
        return {version: VERSION, mode: this.app.mode(), uptime: Math.round(process.uptime())}
    }
}
