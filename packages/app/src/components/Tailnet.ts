import {Component, DTO, type ILogger} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import {mkdir, readFile, rm} from 'node:fs/promises'
import path from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import type {Finding, Reason} from 'shared'
import {freeName, routerOf, tagOf, type TailnetExport, type TailnetSettings, type TailnetState, type TailnetTest, type TailnetView, type TailnetWish} from 'shared/tailnet'
import {ControlServerException} from '../exceptions/ControlServerException.js'
import {RefusedException, TailnetInUseException, TailnetJoinException, TailnetUnsetException} from '../exceptions/RefusedException.js'
import {writeDurably} from '../lib/durableFile.js'
import {overlaps} from '../lib/external.js'
import {type ApiKeyInfo, Headscale, type Member} from '../lib/headscale.js'
import {reasonOf} from '../lib/reasons.js'
import type {Relay} from '../lib/tailnet.js'

/**
 * Within this many days before the key of the API ends, the page warns
 */
const KEY_WARNING_DAYS: number = 14

/**
 * How long the keys last that are made here, in milliseconds: ten years
 */
export const KEY_LASTS: number = 3650 * 86400_000

/**
 * What the router in the container tells and does. Where the supervisor does not run the cluster there is none
 */
export interface Router {
    /**
     * Join with these settings, or come back with the membership kept in its state
     * @param fresh a new membership: what was there is left
     */
    join(settings: TailnetSettings, server: Headscale, fresh: boolean, signal: AbortSignal): Promise<RouterStatus>

    /**
     * Leave the network, and take the routes and the firewall rules away
     */
    leave(server: Headscale | undefined): Promise<void>

    /**
     * The external nodes, which are cut off without the network
     */
    members(): string[]

    /**
     * The ranges of this cluster, which nobody else in the network may have
     */
    ranges(): { machines: string, pods: string }

    /**
     * The node keys of the members that belong to this cluster
     */
    own(): ReadonlySet<string>

    /**
     * Whether the ranges can still be changed, and how they are: to some that are free beside these
     */
    movable(): boolean

    move(taken: readonly string[]): Promise<void>

    status(): RouterStatus | undefined
}

export interface RouterStatus {
    address?: string
    nodeKey: string
    online: boolean
    hostname: string
    advertised: string[]
    approved: string[]
    relays: Relay[]
}

/**
 * The network of the external nodes, as the person set it: a control server (headscale) of theirs and a key of its API,
 * which can do everything there. The key is kept in a file of its own that only root reads, goes to that server only, and
 * is never told: not to the pages, not to the log, not to the audit log
 */
export class Tailnet extends Component {
    @Inject('log')
    protected readonly log: ILogger

    /**
     * Where the settings, the key and the state of tailscaled are kept
     */
    @Configurable(DTO.String().required())
    protected readonly directory: string

    #settings: TailnetSettings | null = null

    #state: TailnetState = 'off'

    #failure: Reason | undefined

    #version: string | undefined

    #keyExpires: string | undefined

    #router: Router | undefined

    #work: Promise<void> = Promise.resolve()

    #abort: AbortController = new AbortController()

    #again: NodeJS.Timeout | undefined

    /**
     * How long to wait before joining again after a failure, in milliseconds
     */
    @Configurable(DTO.Number().integer().min(1))
    protected readonly retryInterval: number = 60000

