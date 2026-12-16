import {Controller} from 'lakutata/com/entrypoint'
import {GET, Prefix, PUT} from 'lakutata/decorator/ctrl'
import {Inject} from 'lakutata/decorator/di'
import type {LanNetwork} from 'shared/lan'
import type {Audit} from '../components/Audit.js'
import type {LanAddresses} from '../components/LanAddresses.js'
import {LanAddressDTO} from '../dtos/LanDTOs.js'
import {requires} from '../web/access.js'
import {CurrentSession} from '../web/CurrentSession.js'

/**
 * The addresses of the virtual machines in the local network
 */
@Prefix({route: '/api'})
export class LanController extends Controller {
    @Inject('lanAddresses')
    protected readonly addresses: LanAddresses

    @Inject('audit')
    protected readonly audit: Audit

    @Inject(CurrentSession)
    protected readonly current: CurrentSession

    @GET('/lan', requires('settings.view'))
    public async networks(): Promise<LanNetwork[]> {
        return this.addresses.networks()
    }

    @PUT('/nodes/:name/lan', LanAddressDTO, requires('settings.network'))
    public async set({name, address}: LanAddressDTO): Promise<{ address: string | null }> {
        await this.addresses.set(name, address)
        this.audit.record({action: 'node.lan', result: 'done', session: this.current.session, target: name, params: {address: address ?? ''}})
        return {address: address ?? null}
    }
}
