import {Component, DTO, type ILogger} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import {type ChildProcess, spawn} from 'node:child_process'
import {EventEmitter} from 'node:events'
import {constants, existsSync} from 'node:fs'
import {type FileHandle, mkdir, open, rm, writeFile} from 'node:fs/promises'
import {setTimeout as sleep} from 'node:timers/promises'
import {stripVTControlCharacters} from 'node:util'
import {syncDirectory} from '../lib/durableFile.js'
import {ARCHITECTURES, qemuArguments} from '../lib/machine.js'
import type {NodeRecord, VmNode} from '../lib/nodes.js'
import {bytesOf} from '../lib/capacity.js'
import {follow, run} from '../lib/process.js'
import {qmp} from '../lib/qmp.js'
import type {BaseImages} from './BaseImages.js'
import type {ClusterSpec} from './ClusterSpec.js'
import type {Host} from './Host.js'
import type {Network} from './Network.js'
import type {NodeRegistry} from './NodeRegistry.js'
import type {Shutdown} from './Shutdown.js'

/**
 * Which process the kernel ends first when the memory of the host runs out: an agent rather than the server, and neither
 * this process, which holds them all
 */
const OOM_SCORES: Record<NodeRecord['role'], number> = {server: 200, agent: 500}

interface RunningMachine {
    name: string
    process: ChildProcess
    startedAt: Date
    /**
     * Keeps the serial line open for writing: QEMU would wait for a writer before it starts, and stop listening for good
     * when the last one closes
     */
    serialInput: FileHandle
    /**
     * Settles when QEMU ends, with whether it ended by itself and without an error
     */
    ended: Promise<boolean>
    /**
     * Whether its end was asked for
     */
    stopping: boolean
    /**
     * Its power-off, once it has begun: asked for twice, it is done once
     */
    poweringOff?: Promise<boolean>
}

/**
 * The virtual machines of the nodes: a QEMU process for each. It does what it is told: what may be started or deleted, and
 * when, is decided elsewhere
 */