    protected async init(): Promise<void> {
        await mkdir(this.directory, {recursive: true, mode: 0o700})
        this.#settings = await readFile(this.settingsFile, 'utf8').then((text: string): TailnetSettings | null => {
            const {url, name, authority} = JSON.parse(text) as Partial<TailnetSettings>
            return typeof url === 'string' && typeof name === 'string' ? {url: url, name: name, ...authority ? {authority: authority} : {}} : null
        }, (): null => null)
    }

    protected async destroy(): Promise<void> {
        this.#abort.abort()
        clearTimeout(this.#again)
    }

    protected get settingsFile(): string {
        return path.join(this.directory, 'settings.json')
    }

    protected get keyFile(): string {
        return path.join(this.directory, 'api-key')
    }

    /**
     * The certificate the members have to trust, for tailscaled in the container
     */
    public get authorityFile(): string {
        return path.join(this.directory, 'control.crt')
    }

    /**
     * Where tailscaled keeps who it is in the network
     */
    public get stateFile(): string {
        return path.join(this.directory, 'tailscaled.state')
    }

    public get settings(): TailnetSettings | null {
        return this.#settings
    }

    /**
     * The router of the container makes itself known
     * @param router
     */
    public attach(router: Router): void {
        this.#router = router
    }

    /**
     * Join again with the settings there are: at each start of the supervisor, once the network of the container is there
     */
    public resume(): void {
        if (!this.#settings || !this.#router) return
        this.enqueue(false)
    }

    /**
     * The control server with the key that is kept
     */
    public async server(): Promise<Headscale> {
        if (!this.#settings) throw new TailnetUnsetException('The network of the external nodes is not set')
        return new Headscale(this.#settings.url, await this.key(), this.#settings.authority)
    }

    public view(): TailnetView {
        const status: RouterStatus | undefined = this.#router?.status()
        const relays: Relay[] = status?.relays ?? []
        return {
            settings: this.#settings,
            state: this.#state,
            ...(this.#failure ? {failure: this.#failure} : {}),
            router: this.#settings ? {
                hostname: status?.hostname || routerOf(this.#settings.name),
                online: !!status?.online,
                ...(status?.address ? {address: status.address} : {})
            } : null,
            routes: {advertised: status?.advertised ?? [], approved: status?.approved ?? []},
            relays: relays,
            server: this.#settings ? (this.#version ? {version: this.#version} : {}) : null,
            ...(this.#keyExpires ? {keyExpires: this.#keyExpires} : {}),
            nodes: this.#router?.members() ?? [],
            ready: this.#state === 'on' && !!this.#router,
            routing: !!this.#router
        }
    }

    /**
     * What the settings would give, changing nothing anywhere
     * @param settings
     * @param key the key of the API; the one that is kept when none is given
     * @param signal
     */
    public async test(settings: TailnetWish, key: string | undefined, signal: AbortSignal): Promise<TailnetTest> {
        const {findings, usable}: TailnetTest = await this.examine(settings, key, signal)
        return {findings: findings, usable: usable}
    }

    /**
     * The same, with the name it would have there, once that is known
     */
    protected async examine(settings: TailnetWish, key: string | undefined, signal: AbortSignal): Promise<TailnetTest & { name?: string }> {
        const findings: Finding[] = []
        const given: string | undefined = settings.name ?? (this.#settings?.url === settings.url ? this.#settings.name : undefined)
        //The key that is kept goes only to the server it was given for
        const known: string | undefined = key ?? (this.#settings?.url === settings.url ? await this.key().catch((): undefined => undefined) : undefined)
        if (!this.#router) findings.push({code: 'TAILNET_NO_ROUTER', level: 'blocker', group: 'network'})
        const members: string[] = this.#router?.members() ?? []
        //Whatever makes the container leave and join again would cut them off
        if (members.length && this.#settings && (this.#settings.url !== settings.url || this.#settings.name !== given || !isSame(this.#settings.authority, settings.authority))) findings.push({code: 'TAILNET_IN_USE', level: 'blocker', group: 'network', params: {nodes: members.join(', ')}})
        if (!known) findings.push({code: 'TAILNET_KEY_MISSING', level: 'blocker', group: 'network'})
        const server: Headscale = new Headscale(settings.url, known ?? '', settings.authority)
        try {
            const version: string = await server.version(signal)
            findings.push({code: 'TAILNET_SERVER', level: 'ok', group: 'network', params: {url: settings.url, version: version || '?'}})
        } catch (error) {
            findings.push({code: 'TAILNET_SERVER_UNREACHABLE', level: 'blocker', group: 'network', params: {url: settings.url}, raw: detailOf(error)})
            return finished(findings)
        }
        if (!known) return finished(findings)
        try {
            const keys = await server.apiKeys(signal)
            const expires: string | undefined = keys.find(({prefix}): boolean => !!prefix && known.startsWith(prefix.replace(/\*+$/, '').replace(/-+$/, '')))?.expiration
            const days: number | undefined = expires ? Math.floor((Date.parse(expires) - Date.now()) / 86400_000) : undefined
            findings.push(days !== undefined && days < KEY_WARNING_DAYS
                ? {code: 'TAILNET_KEY_ENDING', level: 'warning', group: 'network', params: {days: Math.max(days, 0), date: expires!.slice(0, 10)}}
                : {code: 'TAILNET_KEY_VALID', level: 'ok', group: 'network', params: {date: expires?.slice(0, 10) ?? ''}})
        } catch (error) {
            const refused: boolean = error instanceof ControlServerException && (error.status === 401 || error.status === 403)
            findings.push({code: refused ? 'TAILNET_KEY_REFUSED' : 'TAILNET_API_FAILED', level: 'blocker', group: 'network', raw: detailOf(error)})
            return finished(findings)
        }
        let others: Member[]
        try {
            others = await server.members(signal)
        } catch (error) {
            findings.push({code: 'TAILNET_API_FAILED', level: 'blocker', group: 'network', raw: detailOf(error)})
            return finished(findings)
        }
        const clash: string[] = this.clashing(others)
        const mine: string | undefined = this.#router?.status()?.nodeKey
        others = others.filter(({nodeKey}: Member): boolean => nodeKey !== mine)
        const name: string = given ?? freeName(new Set(others.flatMap(({name: called, givenName, tags}: Member): string[] => [called, givenName, ...tags])))
        const tag: string = tagOf(name)
        try {
            const policy: string | null = await server.policy(signal)
            if (policy === null) findings.push({code: 'TAILNET_POLICY_NONE', level: 'note', group: 'network'})
            else if (!policy.includes(`"${tag}"`)) findings.push({code: 'TAILNET_POLICY_TAG', level: 'warning', group: 'network', params: {tag: tag}})
            else findings.push({code: 'TAILNET_POLICY_THERE', level: 'note', group: 'network', params: {tag: tag}})
        } catch (error) {
            findings.push({code: 'TAILNET_POLICY_UNKNOWN', level: 'note', group: 'network', raw: detailOf(error)})
        }
        if (clash.length) findings.push({code: this.#router?.movable() ? 'TAILNET_RANGE_MOVES' : 'TAILNET_RANGE_TAKEN', level: this.#router?.movable() ? 'note' : 'blocker', group: 'network', params: {ranges: clash.join(', ')}})
        const hostname: string = routerOf(name)
        if (others.some((member: Member): boolean => member.name === hostname || member.givenName === hostname)) findings.push({code: 'TAILNET_NAME_TAKEN', level: 'warning', group: 'network', params: {name: hostname}})
        return {...finished(findings), name: name}
    }

    /**
     * Take settings: they are tested again first, then kept, and the container joins in the background
     * @param wish
     * @param key the key of the API; the one that is kept when none is given
     * @param signal
     * @param vouch called after the test, before anything is changed: throws when who asked may not any more
     */
    public async set(wish: TailnetWish, key: string | undefined, signal: AbortSignal, vouch: () => void = (): void => undefined): Promise<TailnetView> {
        const {usable, findings, name} = await this.examine(wish, key, signal)
        if (!usable || !name) throw new RefusedException('The settings cannot be used: {problems}', {problems: findings.filter(({level}: Finding): boolean => level === 'blocker').map(({code}: Finding): string => code).join(', ')})
        vouch()
        const settings: TailnetSettings = {...wish, name: name}
        const before: TailnetSettings | null = this.#settings
        const changed: boolean = !before || before.url !== settings.url || before.name !== settings.name || !isSame(before.authority, settings.authority)
        if (changed && before) await this.leaveNow()
        if (findings.some(({code}: Finding): boolean => code === 'TAILNET_RANGE_MOVES')) {
            const members: Member[] = await new Headscale(settings.url, key ?? await this.key(), settings.authority).members(signal)
            await this.#router!.move(this.takenBy(members))
        }
        if (key) await writeDurably(this.keyFile, key)
        if (settings.authority) await writeDurably(this.authorityFile, settings.authority)
        await writeDurably(this.settingsFile, `${JSON.stringify(settings)}\n`)
        this.#settings = settings
        this.log.info('The network of the external nodes: %s as %s', settings.url, tagOf(settings.name))
        this.enqueue(changed || this.#state !== 'on')
        return this.view()
    }

    /**
     * The ranges of the others in the network, also of those that are off
     */
    protected takenBy(members: readonly Member[]): string[] {
        const own: ReadonlySet<string> = this.#router?.own() ?? new Set()
        return [...new Set(members.filter(({nodeKey}: Member): boolean => !own.has(nodeKey)).flatMap(({availableRoutes, approvedRoutes}: Member): string[] => [...availableRoutes, ...approvedRoutes]))].filter((range: string): boolean => /^\d+\.\d+\.\d+\.\d+\/([1-9]|[12]\d|3[0-2])$/.test(range))
    }

    /**
     * Those of them that this cluster uses too: the network would not know whom to send to
     */
    protected clashing(members: readonly Member[]): string[] {
        if (!this.#router) return []
        const {machines, pods} = this.#router.ranges()
        return this.takenBy(members).filter((range: string): boolean => overlaps(range, machines) || overlaps(range, pods))
    }

    /**
     * Wait until the container is in the network, or why it is not
     * @param signal
     */
    public async joined(signal: AbortSignal): Promise<void> {
        while (this.#state === 'joining') await sleep(500, undefined, {signal: signal})
        if (this.#state !== 'on') throw new TailnetJoinException('The container did not join: {reason}', {reason: this.#failure?.raw ?? this.#failure?.code ?? this.#state})
    }

    /**
     * What connects another k3nest to this network, with a key of its own
     * @param signal
     */
    public async export(signal: AbortSignal): Promise<TailnetExport> {
        const server: Headscale = await this.server()
        const {url, authority} = this.#settings!
        return {headscale: url, ...authority ? {certificate: authority} : {}, key: await server.makeApiKey(new Date(Date.now() + KEY_LASTS), signal)}
    }

    /**
     * Try to join again after a failure, with the settings there are
     */
    public retry(): TailnetView {
        if (!this.#settings) throw new TailnetUnsetException('The network of the external nodes is not set')
        this.enqueue(this.#state === 'failed')
        return this.view()
    }

    /**
     * Leave the network and forget the settings and the key
     */
    public async forget(): Promise<TailnetView> {
        const members: string[] = this.#router?.members() ?? []
        if (members.length) throw new TailnetInUseException('These external nodes are in the network: {nodes}. Remove them first', {nodes: members.join(', ')})
        await this.leaveNow()
        await rm(this.settingsFile, {force: true})
        await rm(this.keyFile, {force: true})
        await rm(this.authorityFile, {force: true})
        this.#settings = null
        this.#version = undefined
        this.#keyExpires = undefined
        this.log.warn('The network of the external nodes was given up')
        return this.view()
    }

    protected async key(): Promise<string> {
        return (await readFile(this.keyFile, 'utf8')).trim()
    }

    /**
     * Join once the work before is over: one change at a time
     * @param fresh
     */
    protected enqueue(fresh: boolean): void {
        clearTimeout(this.#again)
        this.#state = 'joining'
        this.#failure = undefined
        this.#work = this.#work.then((): Promise<void> => this.joinNow(fresh))
    }

    protected async joinNow(fresh: boolean): Promise<void> {
        const settings: TailnetSettings | null = this.#settings
        if (!settings || !this.#router) return
        const signal: AbortSignal = this.#abort.signal
        try {
            const server: Headscale = await this.server()
            this.#version = await server.version(signal).catch((): string | undefined => this.#version)
            const status: RouterStatus = await this.#router.join(settings, server, fresh, signal)
            if (settings !== this.#settings) return
            this.#state = 'on'
            this.log.info('The container is in the network of the external nodes: %s, routes %s', status.address ?? '?', status.advertised.join(', '))
            await this.readKeyExpiry(server, signal)
        } catch (error) {
            if (signal.aborted || settings !== this.#settings) return
            this.#state = 'failed'
            this.#failure = reasonOf(error)
            this.log.error('The container cannot join the network of the external nodes: %s', (error as Error).message)
            //A control server that does not answer may come back: joining again destroys nothing. Tailscale's relays stay a
            //matter for whoever runs the control server
            if (this.#failure.code !== 'E_OFFICIAL_RELAYS') {
                clearTimeout(this.#again)
                this.#again = setTimeout((): void => {
                    if (this.#state === 'failed' && settings === this.#settings) this.enqueue(false)
                }, this.retryInterval)
            }
        }
    }

    protected async readKeyExpiry(server: Headscale, signal: AbortSignal): Promise<void> {
        const key: string = await this.key()
        const keys: ApiKeyInfo[] = await server.apiKeys(signal).catch((): ApiKeyInfo[] => [])
        this.#keyExpires = keys.find(({prefix}): boolean => !!prefix && key.startsWith(prefix.replace(/\*+$/, '').replace(/-+$/, '')))?.expiration
    }

    protected async leaveNow(): Promise<void> {
        const work: Promise<void> = this.#work.then(async (): Promise<void> => {
            const server: Headscale | undefined = this.#settings ? await this.server().catch((): undefined => undefined) : undefined
            await this.#router?.leave(server)
        })
        this.#work = work.catch((): void => undefined)
        await work
        this.#state = 'off'
        this.#failure = undefined
    }
}

/**
 * Whether two certificates are the same: one that was typed may end with another line than one that was made
 */
const isSame = (one: string | undefined, other: string | undefined): boolean => one?.trim() === other?.trim()

function detailOf(error: unknown): string {
    return error instanceof ControlServerException ? error.detail || error.message : (error as Error).message
}

function finished(findings: Finding[]): TailnetTest {
    return {findings: findings, usable: !findings.some(({level}: Finding): boolean => level === 'blocker')}
}
