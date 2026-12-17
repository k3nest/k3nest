import {Component, type ILogger} from 'lakutata'
import {Inject} from 'lakutata/decorator/di'
import type {LanNetwork} from 'shared/lan'
import {LanNetworkException, LanReservedException, LanTakenException} from '../exceptions/RefusedException.js'
import {isIn, isReserved, type LanInterface, type LanPassage} from '../lib/lan.js'
import type {VmNode} from '../lib/nodes.js'
import type {Certificates} from './Certificates.js'
import type {ClusterSpec} from './ClusterSpec.js'
import type {Network} from './Network.js'
import type {NodeRegistry} from './NodeRegistry.js'

/**
 * How often it is looked whether the container is in the network of an address again, while it is not
 */
const LOOK_INTERVAL: number = 15000

/**
 * The addresses of the virtual machines in the local network, so that other devices there reach what runs on each of them (the user's
 * wish, 2026-12-16). The machines know nothing of it: the container has the addresses, in a network of Docker it was connected to,
 * and leads what comes there to them
 */
export class LanAddresses extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Inject('spec')
    protected readonly spec: ClusterSpec

    @Inject('registry')
    protected readonly registry: NodeRegistry

    @Inject('network')
    protected readonly network: Pick<Network, 'lanInterfaces' | 'isTaken' | 'openLan'>

    @Inject('certificates')
    protected readonly certificates: Pick<Certificates, 'locate'>

    #interfaces: readonly LanInterface[] = []

    /**
     * What was set up last
     */
    #open: string = '[]'

    #working: Promise<void> = Promise.resolve()

    #timer: NodeJS.Timeout | undefined

    readonly #onChange = (): void => void this.apply().catch((error: Error): void => this.log.error('The addresses in the local network cannot be set up: %s', error.message))

    /**
     * Set up the addresses that were given, once the network of the machines is there, and go with the list of the nodes from then on
     */
    public async open(): Promise<void> {
        await this.apply().catch((error: Error): void => this.log.error('The addresses in the local network cannot be set up: %s', error.message))
        this.registry.events.on('changed', this.#onChange)
        this.#timer = setInterval((): void => {
            if (this.given.some(({lan}: VmNode): boolean => !this.isActive(lan!))) this.#onChange()
        }, LOOK_INTERVAL)
    }

    protected async destroy(): Promise<void> {
        clearInterval(this.#timer)
        this.registry.events.off('changed', this.#onChange)
    }

    protected get given(): VmNode[] {
        return this.registry.vms.filter(({lan}: VmNode): boolean => !!lan)
    }

    /**
     * The networks the container is in now
     */
    public async networks(): Promise<LanNetwork[]> {
        await this.apply()
        return this.#interfaces.map(({subnet, own, internal}: LanInterface): LanNetwork => ({subnet: subnet, own: own, internal: internal}))
    }

    /**
     * Whether the container is in a network that has this address
     */
    public isActive(address: string): boolean {
        return this.#interfaces.some((network: LanInterface): boolean => isIn(address, network))
    }

    /**
     * Give a virtual machine an address in the local network, or take it away
     * @param name
     * @param address
     */
    public async set(name: string, address: string | undefined): Promise<void> {
        const {lan} = this.registry.vm(name)
        if (address === lan) return
        if (address) await this.check(name, address)
        await this.registry.recordLan(name, address)
        await this.apply()
        this.log.info(address ? '%s has the address %s in the local network' : '%s has no address in the local network any more', name, address ?? '')
    }

    /**
     * Whether a virtual machine can have an address
     * @param name undefined: one that is not there yet
     * @param address
     */
    public async check(name: string | undefined, address: string): Promise<void> {
        const holder: VmNode | undefined = this.given.find((node: VmNode): boolean => node.lan === address && node.name !== name)
        if (holder) throw new LanTakenException('{address} is the address of {node}', {address: address, node: holder.name})
        await this.apply()
        const network: LanInterface | undefined = this.#interfaces.find((one: LanInterface): boolean => isIn(address, one))
        if (!network) throw new LanNetworkException('The container is in no network with {address}', {address: address})
        if (isReserved(address, network)) throw new LanReservedException('{address} is not for a machine', {address: address})
        if (await this.network.isTaken(address, network)) throw new LanTakenException('{address} is used by another device', {address: address})
    }

    /**
     * Set up what the list says, with the networks there are now. One after the other, and nothing when nothing is new
     */
    protected apply(): Promise<void> {
        const work = async (): Promise<void> => {
            this.#interfaces = await this.network.lanInterfaces()
            await this.certificates.locate(this.#interfaces.find(({internal}: LanInterface): boolean => !internal)?.own)
            const passages: LanPassage[] = this.given.flatMap(({name, lan, vm}: VmNode): LanPassage[] => {
                const network: LanInterface | undefined = this.#interfaces.find((one: LanInterface): boolean => isIn(lan!, one))
                if (!network && this.#open.includes(`"${lan}"`)) this.log.warn('%s cannot be reached at %s any more: the container has left that network', name, lan)
                return network ? [{interface: network.interface, address: lan!, machine: this.spec.nodeAddress(vm.slot)}] : []
            })
            const next: string = JSON.stringify(passages)
            if (next === this.#open) return
            await this.network.openLan(passages)
            this.#open = next
            for (const {address, machine, interface: name} of passages) this.log.info('%s in the local network (%s) leads to %s', address, name, machine)
        }
        const working: Promise<void> = this.#working.then(work, work)
        this.#working = working.catch((): void => undefined)
        return working
    }
}
