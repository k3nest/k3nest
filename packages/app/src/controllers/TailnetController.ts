import {Controller, type HTTPContext, Result, type StatusResult} from 'lakutata/com/entrypoint'
import {DELETE, GET, POST, PUT, Prefix} from 'lakutata/decorator/ctrl'
import {Inject} from 'lakutata/decorator/di'
import type {Permission} from 'shared/access'
import type {Plan} from 'shared'
import type {HeadscaleOrder, TailnetExport, TailnetTest, TailnetView} from 'shared/tailnet'
import type {Audit} from '../components/Audit.js'
import type {HeadscaleHost} from '../components/HeadscaleHost.js'
import type {Tailnet} from '../components/Tailnet.js'
import {HeadscaleInstallDTO, HeadscaleOrderDTO, TailnetSettingsDTO} from '../dtos/TailnetDTOs.js'
import {requires} from '../web/access.js'
import {CurrentSession} from '../web/CurrentSession.js'
import type {Guard} from '../web/Guard.js'
import {Slots} from '../web/Slots.js'
import type {Session} from '../web/types.js'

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

    @Inject('headscaleHost')
    protected readonly headscaleHost: HeadscaleHost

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
    public async test({url, name, key, authority}: TailnetSettingsDTO): Promise<TailnetTest> {
        const done: () => void = TESTS.take(this.current.session)
        return this.tailnet.test({url: url, ...name ? {name: name} : {}, ...authority ? {authority: authority} : {}}, key, this.signal ?? NEVER).finally(done)
    }

    @PUT('/tailnet', TailnetSettingsDTO, requires('settings.network'))
    public async set({url, name, key, authority}: TailnetSettingsDTO): Promise<TailnetView> {
        const done: () => void = TESTS.take(this.current.session)
        try {
            const view: TailnetView = await this.tailnet.set({url: url, ...name ? {name: name} : {}, ...authority ? {authority: authority} : {}}, key, this.signal ?? NEVER, (): void => this.vouch('settings.network'))
            this.audit.record({action: 'tailnet.set', result: 'done', session: this.current.session, target: url, params: {name: view.settings!.name, key: key ? 'new' : 'kept'}})
            return view
        } finally {
            done()
        }
    }

    /**
     * What connects another k3nest to this network. The key in it is made for that, and shown this once: its entry is in the audit log
     * on the disk before
     */
    @POST('/tailnet/export', requires('settings.network'))
    public async export(): Promise<TailnetExport> {
        const made: TailnetExport = await this.tailnet.export(this.signal ?? NEVER)
        await this.audit.confirm({action: 'tailnet.export', result: 'done', session: this.current.session, target: made.headscale})
        return made
    }

    /**
     * What installing headscale on a host would do: it is entered with what was given, read and left as it was
     */
    @POST('/tailnet/host/plan', HeadscaleOrderDTO, requires('settings.network'))
    public async planHost(order: HeadscaleOrderDTO): Promise<Plan> {
        const done: () => void = TESTS.take(this.current.session)
        return this.headscaleHost.plan(orderOf(order), this.signal ?? NEVER).finally(done)
    }

    @POST('/tailnet/host', HeadscaleInstallDTO, requires('settings.network'))
    public async installHost({plan, ...given}: HeadscaleInstallDTO): Promise<StatusResult> {
        const session: Session = this.current.session
        const done: () => void = TESTS.take(session)
        const order: HeadscaleOrder = orderOf(given)
        const {id} = await this.headscaleHost.order(order, {by: {kind: 'user', name: session.identity.name}, plan: plan, vouch: (): void => this.vouch('settings.network')}, NEVER).finally(done)
        this.audit.record({action: 'headscale.install', result: 'done', session: session, target: order.host, operation: id, params: {user: order.user}})
        return Result.status(202, {operation: id})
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

/**
 * The order as the component takes it: only what was given
 */
function orderOf({host, port, hostKey, user, password, privateKey, passphrase}: HeadscaleOrder): HeadscaleOrder {
    return {
        host: host,
        port: port,
        hostKey: hostKey,
        user: user,
        ...password ? {password: password} : {},
        ...privateKey ? {privateKey: privateKey} : {},
        ...passphrase ? {passphrase: passphrase} : {}
    }
}
