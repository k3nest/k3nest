import {Component, DTO} from 'lakutata'
import {Configurable} from 'lakutata/decorator/di'
import {RUN_DIRECTORY} from '../lib/constants.js'
import type {Architecture} from '../lib/machine.js'

/**
 * What the cluster is made of, from the options of the container, with the names, the addresses and the paths derived from
 * it. Several values end up in shell scripts and configuration files of the guests: their patterns leave no room for
 * anything else
 */
export class ClusterSpec extends Component {
    /**
     * The persistent state: backing it up backs up the cluster
     */
    @Configurable(DTO.String().pattern(/^\/[\w./-]+$/))
    public readonly storage: string = '/storage'

    @Configurable(DTO.String().pattern(/^\/[\w./-]+$/))
    public readonly runDirectory: string = RUN_DIRECTORY

    @Configurable(DTO.Number().integer().min(1).max(99))
    public readonly nodes: number = 2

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
     * The first three numbers of the internal network, a /24
     */
    @Configurable(DTO.String().pattern(/^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){2}$/))
    public readonly netPrefix: string = '10.89.0'

    @Configurable(DTO.String().pattern(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/))
    public readonly netDomain: string = 'k3nest.internal'

    /**
     * vhost-net for the network of the guests; auto: where the guests run on KVM and the container has /dev/vhost-net
     */
    @Configurable(DTO.String().valid('auto', 'on', 'off'))
    public readonly vhost: 'auto' | 'on' | 'off' = 'auto'

    @Configurable(DTO.Number().port())
    public readonly seedPort: number = 8000

    /**
     * The port of the container forwarded to the Kubernetes API
     */
    @Configurable(DTO.Number().port())
    public readonly apiPort: number = 6443

    /**
     * The k3s release of a new cluster. The nodes that have k3s keep their version, and the ones added get the version of
     * the server
     */
    @Configurable(DTO.String().pattern(/^v\d+\.\d+\.\d+[\w.+-]*$/))
    public readonly k3sVersion: string = 'v1.37.3+k3s1'

    /**
     * Where the k3s releases are downloaded from: <url>/<version>/<file>
     */
    @Configurable(DTO.String().uri())
    public readonly k3sDownloadUrl: string = 'https://github.com/k3s-io/k3s/releases/download'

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

    /**
     * The numbers of the nodes, from 1. Node 1 is the k3s server, the others are agents
     */
    public get indices(): number[] {
        return Array.from({length: this.nodes}, (_: unknown, position: number): number => position + 1)
    }

    public get gateway(): string {
        return `${this.netPrefix}.1`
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

    public nodeName(index: number): string {
        return `node${index}`
    }

    public nodeAddress(index: number): string {
        return `${this.netPrefix}.${10 + index}`
    }

    public nodeMac(index: number): string {
        return `52:54:00:6b:6e:${index.toString(16).padStart(2, '0')}`
    }

    public nodeTap(index: number): string {
        return `k3tap${index}`
    }

    public nodeDirectory(index: number): string {
        return `${this.storage}/nodes/${this.nodeName(index)}`
    }

    public serialLog(index: number): string {
        return `${this.logDirectory}/${this.nodeName(index)}.serial.log`
    }
}
