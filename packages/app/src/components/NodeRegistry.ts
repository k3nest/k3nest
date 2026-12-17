import {Component, type ILogger} from 'lakutata'
import {Inject} from 'lakutata/decorator/di'
import {EventEmitter} from 'node:events'
import {existsSync} from 'node:fs'
import {copyFile, mkdir, readdir, readFile} from 'node:fs/promises'
import type {Architecture, NodeRole, Operation, Reason} from 'shared'
import {CapacityException, ExternalMachineException, LanTakenException, NoServerException, NodeUnknownException, RefusedException} from '../exceptions/RefusedException.js'
import {SetupException} from '../exceptions/SetupException.js'
import {writeDurably} from '../lib/durableFile.js'
import {type ClusterRecord, EXTERNAL_NAME, type ExternalNode, type FixedNetwork, freeSlot, isExternal, isVm, LAST_SLOT, type MachineSize, NODE_NAME, type NodeRecord, type VmNode} from '../lib/nodes.js'
import type {ClusterSpec} from './ClusterSpec.js'

/**
 * The option that sets each part of what cannot be changed
 */
const OPTIONS: Record<keyof FixedNetwork, [option: string, key: string]> = {prefix: ['NET_PREFIX', 'netPrefix'], domain: ['NET_DOMAIN', 'netDomain'], pods: ['POD_CIDR', 'podRange'], services: ['SERVICE_CIDR', 'serviceRange']}

/**
 * The nodes of the cluster, kept in /storage/cluster/nodes.json: what is there counts, whatever the options of the container
 * say. The file can be read and repaired by a person, and is never repaired here. A change is on the disk before it is
 * acted upon
 */
