import {Controller, type HTTPContext} from 'lakutata/com/entrypoint'
import {DELETE, GET, POST, PUT, Prefix} from 'lakutata/decorator/ctrl'
import {Inject} from 'lakutata/decorator/di'
import type {Permission} from 'shared/access'
import type {TailnetTest, TailnetView} from 'shared/tailnet'
import type {Audit} from '../components/Audit.js'
import type {Tailnet} from '../components/Tailnet.js'
import {TailnetSettingsDTO} from '../dtos/TailnetDTOs.js'
import {requires} from '../web/access.js'
import {CurrentSession} from '../web/CurrentSession.js'
import type {Guard} from '../web/Guard.js'
import {Slots} from '../web/Slots.js'

/**
 * Tests ask the control server of the person three or four questions: a few at a time
 */
const TESTS: Slots = new Slots('tailnet tests', {person: 1, all: 3, reserved: 1})

const NEVER: AbortSignal = new AbortController().signal

/**
 * The network of the external nodes. The key of its API comes in here and never goes out
 */
@Prefix({route: '/api'})
export class TailnetController extends Controller {
    @Inject('tailnet')
    protected readonly tailnet: Tailnet

    @Inject('guard')
    protected readonly guard: Guard

    @Inject('audit')
    protected readonly audit: Audit

    @Inject(CurrentSession)
    protected readonly current: CurrentSession

    @GET('/tailnet', requires('cluster.view'))
    public async view(): Promise<TailnetView> {
        return this.tailnet.view()
    }

    @POST('/tailnet/test', TailnetSettingsDTO, requires('settings.network'))
    public async test({url, name, key}: TailnetSettingsDTO): Promise<TailnetTest> {
        const done: () => void = TESTS.take(this.current.session)
        return this.tailnet.test({url, name}, key, this.signal ?? NEVER).finally(done)
    }

    @PUT('/tailnet', TailnetSettingsDTO, requires('settings.network'))
    public async set({url, name, key}: TailnetSettingsDTO): Promise<TailnetView> {
        const done: () => void = TESTS.take(this.current.session)
        try {
            const view: TailnetView = await this.tailnet.set({url, name}, key, this.signal ?? NEVER, (): void => this.vouch('settings.network'))
            this.audit.record({action: 'tailnet.set', result: 'done', session: this.current.session, target: url, params: {name: name, key: key ? 'new' : 'kept'}})
            return view
        } finally {
            done()
        }
    }

    @POST('/tailnet/retry', requires('settings.network'))
    public async retry(): Promise<TailnetView> {
        const view: TailnetView = this.tailnet.retry()
        this.audit.record({action: 'tailnet.retry', result: 'done', session: this.current.session, target: view.settings?.url ?? ''})
        return view
    }

    @DELETE('/tailnet', requires('settings.network'))
    public async forget(): Promise<TailnetView> {
        const url: string = this.tailnet.settings?.url ?? ''
        this.vouch('settings.network')
        const view: TailnetView = await this.tailnet.forget()
        this.audit.record({action: 'tailnet.forget', result: 'done', session: this.current.session, target: url})
        return view
    }

    /**
     * See that the session has not ended, and that the person still may
     * @param permission
     */
    protected vouch(permission: Permission): void {
        this.guard.permit(this.current.session, permission, (this.context as HTTPContext).request)
    }
}
