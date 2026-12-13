import {Component, DTO, type ILogger} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import {type ChildProcess, spawn} from 'node:child_process'
import {existsSync} from 'node:fs'
import {type FileHandle, mkdir, open, readFile, rm, writeFile} from 'node:fs/promises'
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
    /**
     * Whether its end was asked for
     */
    stopping: boolean
}

export interface NodeStatus {
    index: number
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

    /**
     * Ends the mirroring of the serial log of each node
     */
    readonly #unfollow: Map<number, () => void> = new Map()

    protected async destroy(): Promise<void> {
        for (const unfollow of this.#unfollow.values()) unfollow()
    }

    public get status(): NodeStatus[] {
        return this.spec.indices.map((index: number): NodeStatus => ({
            index: index,
            name: this.spec.nodeName(index),
            role: index === 1 ? 'server' : 'agent',
            address: this.spec.nodeAddress(index),
            running: this.#running.has(index)
        }))
    }

    /**
     * Start a node, its disk created the first time. Its seed must be written, and it must not be unfinished
     * @param index
     */
    public async start(index: number): Promise<void> {
        if (this.isUnfinished(index)) throw new Error(`${this.spec.nodeName(index)} is unfinished: it cannot be started`)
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
        const node: RunningNode = {
            index: index,
            process: child,
            stopping: false,
            ended: new Promise((resolve: (clean: boolean) => void): void => {
                child.on('error', (error: Error): void => this.log.error('%s: QEMU cannot be started: %s', name, error.message))
                child.on('close', (code: number | null, signal: NodeJS.Signals | null): void => {
                    this.#running.delete(index)
                    resolve(code === 0)
                    if (!node.stopping) this.reportExit(name, signal ?? `exit code ${code}`)
                })
            })
        }
        this.#running.set(index, node)
        this.#unfollow.get(index)?.()
        this.#unfollow.set(index, follow(serialLog, (line: string): void => {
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
        const nodes: RunningNode[] = [...this.#running.values()]
        if (!nodes.length) return true
        this.log.info('Powering off %d node(s), in %d s at most', nodes.length, this.spec.shutdownTimeout)
        return (await Promise.all(nodes.map((node: RunningNode): Promise<boolean> => this.powerOffNode(node)))).every(Boolean)
    }

    protected async powerOffNode(node: RunningNode): Promise<boolean> {
        const {index, process, ended} = node
        node.stopping = true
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
     * Stop a node, if it runs, and delete its disk: the next start makes it a new node
     * @param index
     * @param graceful let its guest power off, rather than end it at once
     */
    public async discard(index: number, graceful: boolean): Promise<void> {
        const node: RunningNode | undefined = this.#running.get(index)
        if (node && graceful) await this.powerOffNode(node)
        else if (node) {
            node.stopping = true
            node.process.kill('SIGKILL')
            await node.ended
        }
        const directory: string = this.spec.nodeDirectory(index)
        await mkdir(directory, {recursive: true})
        //Before anything is deleted: whatever remains after a power cut is known to be unfinished
        await this.writeIncomplete(index, 'it was being rebuilt')
        for (const file of ['disk.qcow2', 'efivars.fd', 'ssh_host_key']) await rm(`${directory}/${file}`, {force: true})
        this.log.info('%s: disk deleted', this.spec.nodeName(index))
    }

    /**
     * Whether a node is still to be installed
     * @param index
     */
    public isIncomplete(index: number): boolean {
        return !this.hasDisk(index) || existsSync(this.incompleteFile(index))
    }

    /**
     * Whether a node has a disk whose installation did not complete. Such a node is not used, and nothing is done to it
     * until someone decides to rebuild it: when the power goes during the first boot or the installation, anything may be
     * damaged, in the system as in k3s (seen: empty SSH host keys, empty certificates, half a database)
     * @param index
     */
    public isUnfinished(index: number): boolean {
        return this.hasDisk(index) && existsSync(this.incompleteFile(index))
    }

    public hasDisk(index: number): boolean {
        return existsSync(`${this.spec.nodeDirectory(index)}/disk.qcow2`)
    }

    /**
     * Why a node is unfinished
     * @param index
     */
    public async failureOf(index: number): Promise<string> {
        return (await readFile(this.incompleteFile(index), 'utf8')).trim() || 'its installation was interrupted'
    }

    /**
     * Keep the reason why the installation of a node failed, for the next start
     * @param index
     * @param reason
     */
    public async recordFailure(index: number, reason: string): Promise<void> {
        await this.writeIncomplete(index, reason)
    }

    /**
     * Record that a node is installed, once its guest has written everything to its disk
     * @param index
     */
    public async markComplete(index: number): Promise<void> {
        await rm(this.incompleteFile(index))
        await this.syncDirectory(index)
    }

    /**
     * There from before the disk is created until the node is installed
     */
    protected incompleteFile(index: number): string {
        return `${this.spec.nodeDirectory(index)}/incomplete`
    }

    protected async writeIncomplete(index: number, reason: string): Promise<void> {
        await writeFile(this.incompleteFile(index), reason && `${reason}\n`)
        await this.syncDirectory(index)
    }

    /**
     * Make the creations and the removals of files in the directory of a node survive a power cut
     */
    protected async syncDirectory(index: number): Promise<void> {
        const directory: FileHandle = await open(this.spec.nodeDirectory(index))
        await directory.sync().finally((): Promise<void> => directory.close())
    }

    /**
     * Create what the node keeps in the storage: its disk, an overlay of the base image, and its UEFI variables
     * @param index
     */
    protected async prepareDisk(index: number): Promise<void> {
        const directory: string = this.spec.nodeDirectory(index)
        const disk: string = `${directory}/disk.qcow2`
        await mkdir(directory, {recursive: true})
        if (!this.hasDisk(index)) {
            await this.writeIncomplete(index, '')
            await run('qemu-img', ['create', '-q', '-f', 'qcow2', '-F', 'qcow2', '-b', this.baseImages.file, disk, this.spec.nodeDisk])
            this.log.info('%s: disk created: %s', this.spec.nodeName(index), disk)
        }
        const variables: string = `${directory}/efivars.fd`
        const {firmware} = ARCHITECTURES[this.host.plan.architecture]
        //cp keeps the holes of the template: 64 MiB, nearly all of them empty
        if (firmware && !existsSync(variables)) await run('cp', ['--sparse=always', firmware.variables, variables])
    }
}
