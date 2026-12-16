import {Component, DTO, type ILogger} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import {type ChildProcess, spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {existsSync} from 'node:fs'
import {mkdir, readFile, writeFile} from 'node:fs/promises'
import path from 'node:path'
import {get} from 'node:https'
import {HELM, NEEDED, neededBy, OF_K3S} from 'shared/helm'
import type {HelmAct, HelmChart, HelmChartDetail, HelmCode, HelmRelease, HelmReleaseDetail, HelmRepository, HelmRevision, HelmRun} from 'shared/helm'
import {HelmException} from '../exceptions/HelmException.js'
import {
    aboutArguments, beforeArguments, bundledIn, type BundledFile, bundledValues, causeOf, chartPartArguments, chartsIn, type HelmAccess, helmEnvironment, type HelmOrder, type HelmPlaces, type HelmTarget, historyIn, indexFileOf, installArguments, listArguments, repositoriesFileOf, releasesIn, repositoriesIn, repositoryArguments,
    rollbackArguments, saidBy, searchArguments, uninstallArguments, upgradeArguments, withOffered
} from '../lib/helm.js'
import {writeDurably} from '../lib/durableFile.js'
import type {Person} from '../lib/kube/headers.js'
import type {ApiPass} from './ClusterApi.js'
import type {Shutdown} from './Shutdown.js'

/**
 * Where helm gets the way to the API from
 */
export interface PassGiver {
    /**
     * What another program needs to ask the API for a person
     */
    pass(person: Person): ApiPass
}

/**
 * The most that is kept of what helm says. The index of a large repository has some megabytes
 */
const MOST_OUTPUT: number = 48 * 1024 * 1024

const KEPT_RUNS: number = 20

const isBundled = (chart: string): boolean => chart.startsWith(`${OF_K3S}/`)

/**
 * How long helm may take to end when it is asked to, in milliseconds. It writes down that a release has failed
 */
const PATIENCE: number = 8000

/**
 * Who has a question. One whose asker has left needs no answer
 */
export interface Asker extends Person {
    signal?: AbortSignal
}

interface Running {
    input?: string
    access?: HelmAccess
    /**
     * Ends helm: only for what changes nothing
     */
    signal?: AbortSignal
    /**
     * In milliseconds
     */
    timeout: number
}

/**
 * Runs helm, for a person and with the rights of that person: helm gets a pass of the gateway and the name to act for, never the
 * kubeconfig. What changes something is done one after the other, as an order that goes on when whoever gave it has left.
 *
 * The values of a release are never written down here: what was asked for and what helm said is only in memory, and only for who may
 * manage Helm
 */
export class Helm extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Inject('clusterApi')
    protected readonly api: PassGiver

    @Inject('shutdown')
    protected readonly shutdown: Pick<Shutdown, 'stopping' | 'register'>

    /**
     * Where the repositories are written down and the charts are kept
     */
    @Configurable(DTO.String().required())
    protected readonly directory: string

    @Configurable(DTO.String())
    protected readonly program: string = '/usr/local/bin/helm'

    /**
     * How long a question may take, in milliseconds. On software emulation the API is slow
     */
    @Configurable(DTO.Number().integer().min(1))
    protected readonly answerTimeout: number = 60000

    /**
     * How long it may take to read an index or a chart
     */
    @Configurable(DTO.Number().integer().min(1))
    protected readonly fetchTimeout: number = 180000

    /**
     * The repositories a cluster begins with (OFFERED in the container), added once after the start: one that is removed does not
     * come back
     */
    @Configurable(DTO.Array(DTO.Object({name: DTO.String().pattern(HELM.repository).required(), url: DTO.String().pattern(HELM.url).required()})))
    protected readonly offers: readonly HelmRepository[] = []

    readonly #children: Set<ChildProcess> = new Set()

    #offering: Promise<void> = Promise.resolve()

    #runs: HelmRun[] = []

    protected async init(): Promise<void> {
        this.shutdown.register('helm', async (): Promise<boolean> => {
            const open: ChildProcess[] = [...this.#children]
            await Promise.all(open.map((child: ChildProcess): Promise<void> => this.end(child)))
            return true
        })
    }

    /**
     * The repositories offered are written down at once, which needs no internet; their indexes are read after, one by one
     */
    protected async launched(): Promise<void> {
        this.#offering = this.offer().catch((error: Error): void => {
            if (!this.shutdown.stopping) this.log.warn('Helm: the repositories could not be offered: %s', error.message)
        })
    }

    /**
     * Resolves once the repositories offered are written down and their indexes were read, or could not be
     */
    public get offering(): Promise<void> {
        return this.#offering
    }

    protected async offer(): Promise<void> {
        const record: string = path.join(this.directory, 'offered.json')
        const file: string = repositoriesFileOf(this.directory)
        //Unreadable, it is as if nothing was offered: what is there already is left alone all the same
        const before: string[] = await readFile(record, 'utf8').then((text: string): string[] => {
            try {
                const names: unknown = JSON.parse(text)
                return Array.isArray(names) ? names.filter((name: unknown): name is string => typeof name === 'string') : []
            } catch {
                return []
            }
        }, (): string[] => [])
        const text: string | undefined = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException): undefined => {
            if (error.code === 'ENOENT') return undefined
            throw error
        })
        const {text: next, added, offered} = withOffered(text, this.offers, before)
        await mkdir(path.dirname(file), {recursive: true, mode: 0o700})
        if (next !== undefined) await writeDurably(file, next)
        if (offered.length !== before.length) await writeDurably(record, JSON.stringify(offered))
        for (const name of added) this.log.info('Helm: the repository %s was added', name)
        //Also those whose index could not be read the last time, when there was no internet
        for (const {name} of await this.repositories()) {
            if (existsSync(indexFileOf(this.directory, name)) || this.shutdown.stopping) continue
            await this.helm(repositoryArguments.update(name), {timeout: this.fetchTimeout}, 'E_HELM_REPOSITORY').then(
                (): void => this.log.info('Helm: the index of the repository %s was read', name),
                (error: Error): void => {
                    if (!this.shutdown.stopping) this.log.warn('Helm: the index of the repository %s could not be read, it is tried again at the next start: %s', name, error instanceof HelmException ? String(error.params.said ?? error.message) : error.message)
                }
            )
        }
    }

    protected async destroy(): Promise<void> {
        await Promise.all([...this.#children].map((child: ChildProcess): Promise<void> => this.end(child)))
    }

    /**
     * The last changes, the newest first
     */
    public get runs(): HelmRun[] {
        return [...this.#runs]
    }

    public async releases(person: Asker, namespace?: string): Promise<HelmRelease[]> {
        return releasesIn(await this.ask(listArguments(namespace), person))
    }

    public async release(person: Asker, target: HelmTarget): Promise<HelmReleaseDetail> {
        const [history, status] = await Promise.all([this.ask(aboutArguments('history', target), person), this.ask(aboutArguments('status', target), person)])
        const revisions: HelmRevision[] = historyIn(history)
        if (!revisions.length) throw new HelmException('E_HELM_UNKNOWN')
        //What else is in the status, its values among it, goes no further than this
        const {info} = JSON.parse(status) as { info?: { notes?: string } }
        const {description: _description, ...newest} = revisions[0]
        return {release: {name: target.release, namespace: target.namespace, ...newest}, history: revisions, ...(info?.notes ? {notes: info.notes} : {})}
    }

    /**
     * The values somebody has given to a release, or what became of it. Both may hold passwords: whoever calls this has written down
     * before who asks
     */
    public async about(person: Asker, what: 'values' | 'manifest', target: HelmTarget, revision?: number): Promise<string> {
        const text: string = await this.ask(aboutArguments(what, target, revision), person)
        //Without any, helm says null
        return what === 'values' && text.trim() === 'null' ? '' : text
    }

    public async repositories(): Promise<HelmRepository[]> {
        const listed: HelmRepository[] = await this.helm(repositoryArguments.list(), {timeout: this.answerTimeout}).then(repositoriesIn, (error: unknown): HelmRepository[] => {
            if (error instanceof HelmException && /no repositories/.test(String(error.params.said))) return []
            throw error
        })
        return listed.map((one: HelmRepository): HelmRepository => ({...one, indexed: existsSync(indexFileOf(this.directory, one.name))}))
    }

    /**
     * Add a repository. Its index is read at once: one that cannot be read is not added
     * @param name
     * @param url
     * @param credentials kept by helm below the storage
     */
    public async addRepository(name: string, url: string, credentials?: { user: string, password: string }): Promise<void> {
        if (name === OF_K3S || (await this.repositories()).some((one: HelmRepository): boolean => one.name === name)) throw new HelmException('E_HELM_EXISTS')
        await this.helm(repositoryArguments.add(name, url, credentials?.user), {timeout: this.fetchTimeout, ...(credentials ? {input: credentials.password} : {})}, 'E_HELM_REPOSITORY')
    }

    public async removeRepository(name: string): Promise<void> {
        await this.helm(repositoryArguments.remove(name), {timeout: this.answerTimeout}, 'E_HELM_REPOSITORY')
    }

    public async updateRepositories(): Promise<void> {
        await this.helm(repositoryArguments.update(), {timeout: this.fetchTimeout}, 'E_HELM_REPOSITORY')
    }

    /**
     * Those of the repositories, and those of k3s before them
     */
    public async charts(person: Asker): Promise<HelmChart[]> {
        //Those of the repositories are there also without them
        const bundled: HelmChart[] = (await this.bundled(person).catch((): HelmChart[] => [])).filter(({name}: HelmChart): boolean => !Object.values(NEEDED).some(({chart}): boolean => name === `${OF_K3S}/${chart}`))
        if (!(await this.repositories()).length) return bundled
        return [...bundled, ...chartsIn(await this.helm(searchArguments(), {timeout: this.answerTimeout, signal: person.signal}, 'E_HELM_REPOSITORY'))]
    }

    public async versions(person: Asker, chart: string): Promise<HelmChart[]> {
        if (isBundled(chart)) return (await this.bundled(person)).filter(({name}: HelmChart): boolean => name === chart)
        return chartsIn(await this.helm(searchArguments(chart), {timeout: this.answerTimeout, signal: person.signal}, 'E_HELM_REPOSITORY')).filter(({name}: HelmChart): boolean => name === chart)
    }

    public async chart(person: Asker, reference: string, version?: string): Promise<HelmChartDetail> {
        const chart: string | BundledFile = await this.resolved(person, reference)
        //One after the other: the first fetches it, the second finds it
        const values: string = await this.helm(chartPartArguments('values', chart, version), {timeout: this.fetchTimeout, signal: person.signal}, 'E_HELM_REPOSITORY')
        const readme: string = await this.helm(chartPartArguments('readme', chart, version), {timeout: this.fetchTimeout, signal: person.signal}, 'E_HELM_REPOSITORY')
        return {values: values, readme: readme}
    }

    /**
     * The charts that k3s has on its server
     */
    protected async bundled(person: Person): Promise<HelmChart[]> {
        return bundledIn((await this.fetched(person, '/static/charts/')).toString('utf8')).map(({name, version}): HelmChart => ({name: `${OF_K3S}/${name}`, version: version}))
    }

    /**
     * A chart as helm finds it: one of k3s is fetched from the server first, which needs no internet
     */
    protected async resolved(person: Person, reference: string): Promise<string | BundledFile> {
        if (!isBundled(reference)) return reference
        const wanted: string = reference.slice(OF_K3S.length + 1)
        const found = bundledIn((await this.fetched(person, '/static/charts/')).toString('utf8')).find(({name}): boolean => name === wanted)
        if (!found) throw new HelmException('E_HELM_REPOSITORY')
        const directory: string = `${this.directory}/${OF_K3S}`
        const file: string = `${directory}/${found.name}-${found.version}.tgz`
        await mkdir(directory, {recursive: true, mode: 0o700})
        await writeFile(file, await this.fetched(person, found.path))
        const values: string | undefined = bundledValues(found.name, await this.helm(chartPartArguments('chart', {file: file}), {timeout: this.answerTimeout}, 'E_HELM_REPOSITORY'))
        if (!values) return {file: file}
        await writeFile(`${file}.yaml`, values)
        return {file: file, values: `${file}.yaml`}
    }

    /**
     * Something the API server gives to everybody
     */
    protected fetched(person: Person, path: string): Promise<Buffer> {
        const {server, authority, serverName} = this.api.pass(person)
        return new Promise((resolve: (content: Buffer) => void, reject: (error: Error) => void): void => {
            const request = get(`${server}${path}`, {...authority ? {ca: authority} : {}, ...serverName ? {servername: serverName} : {}, timeout: this.answerTimeout}, (response): void => {
                if (response.statusCode !== 200) {
                    response.resume()
                    return reject(new HelmException('E_HELM_REPOSITORY', `${path}: ${response.statusCode}`))
                }
                const parts: Buffer[] = []
                let size: number = 0
                response.on('data', (part: Buffer): void => {
                    size += part.length
                    if (size > MOST_OUTPUT) response.destroy(new HelmException('E_HELM_REPOSITORY'))
                    else parts.push(part)
                }).on('end', (): void => resolve(Buffer.concat(parts))).on('error', reject)
            })
            request.on('timeout', (): void => void request.destroy(new HelmException('E_HELM_TIMEOUT'))).on('error', (error: Error): void => reject(error instanceof HelmException ? error : new HelmException('E_HELM_REPOSITORY', error.message)))
        })
    }

    /**
     * What would become of an installation or an upgrade: the API has tried it, and nothing has changed
     * @returns the manifests, without what is in Secrets
     */
    public async attempt(person: Asker, act: 'install' | 'upgrade', order: HelmOrder, values: string): Promise<{ manifest: string, notes: string }> {
        const trial: HelmOrder = {...order, chart: await this.resolved(person, String(order.chart)), trial: true}
        const output: string = await this.ask(act === 'install' ? installArguments(trial) : upgradeArguments(trial), person, values, this.fetchTimeout)
        const {manifest = '', info} = JSON.parse(output) as { manifest?: string, info?: { notes?: string } }
        return {manifest: manifest, notes: info?.notes ?? ''}
    }

    public install(person: Person, order: HelmOrder, values: string): HelmRun {
        return this.change(person, 'install', order, (chart: string | BundledFile): string[] => installArguments({...order, chart: chart}), values)
    }

    public upgrade(person: Person, order: HelmOrder, values: string): HelmRun {
        return this.change(person, 'upgrade', order, (chart: string | BundledFile): string[] => upgradeArguments({...order, chart: chart}), values)
    }

    public rollback(person: Person, order: HelmTarget & { revision: number, timeout: number, force?: boolean }): HelmRun {
        return this.change(person, 'rollback', order, (): string[] => rollbackArguments(order))
    }

    public uninstall(person: Person, order: HelmTarget & { timeout: number }): HelmRun {
        return this.change(person, 'uninstall', order, (): string[] => uninstallArguments(order))
    }

    /**
     * Resolves once a change is over
     */
    public async over(id: string): Promise<HelmRun> {
        await this.#over.get(id)
        return this.#runs.find((run: HelmRun): boolean => run.id === id)!
    }

    readonly #over: Map<string, Promise<void>> = new Map()

    /**
     * Begin to change something. It goes on by itself: what became of it is in the runs, and in the history of the release
     */
    protected change(person: Person, act: HelmAct, order: HelmTarget & Partial<HelmOrder> & { timeout: number }, args: (chart: string | BundledFile) => string[], input?: string): HelmRun {
        if (this.shutdown.stopping) throw new HelmException('E_HELM_STOPPED')
        if (this.#runs.some(({state}: HelmRun): boolean => state === 'running')) throw new HelmException('E_HELM_BUSY')
        //Refused here when the API does not answer, not later
        const access: HelmAccess = this.accessOf(person)
        const run: HelmRun = {
            id: randomUUID(), act: act, release: order.release, namespace: order.namespace, by: person.user.replace(/^k3nest:/, ''), state: 'running', began: new Date().toISOString(),
            ...(typeof order.chart === 'string' ? {chart: order.chart} : {}), ...(order.version ? {version: order.version} : {})
        }
        this.#runs = [run, ...this.#runs].slice(0, KEPT_RUNS)
        const set = (change: Partial<HelmRun>): void => {
            this.#runs = this.#runs.map((one: HelmRun): HelmRun => one.id === run.id ? {...one, ...change, ended: new Date().toISOString()} : one)
        }
        //Helm counts its own time anew for each hook
        const most: number = order.timeout * 60000 * 3 + 60000
        const work = async (): Promise<void> => {
            const chart: string = typeof order.chart === 'string' ? order.chart : ''
            const needed: { chart: string } | undefined = neededBy(chart)
            if (needed) {
                const {file} = await this.resolved(person, needed.chart) as BundledFile
                await this.helm(beforeArguments(needed.chart.slice(OF_K3S.length + 1), file, order), {timeout: most, access: access})
            }
            await this.helm(args(await this.resolved(person, chart)), {timeout: most, access: access, ...(input === undefined ? {} : {input: input})})
        }
        const running: Promise<void> = work().then(
            (): void => set({state: 'succeeded'}),
            (error: unknown): void => {
                const refused: HelmException = error instanceof HelmException ? error : new HelmException('E_HELM_FAILED')
                if (!(error instanceof HelmException)) this.log.error(error as Error, 'helm could not be run: %s', (error as Error).message)
                set({state: 'failed', code: refused.errno, ...(refused.params.said ? {raw: String(refused.params.said)} : {})})
            }
        ).finally((): void => {
            this.log.info('Helm: %s of %s in %s: %s', act, order.release, order.namespace, this.#runs.find(({id}: HelmRun): boolean => id === run.id)?.code ?? 'done')
            this.#over.delete(run.id)
        })
        this.#over.set(run.id, running)
        return run
    }

    protected accessOf(person: Person): HelmAccess {
        const {server, token, authority, serverName} = this.api.pass(person)
        return {server: server, token: token, user: person.user, groups: person.groups, ...authority ? {authority: authority} : {}, ...serverName ? {serverName: serverName} : {}}
    }

    protected ask(args: string[], person: Asker, input?: string, timeout: number = this.answerTimeout): Promise<string> {
        return this.helm(args, {timeout: timeout, access: this.accessOf(person), signal: person.signal, ...(input === undefined ? {} : {input: input})})
    }

    /**
     * Run helm to its end
     * @param args
     * @param running
     * @param usual what a failure is that says nothing else
     * @returns what it wrote
     * @throws HelmException
     */
    protected async helm(args: string[], {input, access, signal, timeout}: Running, usual: HelmCode = 'E_HELM_FAILED'): Promise<string> {
        const places: HelmPlaces = {directory: this.directory, authority: `${this.directory}/cluster.crt`}
        await mkdir(this.directory, {recursive: true, mode: 0o700})
        if (access?.authority) await writeFile(places.authority, access.authority)
        if (signal?.aborted) throw new HelmException('E_HELM_STOPPED')
        const child: ChildProcess = spawn(this.program, args, {env: helmEnvironment(places, access, process.env), cwd: this.directory, stdio: ['pipe', 'pipe', 'pipe'], detached: true})
        this.#children.add(child)
        const texts: { out: Buffer[], err: Buffer[] } = {out: [], err: []}
        let size: number = 0
        let reason: HelmCode | undefined
        const stop = (code: HelmCode): void => {
            reason ??= code
            void this.end(child)
        }
        for (const [stream, into] of [[child.stdout!, texts.out], [child.stderr!, texts.err]] as const) stream.on('data', (chunk: Buffer): void => {
            size += chunk.length
            if (size > MOST_OUTPUT) stop('E_HELM_FAILED')
            else into.push(chunk)
        })
        const timer: NodeJS.Timeout = setTimeout((): void => stop('E_HELM_TIMEOUT'), timeout)
        const left = (): void => stop('E_HELM_STOPPED')
        signal?.addEventListener('abort', left)
        //helm may end before it has read all of it
        child.stdin!.on('error', (): void => undefined)
        child.stdin!.end(input ?? '')
        try {
            const status: number | null = await new Promise((resolve: (status: number | null) => void, reject: (error: Error) => void): void => {
                child.on('error', reject)
                child.on('close', resolve)
            })
            if (status === 0 && !reason) return Buffer.concat(texts.out).toString('utf8')
            if (this.shutdown.stopping) throw new HelmException('E_HELM_STOPPED')
            const said: string = saidBy(Buffer.concat(texts.err).toString('utf8'))
            //Ended from outside: by somebody, or for want of memory
            const cause: HelmCode = reason ?? (status === null ? 'E_HELM_STOPPED' : causeOf(said))
            throw new HelmException(cause === 'E_HELM_FAILED' ? usual : cause, said)
        } finally {
            clearTimeout(timer)
            signal?.removeEventListener('abort', left)
            this.#children.delete(child)
        }
    }

    /**
     * Ask helm to end, and make it end
     */
    protected async end(child: ChildProcess): Promise<void> {
        if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return
        child.kill('SIGTERM')
        await new Promise<void>((resolve: () => void): void => {
            const timer: NodeJS.Timeout = setTimeout((): void => void child.kill('SIGKILL'), PATIENCE)
            child.once('close', (): void => {
                clearTimeout(timer)
                resolve()
            })
        })
    }
}
