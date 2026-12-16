import {Controller} from 'lakutata/com/entrypoint'
import {GET, Prefix, PUT} from 'lakutata/decorator/ctrl'
import {Inject} from 'lakutata/decorator/di'
import type {Brand} from 'shared/brand'
import type {Audit} from '../components/Audit.js'
import type {Branding} from '../components/Branding.js'
import {BrandDTO} from '../dtos/BrandDTO.js'
import {requires} from '../web/access.js'
import {CurrentSession} from '../web/CurrentSession.js'

/**
 * The name and the mark of this k3nest. Anybody gets them, as they stand on the sign-in page
 */
@Prefix({route: '/api'})
export class BrandController extends Controller {
    @Inject('branding')
    protected readonly branding: Branding

    @Inject('audit')
    protected readonly audit: Audit

    @Inject(CurrentSession)
    protected readonly current: CurrentSession

    @GET('/brand', requires('public'))
    public async show(): Promise<Brand> {
        return this.branding.brand
    }

    @PUT('/brand', BrandDTO, requires('settings.brand'))
    public async change({name, logo}: BrandDTO): Promise<Brand> {
        const brand: Brand = await this.branding.set({name: name, logo: logo})
        this.audit.record({action: 'brand.change', result: 'done', session: this.current.session, target: brand.name, params: {logo: brand.logo ? 'own' : 'none'}})
        return brand
    }
}
