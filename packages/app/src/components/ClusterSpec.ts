import {Component, DTO} from 'lakutata'
import {Configurable} from 'lakutata/decorator/di'
import type {Architecture} from 'shared'
import {POD_RANGE, SERVICE_RANGE} from 'shared/structure'
import {SetupException} from '../exceptions/SetupException.js'
import {INGRESS_PORTS, RUN_DIRECTORY} from '../lib/constants.js'
import type {FixedNetwork, MachineSize} from '../lib/nodes.js'
import {CACHE_PORT, CACHE_SIZE, CACHED_REGISTRIES, REGISTRY_LIST, REGISTRY_NAME} from '../lib/imageCache.js'
import {isNetwork, overlap} from '../lib/ranges.js'
import {GITHUB_RELEASES} from '../lib/k3s.js'

/**
 * The options of the container, with the names, the addresses and the paths derived from them. The nodes are not here: they
 * are in the NodeRegistry. Several values end up in shell scripts and configuration files of the guests: their patterns
 * leave no room for anything else
 */
export class ClusterSpec extends Component {
    /**
     * The persistent state: backing it up backs up the cluster
     */
    @Configurable(DTO.String().pattern(/^\/[\w./-]+$/))
    public readonly storage: string = '/storage'

    @Configurable(DTO.String().pattern(/^\/[\w./-]+$/))
    public readonly runDirectory: string = RUN_DIRECTORY

    /**
     * The options that were set, rather than left as they are here
     */
    @Configurable(DTO.Array(DTO.String()))
    public readonly given: string[] = []

    /**
     * The architecture of the guests, the one of the host by default
     */
    @Configurable(DTO.String().valid('x86_64', 'aarch64').optional())
    public readonly guestArch?: Architecture

    @Configurable(DTO.Number().integer().min(1))
    public readonly nodeCpus: number = 2

    /**
     * In MiB, for each node
     */
    @Configurable(DTO.Number().integer().min(512))
    public readonly nodeMemory: number = 2048

    /**
     * The size of the disk of a node, as qemu-img takes it
     */
    @Configurable(DTO.String().pattern(/^\d+[KMGT]?$/))
    public readonly nodeDisk: string = '20G'

