import {Component, DTO, type ILogger} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import {type ChildProcess, spawn} from 'node:child_process'
import {existsSync} from 'node:fs'
import {mkdir, writeFile} from 'node:fs/promises'
import {setTimeout as sleep} from 'node:timers/promises'
import {stripVTControlCharacters} from 'node:util'
import {ARCHITECTURES, qemuArguments} from '../lib/machine.js'
import {follow, run} from '../lib/process.js'
import {qmp} from '../lib/qmp.js'
import type {BaseImages} from './BaseImages.js'
import type {ClusterSpec} from './ClusterSpec.js'
import type {Host} from './Host.js'
import type {Network} from './Network.js'
import type {Shutdown} from './Shutdown.js'

interface RunningNode {
    index: number
    process: ChildProcess
    /**
     * Settles when QEMU ends, with whether it ended by itself and without an error
     */
    ended: Promise<boolean>
}

export interface NodeStatus {
    name: string
    role: 'server' | 'agent'
    address: string
    running: boolean
}

/**
 * The virtual machines of the nodes: a QEMU process for each
 */
export class Nodes extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Inject('shutdown')
    protected readonly shutdown: Shutdown

    @Inject('spec')
    protected readonly spec: ClusterSpec

    @Inject('host')
    protected readonly host: Host

    @Inject('baseImages')
    protected readonly baseImages: BaseImages

    @Inject('network')
    protected readonly network: Network

    /**
     * How often the power button of a node that is still running is pressed again, in milliseconds
     */
    @Configurable(DTO.Number().integer().min(100))
    protected readonly powerDownInterval: number = 10000

    readonly #running: Map<number, RunningNode> = new Map()

    readonly #unfollow: (() => void)[] = []

    #poweringOff: boolean = false

    protected async destroy(): Promise<void> {
        for (const unfollow of this.#unfollow) unfollow()
    }

    public get status(): NodeStatus[] {
        return this.spec.indices.map((index: number): NodeStatus => ({
            name: this.spec.nodeName(index),
            role: index === 1 ? 'server' : 'agent',
            address: this.spec.nodeAddress(index),
            running: this.#running.has(index)
        }))
    }

    /**
     * Start a node, its disk created the first time. Its seed must be written
     * @param index
     */
    public async start(index: number): Promise<void> {
        const name: string = this.spec.nodeName(index)
        const serialLog: string = this.spec.serialLog(index)
        await this.prepareDisk(index)
        await this.network.createTap(index)
        await writeFile(serialLog, '')
        const child: ChildProcess = spawn(ARCHITECTURES[this.host.plan.architecture].qemu, qemuArguments(this.spec, this.host.plan, index), {
            stdio: ['ignore', 'ignore', 'pipe'],
            //In a session of its own: Ctrl+C in a terminal attached to the container must not reach QEMU, which would end
            //at once instead of letting the guest power off
            detached: true
        })
        child.stderr!.on('data', (data: Buffer): void => this.log.warn('%s: QEMU: %s', name, data.toString().trim()))
        this.#running.set(index, {
            index: index,
            process: child,
            ended: new Promise((resolve: (clean: boolean) => void): void => {
                child.on('error', (error: Error): void => this.log.error('%s: QEMU cannot be started: %s', name, error.message))
                child.on('close', (code: number | null, signal: NodeJS.Signals | null): void => {
                    this.#running.delete(index)
                    resolve(code === 0)
                    if (!this.#poweringOff) this.reportExit(name, signal ?? `exit code ${code}`)
                })
            })
        })
        this.#unfollow.push(follow(serialLog, (line: string): void => {
            //The firmware and the boot loader draw on the screen; the file keeps everything
            const text: string = stripVTControlCharacters(line).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').trimEnd()
            if (text) this.log.info('[%s] %s', name, text)
        }))
        this.log.info('%s started (pid %d): mac %s, address %s, serial log: %s', name, child.pid, this.spec.nodeMac(index), this.spec.nodeAddress(index), serialLog)
    }

    /**
     * Power every node off through ACPI, all at once, and kill those still running after the timeout
     * @returns whether every node powered off by itself
     */
    public async powerOff(): Promise<boolean> {
        this.#poweringOff = true
        const nodes: RunningNode[] = [...this.#running.values()]
        if (!nodes.length) return true
        this.log.info('Powering off %d node(s), in %d s at most', nodes.length, this.spec.shutdownTimeout)
        return (await Promise.all(nodes.map((node: RunningNode): Promise<boolean> => this.powerOffNode(node)))).every(Boolean)
    }

    protected async powerOffNode({index, process, ended}: RunningNode): Promise<boolean> {
        const name: string = this.spec.nodeName(index)
        const started: number = Date.now()
        const deadline: number = started + this.spec.shutdownTimeout * 1000
        //A guest still in its firmware or early boot ignores the power button: it is pressed until the guest goes
        for (let remaining: number = deadline - started; remaining > 0; remaining = deadline - Date.now()) {
            await qmp(`${this.spec.runDirectory}/${name}.qmp`, 'system_powerdown').catch((error: Error): void => {
                if (this.#running.has(index)) this.log.warn('%s: %s', name, error.message)
            })
            const clean: boolean | undefined = await Promise.race([ended, sleep(Math.min(this.powerDownInterval, remaining), undefined)])
            if (clean === undefined) continue
            const seconds: number = Math.round((Date.now() - started) / 1000)
            if (clean) this.log.info('%s powered off cleanly after %d s', name, seconds)
            else this.log.error('%s: QEMU ended with an error while powering off', name)
            return clean
        }
        this.log.error('%s did not power off in %d s: killed', name, this.spec.shutdownTimeout)
        process.kill('SIGKILL')
        await ended
        return false
    }

    /**
     * A node ended while nobody asked for it: a crash, or a guest that powered itself off. The others keep running, and the
     * supervisor ends with the last one
     * @param name
     * @param reason
     */
    protected reportExit(name: string, reason: string): void {
        this.log.error('%s ended without a stop request (%s); %d node(s) still running', name, reason, this.#running.size)
        this.shutdown.reportFailure(`${name} ended without a stop request (${reason})`)
        if (!this.#running.size) void this.shutdown.stop('every node has ended')
    }

    /**
     * Create what the node keeps in the storage: its disk, an overlay of the base image, and its UEFI variables
     * @param index
     */
    protected async prepareDisk(index: number): Promise<void> {
        const directory: string = this.spec.nodeDirectory(index)
        const disk: string = `${directory}/disk.qcow2`
        await mkdir(directory, {recursive: true})
        if (!existsSync(disk)) {
            await run('qemu-img', ['create', '-q', '-f', 'qcow2', '-F', 'qcow2', '-b', this.baseImages.file, disk, this.spec.nodeDisk])
            this.log.info('%s: disk created: %s', this.spec.nodeName(index), disk)
        }
        const variables: string = `${directory}/efivars.fd`
        const {firmware} = ARCHITECTURES[this.host.plan.architecture]
        //cp keeps the holes of the template: 64 MiB, nearly all of them empty
        if (firmware && !existsSync(variables)) await run('cp', ['--sparse=always', firmware.variables, variables])
    }
}
