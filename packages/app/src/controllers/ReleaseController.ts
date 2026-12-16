import {InvalidValueException} from 'lakutata'
import {Controller} from 'lakutata/com/entrypoint'
import {GET, Prefix, PUT} from 'lakutata/decorator/ctrl'
import {Inject} from 'lakutata/decorator/di'
import type {K3sSource} from 'shared/releases'
import type {Audit} from '../components/Audit.js'
import type {K3sReleases} from '../components/K3sReleases.js'
import {K3sSourceDTO} from '../dtos/ReleaseDTOs.js'
import {requires} from '../web/access.js'
import {CurrentSession} from '../web/CurrentSession.js'

/**
 * Where the files of k3s come from. They run as root on every node, so choosing it is for administrators, with their password
 */
@Prefix({route: '/api'})
export class ReleaseController extends Controller {
    @Inject('k3sReleases')
    protected readonly releases: K3sReleases

    @Inject('audit')
    protected readonly audit: Audit

    @Inject(CurrentSession)
    protected readonly current: CurrentSession

    @GET('/k3s/source', requires('settings.view'))
    public async source(): Promise<K3sSource> {
        return this.releases.source()
    }

    @PUT('/k3s/source', K3sSourceDTO, requires('settings.network'))
    public async choose({from, url}: K3sSourceDTO): Promise<K3sSource> {
        if (from === 'custom' && !url) throw new InvalidValueException('A source of one\'s own needs an address')
        const source: K3sSource = from === 'custom' ? {from: from, url: url!} : {from: from}
        await this.releases.setSource(source)
        this.audit.record({action: 'k3s.source', result: 'done', session: this.current.session, target: url && from === 'custom' ? url : from})
        return source
    }
}