    /**
     * The first three numbers of the internal network, a /24. With the domain and the two ranges that follow, it cannot be
     * changed once the cluster is made
     */
    @Configurable(DTO.String().pattern(/^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){2}$/))
    public readonly netPrefix: string = '10.89.0'

    @Configurable(DTO.String().pattern(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/))
    public readonly netDomain: string = 'k3nest.internal'

    /**
     * The addresses of the pods. Each node takes a /24 of it
     */
    @Configurable(DTO.String().pattern(POD_RANGE))
    public readonly podRange: string = '10.42.0.0/16'

    /**
     * The addresses of the services
     */
    @Configurable(DTO.String().pattern(SERVICE_RANGE))
    public readonly serviceRange: string = '10.43.0.0/16'

    /**
     * vhost-net for the network of the guests; auto: where the guests run on KVM and the container has /dev/vhost-net
     */
    @Configurable(DTO.String().valid('auto', 'on', 'off'))
    public readonly vhost: 'auto' | 'on' | 'off' = 'auto'

    @Configurable(DTO.Number().port())
    public readonly seedPort: number = 8000

    /**
     * The port of the image cache on the bridge
     */
    @Configurable(DTO.Number().port())
    public readonly cachePort: number = CACHE_PORT

    /**
     * The most the image cache keeps, in GiB; 0 for no cache. The nodes then pull from the registries themselves
     */
    @Configurable(DTO.Number().integer().min(0).max(1000000))
    public readonly cacheSize: number = CACHE_SIZE

    /**
     * The registries the image cache stands in for, separated by commas: what reaches the nodes, so each is a host name
     */
    @Configurable(DTO.String().pattern(REGISTRY_LIST))
    public readonly cacheRegistries: string = CACHED_REGISTRIES.join(',')

    /**
     * The port of the container forwarded to the Kubernetes API
     */
    @Configurable(DTO.Number().port())
    public readonly apiPort: number = 6443

    /**
     * The ports of the container forwarded to the ports 80 and 443 of the cluster, where k3s has its ingress; 0 for none
     */
    @Configurable(DTO.Number().integer().min(0).max(65535))
    public readonly httpPort: number = INGRESS_PORTS.http

    @Configurable(DTO.Number().integer().min(0).max(65535))
    public readonly httpsPort: number = INGRESS_PORTS.https

    /**
     * The k3s release of a new cluster. The nodes that have k3s keep their version, and the ones added get the version of
     * the server
     */
    @Configurable(DTO.String().pattern(/^v\d+\.\d+\.\d+[\w.+-]*$/))
    public readonly k3sVersion: string = 'v1.37.3+k3s1'

    /**
     * Where the k3s releases are downloaded from, until somebody chooses in the settings: <url>/<version>/<file>
     */
    @Configurable(DTO.String().uri())
    public readonly k3sDownloadUrl: string = GITHUB_RELEASES

    /**
     * The k3s install.sh, the one of the version in the sources of k3s by default
     */
    @Configurable(DTO.String().uri().optional())
    public readonly k3sInstallerUrl?: string

    @Configurable(DTO.String().pattern(/^[a-z]+$/))
    public readonly ubuntuRelease: string = 'noble'

    /**
     * The cloud image the disks are based on, the one of ubuntuRelease by default
     */
    @Configurable(DTO.String().uri().optional())
    public readonly baseImageUrl?: string

    /**
     * The SHA256SUMS file that has the base image
     */
    @Configurable(DTO.String().uri().optional())
    public readonly baseImageSumsUrl?: string

    /**
     * How long the nodes have to power off, in seconds. The stop timeout of the container must be longer
     */
    @Configurable(DTO.Number().integer().min(1))
    public readonly shutdownTimeout: number = 150

    protected async init(): Promise<void> {
        this.check(this.network)
        //They reach the nodes, in registries.yaml
        const wrong: string | undefined = this.cacheRegistries.split(',').find((name: string): boolean => !REGISTRY_NAME.test(name))
        if (wrong !== undefined) throw new SetupException('IMAGE_CACHE_REGISTRIES names {value}, which is not the name of a registry', {value: wrong})
        if ([this.seedPort, 53].includes(this.cachePort)) throw new SetupException('IMAGE_CACHE_PORT is {value}, which is taken', {value: this.cachePort})
    }

    /**
     * Refuse ranges that are none, or that have addresses in common
     */
    protected check({prefix, pods, services}: FixedNetwork): void {
        const ranges: [string, string][] = [
            ['NET_PREFIX', `${prefix}.0/24`],
            ['POD_CIDR', pods],
            ['SERVICE_CIDR', services],
            //The addresses of Tailscale, which the machines of other places will join through
            ['the addresses of Tailscale', '100.64.0.0/10']
        ]
        for (const [name, value] of ranges) {
            if (!isNetwork(value)) throw new SetupException('{name} is {value}, which is not the first address of the range', {name: name, value: value})
        }
        for (const [position, [name, value]] of ranges.entries()) for (const [other, otherValue] of ranges.slice(position + 1)) {
            if (overlap(value, otherValue)) throw new SetupException('{name} ({value}) and {other} ({otherValue}) have addresses in common', {
                name: name,
                value: value,
                other: other,
                otherValue: otherValue
            })
        }
    }

    /**
     * Go on with the network the cluster has, which a person may have chosen: the options count where they were given
     * @param network
     */
    public adopt(network: FixedNetwork): void {
        this.check(network)
        Object.assign(this, {netPrefix: network.prefix, netDomain: network.domain, podRange: network.pods, serviceRange: network.services})
    }

    /**
     * What the options say of what cannot be changed once the cluster is made
     */
    public get network(): FixedNetwork {
        return {prefix: this.netPrefix, domain: this.netDomain, pods: this.podRange, services: this.serviceRange}
    }

    /**
     * What a new virtual machine is like, unless somebody says otherwise
     */
    public get nodeSize(): MachineSize {
        return {cpus: this.nodeCpus, memory: this.nodeMemory, disk: this.nodeDisk}
    }

    public get gateway(): string {
        return `${this.netPrefix}.1`
    }

    /**
     * The registries of the image cache, none where there is none
     */
    public get cachedRegistries(): string[] {
        return this.cacheSize ? [...new Set(this.cacheRegistries.split(','))] : []
    }

    /**
     * Where the nodes ask the image cache
     */
    public get cacheEndpoint(): string {
        return `http://${this.gateway}:${this.cachePort}`
    }

    public get clusterDirectory(): string {
        return `${this.storage}/cluster`
    }

    public get logDirectory(): string {
        return `${this.storage}/logs`
    }

    public get seedDirectory(): string {
        return `${this.runDirectory}/seed`
    }

    /**
     * The address of a node, from its slot: .11 to .199. Below are the bridge and a reserve, above is room for load balancers
     * @param slot
     */
    public nodeAddress(slot: number): string {
        return `${this.netPrefix}.${10 + slot}`
    }

    public nodeMac(slot: number): string {
        return `52:54:00:6b:6e:${slot.toString(16).padStart(2, '0')}`
    }

    public nodeTap(slot: number): string {
        return `k3tap${slot}`
    }

    public nodeDirectory(name: string): string {
        return `${this.storage}/nodes/${name}`
    }

    public serialLog(name: string): string {
        return `${this.logDirectory}/${name}.serial.log`
    }

    /**
     * The FIFO that what is typed on the serial line of a node goes through
     * @param name
     */
    public serialInput(name: string): string {
        return `${this.runDirectory}/${name}.serial.in`
    }
}
