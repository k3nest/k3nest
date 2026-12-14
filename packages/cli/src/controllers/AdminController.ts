import {Controller, type HTTPServiceProxy} from 'lakutata/com/entrypoint'
import {CLIAction} from 'lakutata/decorator/ctrl'
import {Inject} from 'lakutata/decorator/di'
import {TIMEOUT} from './StatusController.js'

interface AdminLink {
    url: string
    expiresAt: string
    local: boolean
    certificate?: string
    authority?: string
}

/**
 * k3nest admin: the way into the management UI without a password. Who can run this in the container has everything already
 */
export class AdminController extends Controller {
    @Inject('supervisor')
    protected readonly supervisor: HTTPServiceProxy

    /**
     * k3nest admin link
     */
    @CLIAction('admin link', {description: 'Make a link that opens the management UI once: for the first administrator, a forgotten password and emergencies'})
    public async link(): Promise<string> {
        const {url, expiresAt, local, certificate, authority}: AdminLink = await this.supervisor.invoke({cmd: 'admin.link'}, TIMEOUT)
        const minutes: number = Math.round((Date.parse(expiresAt) - Date.now()) / 60000)
        return [
            url,
            '',
            `It works once, within ${minutes} minutes. A link made before no longer works.`,
            ...(local ? ['From another machine, put the name or the address of this host in the place of localhost, and the port you published.'] : []),
            ...(certificate ? ['', 'The browser may say that it does not know the certificate. It has to be this one (SHA-256):', certificate] : []),
            ...(authority ? ['The certificate authority that /ca.crt gives to your devices (SHA-256):', authority] : [])
        ].join('\n')
    }

    /**
     * k3nest admin restore-accounts
     */
    @CLIAction('admin restore-accounts', {description: 'Take the last copy of the accounts that could be read, in the place of a damaged file, which is kept'})
    public async restoreAccounts(): Promise<string> {
        return this.supervisor.invoke({cmd: 'admin.restoreAccounts'}, TIMEOUT)
    }
}
