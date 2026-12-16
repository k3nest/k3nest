import {Component, type ILogger} from 'lakutata'
import {Inject} from 'lakutata/decorator/di'
import {EventEmitter} from 'node:events'
import {existsSync} from 'node:fs'
import {copyFile, mkdir, readdir, readFile} from 'node:fs/promises'
import type {Architecture, Operation, Reason} from 'shared'
import {CapacityException, ExternalMachineException, NodeUnknownException, RefusedException} from '../exceptions/RefusedException.js'
import {SetupException} from '../exceptions/SetupException.js'
import {writeDurably} from '../lib/durableFile.js'
import {type ClusterRecord, EXTERNAL_NAME, type ExternalNode, type FixedNetwork, freeSlot, isExternal, isVm, LAST_SLOT, type MachineSize, NODE_NAME, type NodeRecord, type VmNode} from '../lib/nodes.js'
import type {ClusterSpec} from './ClusterSpec.js'

/**
 * The option that sets each part of what cannot be changed
 */
const OPTIONS: Record<keyof FixedNetwork, string> = {prefix: 'NET_PREFIX', domain: 'NET_DOMAIN', pods: 'POD_CIDR', services: 'SERVICE_CIDR'}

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
     * Whether there is a cluster
     */
    /**
     * The machines of somebody that joined from outside
     */
    public get externals(): readonly ExternalNode[] {
        return this.nodes.filter(isExternal)
    }

    public get exists(): boolean {
        return !!this.#cluster
    }

    public get nodes(): readonly NodeRecord[] {
        return this.#cluster?.nodes ?? []
    }

    /**
     * What the cluster was made with
     */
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

    public get created(): ClusterRecord['created'] {
        return this.cluster.created
    }

    /**
     * The k3s server. It is made with the cluster, and never removed
     */
    /**
     * The server, which is always a virtual machine
     */
    public get server(): VmNode {
        return this.cluster.nodes.filter(isVm).find(({role}: VmNode): boolean => role === 'server')!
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
        for (const [key, option] of Object.entries(OPTIONS) as [keyof FixedNetwork, string][]) {
            const [was, is] = [this.cluster.network[key], this.spec.network[key]]
            if (was !== is) throw new SetupException('The cluster was made with {option}={was}, which cannot be changed, and {option} is {is} now. Set it to {was}, or use another volume for a new cluster', {
                option: option,
                was: was,
                is: is
            })
        }
        const {created, nodes} = this.cluster
        const sizes: ['nodes' | 'nodeCpus' | 'nodeMemory' | 'nodeDisk', string, unknown][] = [
            ['nodes', 'NODES', created.nodes],
            ['nodeCpus', 'NODE_CPUS', created.cpus],
            ['nodeMemory', 'NODE_MEM', created.memory],
            ['nodeDisk', 'NODE_DISK', created.disk]
        ]
        const ignored: string[] = sizes
            .filter(([key, , was]): boolean => this.spec.given.includes(key) && this.spec[key] !== was)
            .map(([key, option]): string => `${option}=${this.spec[key]}`)
        if (ignored.length) this.log.warn('%s ignored: the cluster exists, with %d node(s). Add and remove nodes in the UI, or with k3nest node', ignored.join(', '), nodes.length)
    }

    /**
     * Make the list of a new cluster, from the options of the container
     * @param architecture
     * @param by
     */
    public async create(architecture: Architecture, by: Operation['by']): Promise<void> {
        await mkdir(this.spec.clusterDirectory, {recursive: true, mode: 0o700})
        const at: string = new Date().toISOString()
        const size: MachineSize = {cpus: this.spec.nodeCpus, memory: this.spec.nodeMemory, disk: this.spec.nodeDisk}
        await this.change((): ClusterRecord => {
            if (this.#cluster) throw new Error('There is a cluster already')
            return {
                version: 1,
                nextIndex: this.spec.nodes + 1,
                created: {at: at, nodes: this.spec.nodes, ...size},
                network: this.spec.network,
                nodes: Array.from({length: this.spec.nodes}, (_: unknown, position: number): NodeRecord => ({
                    name: `node${position + 1}`,
                    kind: 'vm',
                    role: position ? 'agent' : 'server',
                    architecture: architecture,
                    installation: 'pending',
                    vm: {index: position + 1, slot: position + 1, ...size},
                    added: {at: at, by: by}
                }))
            }
        })
    }

    /**
     * Add an agent to the list, under a name that no node had before
     * @param size
     * @param architecture
     * @param by
     * @param known the names that Kubernetes knows, which are passed over
     */
    public async add(size: MachineSize, architecture: Architecture, by: Operation['by'], known: ReadonlySet<string>): Promise<VmNode> {
        let added: VmNode
        await this.change((cluster: ClusterRecord): ClusterRecord => {
            const index: number = nextIndex(cluster.nextIndex, known)
            const slot: number | undefined = freeSlot(index, cluster.nodes)
            if (slot === undefined) throw new CapacityException('The internal network has no address left: it holds {most} nodes', {most: LAST_SLOT})
            added = {
                name: `node${index}`,
                kind: 'vm',
                role: 'agent',
                architecture: architecture,
                installation: 'pending',
                vm: {index: index, slot: slot, ...size},
                added: {at: new Date().toISOString(), by: by}
            }
            return {...cluster, nextIndex: index + 1, nodes: [...cluster.nodes, added]}
        })
        return added!
    }

    /**
     * The names that the next nodes will have
     * @param count
     * @param known
     */
    /**
     * Put an external machine in the list, as not installed: from before anything is changed on it
     * @param node
     */
    public async addExternal(node: Omit<ExternalNode, 'kind' | 'role' | 'installation' | 'added'>, by: Operation['by']): Promise<ExternalNode> {
        const added: ExternalNode = {...node, kind: 'external', role: 'agent', installation: 'pending', added: {at: new Date().toISOString(), by: by}}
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
                const {failure: _former, ...rest} = node
                return {...rest, installation: installation, ...(failure ? {failure: failure} : {})}
            })
        }))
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
                const machine: boolean = isVm(node) ? NODE_NAME.test(node.name) && Number.isInteger(node.vm?.slot) : node.kind === 'external' && EXTERNAL_NAME.test(node.name) && node.role === 'agent' && typeof node.external?.host === 'string'
                if (!machine || !['pending', 'complete'].includes(node.installation)) throw new Error(`${node.name} is not a node`)
            }
            if (cluster.nodes.filter(({role}: NodeRecord): boolean => role === 'server').length !== 1) throw new Error('it has to have one server')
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
