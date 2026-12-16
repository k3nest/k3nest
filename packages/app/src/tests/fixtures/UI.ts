import {Application, type ApplicationOptions, type Component} from 'lakutata'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import type {Role} from 'shared'
import type {UserView} from 'shared/access'
import type {Accounts} from '../../components/Accounts.js'
import type {Certificates} from '../../components/Certificates.js'
import {config, type SupervisorOptions} from '../../config/Config.js'
import type {Front} from '../../web/Front.js'
import {Browser, PASSWORD} from './Browser.js'

export function newStorage(): string {
    return mkdtempSync(path.join(tmpdir(), 'k3n-'))
}

/**
 * The supervisor without a cluster, in this process, on free ports, in a storage of its own. lakutata has one application in
 * a process and cannot launch a second one: see SupervisorProcess
 */
export class UI {

    protected constructor(public readonly app: Application, public readonly storage: string, public readonly port: number, protected readonly secure: boolean) {
    }

    /**
     * @param options
     * @param components changes their options
     */
    public static async launch(options: SupervisorOptions = {}, components: Record<string, object> = {}): Promise<UI> {
        const storage: string = options.storage ?? newStorage()
        const supervisor: ApplicationOptions = config({port: 0, controlPort: 0, controlTokenFile: `${storage}/run/control.token`, storage: storage, run: `${storage}/run`, cluster: false, ...options})
        for (const [name, changes] of Object.entries(components)) Object.assign((supervisor.components as Record<string, object>)[name], changes)
        const app: Application = await new Promise<Application>((resolve: (app: Application) => void, reject: (error: Error) => void): void => {
            Application
                .run(supervisor)
                .onLaunched((launched: Application): void => resolve(launched))
                .onFatalException((error: Error): void => reject(error))
        })
        return new UI(app, storage, (await app.getObject<Front>('front')).port ?? 0, (await app.getObject<Certificates>('certificates')).enabled)
    }

    public object<T extends Component>(name: string): Promise<T> {
        return this.app.getObject<T>(name)
    }

    public browser(): Browser {
        return new Browser(this.port, this.secure)
    }

    /**
     * A browser of an administrator, called alice
     */
    public async administrator(): Promise<Browser> {
        return this.person('alice', 'administrator')
    }

    /**
     * Give somebody another role
     */
    public async setRole(username: string, role: Role, namespaces: string[] = []): Promise<void> {
        const accounts: Accounts = await this.object<Accounts>('accounts')
        await accounts.setAccess((await accounts.users()).find(({name}: UserView): boolean => name === username)!.id, {role: role, namespaces: namespaces})
    }

    /**
     * A browser of somebody with a role, signed in with the password
     * @param username
     * @param role
     */
    public async person(username: string, role: Role): Promise<Browser> {
        await (await this.object<Accounts>('accounts')).create(username, PASSWORD, role, {mustChangePassword: false})
        const browser: Browser = this.browser()
        const {status, text} = await browser.enter('/api/session', {username: username, password: PASSWORD})
        if (status !== 200) throw new Error(text)
        return browser
    }

    public async stop(): Promise<void> {
        await this.app.dispose()
        rmSync(this.storage, {recursive: true, force: true})
    }
}
