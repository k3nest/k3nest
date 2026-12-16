import {Component, type ILogger} from 'lakutata'
import {Inject} from 'lakutata/decorator/di'
import {type ChildProcess, spawn} from 'node:child_process'
import {writeFile} from 'node:fs/promises'
import {dnsmasqArguments, dnsmasqHosts, dnsmasqHostsFile} from '../lib/machine.js'
import {follow} from '../lib/process.js'
import type {ClusterSpec} from './ClusterSpec.js'
import type {NodeRegistry} from './NodeRegistry.js'

/**
 * The DHCP and DNS server of the internal network. The nodes lose their names and their way to the internet without it, so
 * it is started again when it ends
 */
export class Dnsmasq extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Inject('spec')
    protected readonly spec: ClusterSpec

    @Inject('registry')
    protected readonly registry: NodeRegistry

    #process: ChildProcess | undefined

    #restart: NodeJS.Timeout | undefined

    #unfollow: (() => void) | undefined

    #stopped: boolean = false

    /**
     * Start it. The bridge must exist
     */
    public async start(): Promise<void> {
        const logFile: string = `${this.spec.logDirectory}/dnsmasq.log`
        await writeFile(logFile, '')
        await this.writeHosts()
        this.#unfollow = follow(logFile, (line: string): void => {
            //The queries stay in the file
            if (/DHCP(DISCOVER|OFFER|REQUEST|ACK|NAK)/.test(line)) this.log.info('[dnsmasq] %s', line.replace(/^[^\]]*\]: /, ''))
        })
        this.launch()
        this.log.info('dnsmasq started, log: %s', logFile)
    }

    /**
     * Make it know the nodes of now. The leases that were given stay
     */
    public async update(): Promise<void> {
        await this.writeHosts()
        this.#process?.kill('SIGHUP')
    }

    /**
     * Start it anew: the bridge has another address. It starts again by itself
     */
    public renew(): void {
        this.#renewing = true
        this.#process?.kill()
    }

    #renewing: boolean = false

    protected async writeHosts(): Promise<void> {
        await writeFile(dnsmasqHostsFile(this.spec), dnsmasqHosts(this.spec, this.registry.vms))
    }

    protected launch(): void {
        let failure: string = ''
        this.#process = spawn('dnsmasq', dnsmasqArguments(this.spec), {stdio: ['ignore', 'ignore', 'pipe'], detached: true})
        this.#process.stderr!.on('data', (data: Buffer): void => void (failure = data.toString().trim()))
        this.#process.on('error', (error: Error): void => void (failure = error.message))
        this.#process.on('close', (code: number | null, signal: NodeJS.Signals | null): void => {
            if (this.#stopped) return
            if (this.#renewing) {
                this.#renewing = false
                return this.launch()
            }
            this.log.error('dnsmasq ended (%s), starting it again: %s', signal ?? code, failure || 'see its log')
            this.#restart = setTimeout((): void => this.launch(), 1000)
        })
    }

    protected async destroy(): Promise<void> {
        this.#stopped = true
        clearTimeout(this.#restart)
        this.#process?.kill()
        this.#unfollow?.()
    }
}
