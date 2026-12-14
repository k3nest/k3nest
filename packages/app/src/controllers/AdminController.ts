import {Controller} from 'lakutata/com/entrypoint'
import {ServiceAction} from 'lakutata/decorator/ctrl'
import {Inject} from 'lakutata/decorator/di'
import type {Accounts} from '../components/Accounts.js'
import type {Audit} from '../components/Audit.js'
import type {Certificates} from '../components/Certificates.js'
import type {SignIn} from '../components/SignIn.js'
import {RefusedException} from '../exceptions/RefusedException.js'
import type {Front} from '../web/Front.js'

/**
 * A one-time link, as the k3nest command prints it
 */
export interface AdminLink {
    url: string
    expiresAt: string
    /**
     * Whether the address in it is only right on the machine itself
     */
    local: boolean
    /**
     * The SHA-256 fingerprints of what k3nest shows to the browser
     */
    certificate?: string
    authority?: string
}

/**
 * The actions of the control channel for the accounts of the UI. Whoever can run the k3nest command in the container has
 * everything already: the kubeconfig and the keys of the nodes are there
 */
export class AdminController extends Controller {
    @Inject('signIn')
    protected readonly signIn: SignIn

    @Inject('accounts')
    protected readonly accounts: Accounts

    @Inject('audit')
    protected readonly audit: Audit

    @Inject('certificates')
    protected readonly certificates: Certificates

    @Inject('front')
    protected readonly front: Front

    /**
     * Make a link that opens the UI once, within 15 minutes. The secret stands after the #, which a browser does not send: it
     * is in no log of a proxy
     */
    @ServiceAction({cmd: 'admin.link'})
    public async link(): Promise<AdminLink> {
        if (!this.front.listening) throw new RefusedException('The management UI is closed, see the log of the container')
        const {secret, expiresAt} = this.signIn.createLink()
        return {
            url: this.front.url(`/enter/#${secret}`),
            expiresAt: expiresAt,
            local: this.certificates.hostname === 'localhost',
            certificate: this.certificates.server?.fingerprint256,
            authority: this.certificates.authority?.fingerprint256
        }
    }

    /**
     * Take the copy of the accounts, in the place of a damaged or missing file
     */
    @ServiceAction({cmd: 'admin.restoreAccounts'})
    public async restoreAccounts(): Promise<string> {
        const {madeAt, damaged} = await this.accounts.restore()
        this.audit.record({action: 'accounts.restore', result: 'done', by: 'command'})
        return [
            `The accounts are restored as they were at ${madeAt}. Passwords and roles that were changed later are the former ones again.`,
            ...(damaged ? [`The damaged file is kept: ${damaged}`] : [])
        ].join('\n')
    }
}