export class NodeRegistry extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Inject('spec')
    protected readonly spec: ClusterSpec

    /**
     * changed: after each change of the list
     */
    public readonly events: EventEmitter<{ changed: [] }> = new EventEmitter()

    #cluster: ClusterRecord | undefined

    /**
     * The last change being written: they are written one after the other
     */
    #writing: Promise<unknown> = Promise.resolve()

    public get file(): string {
        return `${this.spec.clusterDirectory}/nodes.json`
    }

    /**
     * Whether k3nest is connected to a cluster it did not make: it has no nodes of its own then, and gets none
     */
    #outside: boolean = false

    public get outside(): boolean {
        return this.#outside
    }

    public connected(): void {
        this.#outside = true
        this.events.emit('changed')
    }

    protected checkOwn(): void {
        if (this.#outside) throw new RefusedException('k3nest is connected to a cluster it did not make, and adds no nodes to it')
    }

    /**
     * The machines of somebody that joined from outside
     */
    public get externals(): readonly ExternalNode[] {
        return this.nodes.filter(isExternal)
    }

    /**
     * Whether there is a cluster
     */
    public get exists(): boolean {
        return !!this.#cluster
    }

    public get nodes(): readonly NodeRecord[] {
        return this.#cluster?.nodes ?? []
    }

    /**
     * The virtual machines: what the machines, the seeds, the DHCP server and the capacity of the host are about
     */
    public get vms(): readonly VmNode[] {
        return this.nodes.filter(isVm)
    }

    /**
     * A node that is a virtual machine
     * @param name
     */
    public vm(name: string): VmNode {
        const node: NodeRecord = this.get(name)
        if (!isVm(node)) throw new ExternalMachineException('{node} is not a virtual machine of k3nest', {node: name})
        return node
    }

    /**
     * The servers, of either kind: they run the control plane and etcd
     */
    public get servers(): readonly NodeRecord[] {
        return this.nodes.filter(({role}: NodeRecord): boolean => role === 'server')
    }

    /**
     * The servers one can turn to: the one that was chosen as it answers, then the others
     */
    public get openServers(): readonly NodeRecord[] {
        return this.servers.filter(isOpen).sort((one: NodeRecord, other: NodeRecord): number => Number(other.name === this.#turned) - Number(one.name === this.#turned))
    }

    #turned: string | undefined

    /**
     * Turn to another server from now on: the one before does not answer. It is not written down, as any may be the one that
     * answers after the next start
     * @param name
     */
    public turnTo(name: string): void {
        this.#turned = name
        this.events.emit('changed')
    }

    /**
     * The server to turn to: one that is installed, or else the first that is being made. None while there is no cluster
     */
    public get server(): NodeRecord | undefined {
        return this.openServers[0] ?? this.servers.find(({installation}: NodeRecord): boolean => installation === 'complete') ?? this.servers[0]
    }

    /**
     * The same, where nothing can be done without one
     */
    public get main(): NodeRecord {
        const {server} = this
        if (!server) throw new NoServerException('There is no cluster yet: it has no server')
        return server
    }

    /**
     * Whether a node makes the cluster: the first server, while none is installed. Every other node joins
     * @param name
     */
    public founds(name: string): boolean {
        return !this.servers.some(({installation}: NodeRecord): boolean => installation === 'complete') && this.servers[0]?.name === name
    }

    /**
     * The address of a server that is installed, for a node to join
     * @param name the node that joins: never itself
     */
    public joinAddress(name: string): string | undefined {
        const server: NodeRecord | undefined = this.openServers.find((node: NodeRecord): boolean => node.name !== name)
        return server && this.addressOf(server)
    }

    /**
     * Where a node is for the others: on the bridge, or in the network of the external nodes, once it has joined that
     * @param node
     */
    public addressOf(node: NodeRecord): string | undefined {
        return isVm(node) ? this.spec.nodeAddress(node.vm.slot) : node.external.tailnet?.address
    }

    public find(name: string): NodeRecord | undefined {
        return this.nodes.find((node: NodeRecord): boolean => node.name === name)
    }

    public get(name: string): NodeRecord {
        const node: NodeRecord | undefined = this.find(name)
        if (!node) throw new NodeUnknownException('There is no {name}. The nodes: {nodes}', {name: name, nodes: this.nodes.map((other: NodeRecord): string => other.name).join(', ')})
        return node
    }

    protected get cluster(): ClusterRecord {
        if (!this.#cluster) throw new Error('There is no cluster yet')
        return this.#cluster
    }

    /**
     * Read the file, when there is one. A cluster whose file is gone or damaged, or that was made with another network, is
     * refused: a guess could put a new node over an old disk
     */
    public async load(): Promise<void> {
        const content: string | undefined = await readFile(this.file, 'utf8').catch((error: NodeJS.ErrnoException): undefined => {
            if (error.code !== 'ENOENT') throw error
            return undefined
        })
        if (content === undefined) {
            const disks: string[] = await this.disks()
            if (disks.length) throw new SetupException('{file} is missing, but there are disks of nodes: {disks}. Restore it, or delete {nodes} and {cluster} to make a new cluster', {
                file: this.file,
                disks: disks.join(', '),
                nodes: `${this.spec.storage}/nodes`,
                cluster: this.spec.clusterDirectory
            })
            return
        }
        this.#cluster = this.parse(content)
        const network: FixedNetwork = {...this.cluster.network}
        for (const [key, [option, name]] of Object.entries(OPTIONS) as [keyof FixedNetwork, [string, string]][]) {
            const [was, is] = [network[key], this.spec.network[key]]
            if (was === is || !this.spec.given.includes(name)) continue
            //Nothing has an address yet
            if (!this.cluster.nodes.length) network[key] = is
            else throw new SetupException('The cluster was made with {option}={was}, which cannot be changed, and {option} is {is} now. Set it to {was}, or use another volume for a new cluster', {
                option: option,
                was: was,
                is: is
            })
        }
        await this.setNetwork(network)
    }

    /**
     * Make the list of a new cluster
     */
    public async create(): Promise<void> {
        await mkdir(this.spec.clusterDirectory, {recursive: true, mode: 0o700})
        await this.change((): ClusterRecord => {
            if (this.#cluster) throw new Error('There is a cluster already')
            return {
                version: 1,
                nextIndex: 1,
                created: {at: new Date().toISOString()},
                network: this.spec.network,
                //People say which nodes there are, and what each is (the user's decision, 2026-12-15)
                nodes: []
            }
        })
    }

    /**
     * Add a virtual machine to the list, under a name that no node had before
     * @param size
     * @param role
     * @param architecture
     * @param by
     * @param known the names that Kubernetes knows, which are passed over
     */
    public async add(size: MachineSize, role: NodeRole, architecture: Architecture, by: Operation['by'], known: ReadonlySet<string>, lan?: string): Promise<VmNode> {
        this.checkOwn()
        let added: VmNode
        await this.change((cluster: ClusterRecord): ClusterRecord => {
            checkLan(cluster, undefined, lan)
            const index: number = nextIndex(cluster.nextIndex, known)
            const slot: number | undefined = freeSlot(index, cluster.nodes)
            if (slot === undefined) throw new CapacityException('The internal network has no address left: it holds {most} nodes', {most: LAST_SLOT})
            added = {
                name: `node${index}`,
                kind: 'vm',
                role: role,
                architecture: architecture,
                installation: 'pending',
                vm: {index: index, slot: slot, ...size},
                added: {at: new Date().toISOString(), by: by},
                ...(lan ? {lan: lan} : {})
            }
            return {...cluster, nextIndex: index + 1, nodes: [...cluster.nodes, added]}
        })
        return added!
    }

    /**
     * Give the cluster its ranges. Once it has a node they stay
     * @param network
     */
    public async setNetwork(network: FixedNetwork): Promise<void> {
        const same: boolean = JSON.stringify(network) === JSON.stringify(this.cluster.network)
        if (!same && this.nodes.length) throw new RefusedException('The cluster has nodes: its addresses cannot be changed any more')
        this.spec.adopt(network)
        if (!same) await this.change((cluster: ClusterRecord): ClusterRecord => ({...cluster, network: network}))
    }

    public get network(): FixedNetwork {
        return this.cluster.network
    }

    /**
     * Put an external machine in the list, as not installed: from before anything is changed on it
     * @param node
     */
    public async addExternal(node: Omit<ExternalNode, 'kind' | 'installation' | 'added'>, by: Operation['by']): Promise<ExternalNode> {
        this.checkOwn()
        const added: ExternalNode = {...node, kind: 'external', installation: 'pending', added: {at: new Date().toISOString(), by: by}}
        await this.change((cluster: ClusterRecord): ClusterRecord => {
            if (cluster.nodes.some(({name}: NodeRecord): boolean => name === node.name)) throw new RefusedException('There is a node {name} already', {name: node.name})
            return {...cluster, nodes: [...cluster.nodes, added]}
        })
        return added
    }

    /**
     * Where an external machine is in the network of the external nodes
     * @param name
     * @param tailnet
     */
    public async recordTailnet(name: string, tailnet: NonNullable<ExternalNode['external']['tailnet']> | undefined): Promise<void> {
        await this.change((cluster: ClusterRecord): ClusterRecord => ({
            ...cluster,
            nodes: cluster.nodes.map((node: NodeRecord): NodeRecord => {
                if (node.name !== name || !isExternal(node)) return node
                const {tailnet: _former, ...external} = node.external
                return {...node, external: tailnet ? {...external, tailnet: tailnet} : external}
            })
        }))
    }

    /**
     * The names that the next nodes will have
     * @param count
     * @param known
     */
    public nextNames(count: number, known: ReadonlySet<string>): string[] {
        const names: string[] = []
        for (let index: number = this.cluster.nextIndex; names.length < count; index++) names.push(`node${index = nextIndex(index, known)}`)
        return names
    }

    /**
     * Record how far the installation of a node is
     * @param name
     * @param installation
     * @param failure why it did not complete
     */
    public async recordInstallation(name: string, installation: NodeRecord['installation'], failure?: Reason): Promise<void> {
        await this.change((cluster: ClusterRecord): ClusterRecord => ({
            ...cluster,
            nodes: cluster.nodes.map((node: NodeRecord): NodeRecord => {
                if (node.name !== name) return node
                const {failure: _former, leaving, ...rest} = node
                //One that was built again is a node like any other, and can be joined
                return {...rest, installation: installation, ...(failure ? {failure: failure} : {}), ...(leaving && installation !== 'complete' ? {leaving: true} : {})}
            })
        }))
    }

    /**
     * Say that a node is being taken out, or that it stays after all
     * @param name
     * @param leaving
     */
    public async recordLeaving(name: string, leaving: boolean): Promise<void> {
        await this.change((cluster: ClusterRecord): ClusterRecord => ({
            ...cluster,
            nodes: cluster.nodes.map((node: NodeRecord): NodeRecord => {
                if (node.name !== name) return node
                const {leaving: _former, ...rest} = node
                return leaving ? {...rest, leaving: true} : rest
            })
        }))
    }

    /**
     * Record the role an installed node has now. It is open again for others to join
     * @param name
     * @param role
     */
    public async recordRole(name: string, role: NodeRole): Promise<void> {
        await this.change((cluster: ClusterRecord): ClusterRecord => ({
            ...cluster,
            nodes: cluster.nodes.map((node: NodeRecord): NodeRecord => {
                if (node.name !== name) return node
                const {leaving: _former, ...rest} = node
                return {...rest, role: role}
            })
        }))
    }

    /**
     * Record the size a virtual machine has now
     * @param name
     * @param size
     */
    public async recordSize(name: string, {cpus, memory, disk}: MachineSize): Promise<void> {
        await this.change((cluster: ClusterRecord): ClusterRecord => ({
            ...cluster,
            nodes: cluster.nodes.map((node: NodeRecord): NodeRecord => node.name === name && isVm(node) ? {...node, vm: {...node.vm, cpus: cpus, memory: memory, disk: disk}} : node)
        }))
    }

    /**
     * Record the address a virtual machine has in the local network
     * @param name
     * @param address none to take it away
     */
    public async recordLan(name: string, address: string | undefined): Promise<void> {
        await this.change((cluster: ClusterRecord): ClusterRecord => {
            checkLan(cluster, name, address)
            return {
                ...cluster,
                nodes: cluster.nodes.map((node: NodeRecord): NodeRecord => {
                    if (node.name !== name || !isVm(node)) return node
                    const {lan: _former, ...rest} = node
                    return address ? {...rest, lan: address} : rest
                })
            }
        })
    }

    /**
     * Take a node off the list
     * @param name
     */
    public async forget(name: string): Promise<void> {
        await this.change((cluster: ClusterRecord): ClusterRecord => ({...cluster, nodes: cluster.nodes.filter((node: NodeRecord): boolean => node.name !== name)}))
    }

    /**
     * Change the list: first the file, then what is known here. The former file is kept aside
     */
    protected async change(changed: (cluster: ClusterRecord) => ClusterRecord): Promise<void> {
        const write = async (): Promise<void> => {
            const cluster: ClusterRecord = changed(this.#cluster as ClusterRecord)
            if (existsSync(this.file)) await copyFile(this.file, `${this.file}.bak`)
            await writeDurably(this.file, `${JSON.stringify(cluster, undefined, 2)}\n`)
            this.#cluster = cluster
        }
        const writing: Promise<void> = this.#writing.then(write, write)
        this.#writing = writing
        await writing
        this.events.emit('changed')
    }

    protected parse(content: string): ClusterRecord {
        try {
            const cluster = JSON.parse(content) as ClusterRecord
            if (cluster.version !== 1) throw new Error(`its version is ${cluster.version}`)
            if (!Number.isInteger(cluster.nextIndex) || !cluster.created || !cluster.network || !Array.isArray(cluster.nodes)) throw new Error('something is missing in it')
            for (const node of cluster.nodes) {
                const machine: boolean = isVm(node) ? NODE_NAME.test(node.name) && Number.isInteger(node.vm?.slot) : node.kind === 'external' && EXTERNAL_NAME.test(node.name) && typeof node.external?.host === 'string'
                if (!machine || !['pending', 'complete'].includes(node.installation)) throw new Error(`${node.name} is not a node`)
            }
            return cluster
        } catch (error) {
            throw new SetupException('{file} cannot be used: {reason}. The former version is in {file}.bak', {file: this.file, reason: (error as Error).message})
        }
    }

    /**
     * The names of the nodes that have a disk
     */
    protected async disks(): Promise<string[]> {
        const directory: string = `${this.spec.storage}/nodes`
        const names: string[] = await readdir(directory).catch((): string[] => [])
        return names.filter((name: string): boolean => existsSync(`${directory}/${name}/disk.qcow2`)).sort()
    }
}

/**
 * The first number from one on whose name Kubernetes does not know
 */
function nextIndex(from: number, known: ReadonlySet<string>): number {
    let index: number = from
    while (known.has(`node${index}`)) index++
    return index
}

/**
 * Whether one can join a server and turn to it
 */
function isOpen({installation, leaving}: NodeRecord): boolean {
    return installation === 'complete' && !leaving
}

/**
 * An address in the local network is of one machine only, also when two people give it at the same time
 */
function checkLan({nodes}: ClusterRecord, name: string | undefined, address: string | undefined): void {
    const holder: NodeRecord | undefined = address ? nodes.find((node: NodeRecord): boolean => isVm(node) && node.lan === address && node.name !== name) : undefined
    if (holder) throw new LanTakenException('{address} is the address of {node}', {address: address, node: holder.name})
}