export class Machines extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Inject('shutdown')
    protected readonly shutdown: Shutdown

    @Inject('spec')
    protected readonly spec: ClusterSpec

    @Inject('host')
    protected readonly host: Host

    @Inject('registry')
    protected readonly registry: NodeRegistry

    @Inject('baseImages')
    protected readonly baseImages: BaseImages

    @Inject('network')
    protected readonly network: Network

    /**
     * How often the power button of a node that is still running is pressed again, in milliseconds
     */
    @Configurable(DTO.Number().integer().min(100))
    protected readonly powerDownInterval: number = 10000

    /**
     * changed: a machine was started, or has ended
     */
    public readonly events: EventEmitter<{ changed: [name: string] }> = new EventEmitter()

    readonly #running: Map<string, RunningMachine> = new Map()

    /**
     * Ends the mirroring of the serial log of each node
     */
    readonly #unfollow: Map<string, () => void> = new Map()

    protected async init(): Promise<void> {
        //One listener for each operation that waits for a machine
        this.events.setMaxListeners(0)
    }

    protected async destroy(): Promise<void> {
        for (const unfollow of this.#unfollow.values()) unfollow()
    }

    public isRunning(name: string): boolean {
        return this.#running.has(name)
    }

    /**
     * Give a machine that is off a larger disk. The system in it takes the room when it starts. It never gets a smaller one
     * @param name
     * @param size such as 40G
     */
    public async growDisk(name: string, size: string): Promise<void> {
        if (this.#running.has(name)) throw new Error(`${name} is running: its disk cannot be changed`)
        const disk: string = `${this.spec.nodeDirectory(name)}/disk.qcow2`
        const present: number = (JSON.parse(await run('qemu-img', ['info', '--output=json', disk])) as { 'virtual-size': number })['virtual-size']
        if (bytesOf(size) <= present) return
        await run('qemu-img', ['resize', '-q', disk, size])
        this.log.info('%s: its disk has %s now', name, size)
    }

    /**
     * Whether a machine that runs was told to end
     * @param name
     */
    public isStopping(name: string): boolean {
        return !!this.#running.get(name)?.stopping
    }

    /**
     * When the machine of a node was started, undefined when it does not run
     * @param name
     */
    public startedAt(name: string): Date | undefined {
        return this.#running.get(name)?.startedAt
    }

    /**
     * The processes of the machines, by the name of the node
     */
    public get processes(): Map<string, number> {
        return new Map([...this.#running.values()]
            .filter(({process}: RunningMachine): boolean => !!process.pid)
            .map(({name, process}: RunningMachine): [string, number] => [name, process.pid!]))
    }

    public hasDisk(name: string): boolean {
        return existsSync(`${this.spec.nodeDirectory(name)}/disk.qcow2`)
    }

    /**
     * Whether a node has a disk whose installation did not complete: it must not be used
     * @param name
     */
    public isUnfinished(name: string): boolean {
        return this.hasDisk(name) && this.registry.get(name).installation === 'pending'
    }

    /**
     * Create what a node keeps in the storage: its disk, an overlay of the base image, and its UEFI variables. The registry
     * says already that the installation of the node is pending: whatever remains after a power cut is known to be unfinished
     * @param name
     */
    public async createDisk(name: string): Promise<void> {
        const node: VmNode = this.registry.vm(name)
        const directory: string = this.spec.nodeDirectory(name)
        const disk: string = `${directory}/disk.qcow2`
        if (this.hasDisk(name)) throw new Error(`${name} has a disk already`)
        await mkdir(directory, {recursive: true})
        await run('qemu-img', ['create', '-q', '-f', 'qcow2', '-F', 'qcow2', '-b', this.baseImages.file, disk, node.vm.disk])
        this.log.info('%s: disk created: %s', name, disk)
        const {firmware} = ARCHITECTURES[this.host.plan.architecture]
        //cp keeps the holes of the template: 64 MiB, nearly all of them empty
        if (firmware) await run('cp', ['--sparse=always', firmware.variables, `${directory}/efivars.fd`])
    }

    /**
     * Delete the disk of a node, its UEFI variables and its host key. Its machine must have ended
     * @param name
     */
    public async deleteDisk(name: string): Promise<void> {
        if (this.#running.has(name)) throw new Error(`${name} is running: its disk cannot be deleted`)
        const directory: string = this.spec.nodeDirectory(name)
        if (!existsSync(directory)) return
        await rm(directory, {recursive: true})
        await syncDirectory(`${this.spec.storage}/nodes`)
        this.log.info('%s: disk deleted', name)
    }

    /**
     * Forget what belongs to a node that is gone: its tap and the log of its serial line
     * @param node
     */
    public async forget({name, vm}: VmNode): Promise<void> {
        this.#unfollow.get(name)?.()
        this.#unfollow.delete(name)
        await this.network.removeTap(vm.slot)
        await rm(this.spec.serialLog(name), {force: true})
        await rm(this.spec.serialInput(name), {force: true})
    }

    /**
     * Start the machine of a node. Its disk must be there, and its seed written
     * @param name
     */
    public async start(name: string): Promise<void> {
        const node: VmNode = this.registry.vm(name)
        if (this.#running.has(name)) throw new Error(`${name} is running already`)
        const serialLog: string = this.spec.serialLog(name)
        await this.network.createTap(node.vm.slot)
        await writeFile(serialLog, '')
        const serialInput: FileHandle = await this.openSerialInput(name)
        const child: ChildProcess = spawn(ARCHITECTURES[this.host.plan.architecture].qemu, qemuArguments(this.spec, this.host.plan, node), {
            stdio: ['ignore', 'ignore', 'pipe'],
            //In a session of its own: Ctrl+C in a terminal attached to the container must not reach QEMU, which would end
            //at once instead of letting the guest power off
            detached: true
        })
        child.stderr!.on('data', (data: Buffer): void => this.log.warn('%s: QEMU: %s', name, data.toString().trim()))
        const machine: RunningMachine = {
            name: name,
            process: child,
            startedAt: new Date(),
            serialInput: serialInput,
            stopping: false,
            ended: new Promise((resolve: (clean: boolean) => void): void => {
                child.on('error', (error: Error): void => this.log.error('%s: QEMU cannot be started: %s', name, error.message))
                child.on('close', (code: number | null, signal: NodeJS.Signals | null): void => {
                    this.#running.delete(name)
                    serialInput.close().catch((): void => undefined)
                    resolve(code === 0)
                    this.events.emit('changed', name)
                    if (!machine.stopping) this.reportExit(name, signal ?? `exit code ${code}`)
                })
            })
        }
        this.#running.set(name, machine)
        if (child.pid) await this.setPriority(child.pid, node.role)
        this.#unfollow.get(name)?.()
        this.#unfollow.set(name, follow(serialLog, (line: string): void => {
            //The firmware and the boot loader draw on the screen; the file keeps everything
            const text: string = stripVTControlCharacters(line).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').trimEnd()
            if (text) this.log.info('[%s] %s', name, text)
        }))
        this.log.info('%s started (pid %d): mac %s, address %s, serial log: %s', name, child.pid, this.spec.nodeMac(node.vm.slot), this.spec.nodeAddress(node.vm.slot), serialLog)
        this.events.emit('changed', name)
    }

    /**
     * Wait until a machine has ended
     * @param name
     */
    public async ended(name: string): Promise<void> {
        await this.#running.get(name)?.ended
    }

    /**
     * Power every node off through ACPI, all at once, and kill those still running after the timeout
     * @returns whether every node powered off by itself
     */
    public async powerOffAll(): Promise<boolean> {
        const machines: RunningMachine[] = [...this.#running.values()]
        if (!machines.length) return true
        this.log.info('Powering off %d node(s), in %d s at most', machines.length, this.spec.shutdownTimeout)
        return (await Promise.all(machines.map((machine: RunningMachine): Promise<boolean> => machine.poweringOff ??= this.powerOffMachine(machine)))).every(Boolean)
    }

    /**
     * Power a node off through ACPI, and kill it when it still runs after the timeout. Its end does not count as a crash
     * @param name
     * @returns whether it powered off by itself
     */
    public async powerOff(name: string): Promise<boolean> {
        const machine: RunningMachine | undefined = this.#running.get(name)
        if (!machine) return true
        return machine.poweringOff ??= this.powerOffMachine(machine)
    }

    /**
     * End a node at once, as a power cut does. Only for a node that holds nothing
     * @param name
     */
    public async kill(name: string): Promise<void> {
        const machine: RunningMachine | undefined = this.#running.get(name)
        if (!machine) return
        machine.stopping = true
        machine.process.kill('SIGKILL')
        await machine.ended
    }

    protected async powerOffMachine(machine: RunningMachine): Promise<boolean> {
        const {name, process, ended} = machine
        machine.stopping = true
        const started: number = Date.now()
        const deadline: number = started + this.spec.shutdownTimeout * 1000
        //A guest still in its firmware or early boot ignores the power button: it is pressed until the guest goes
        for (let remaining: number = deadline - started; remaining > 0; remaining = deadline - Date.now()) {
            await qmp(`${this.spec.runDirectory}/${name}.qmp`, 'system_powerdown').catch((error: Error): void => {
                if (this.#running.get(name) === machine) this.log.warn('%s: %s', name, error.message)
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
     * A node ended while nobody asked for it: a crash, or a guest that powered itself off. The supervisor goes on, also without
     * any machine: the page is where a person sees it and starts it again, and external nodes may be there
     * @param name
     * @param reason
     */
    protected reportExit(name: string, reason: string): void {
        this.log.error('%s ended without a stop request (%s); %d node(s) still running', name, reason, this.#running.size)
        this.shutdown.reportFailure(`${name} ended without a stop request (${reason})`)
    }

    /**
     * Make the FIFO that leads to the serial line of a node, and open it before QEMU does. Nothing is written to it yet
     */
    protected async openSerialInput(name: string): Promise<FileHandle> {
        const file: string = this.spec.serialInput(name)
        await rm(file, {force: true})
        await run('mkfifo', ['-m', '600', file])
        return open(file, constants.O_RDWR | constants.O_NONBLOCK)
    }

    protected async setPriority(pid: number, role: NodeRecord['role']): Promise<void> {
        await writeFile(`/proc/${pid}/oom_score_adj`, String(OOM_SCORES[role])).catch((error: Error): void => this.log.debug('oom_score_adj: %s', error.message))
    }
}
