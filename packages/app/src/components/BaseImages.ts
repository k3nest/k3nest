import {Component, type ILogger} from 'lakutata'
import {Inject} from 'lakutata/decorator/di'
import {createHash, type Hash} from 'node:crypto'
import {createReadStream, existsSync} from 'node:fs'
import {mkdir, readdir, rename, stat} from 'node:fs/promises'
import path from 'node:path'
import {pipeline} from 'node:stream/promises'
import {SetupException} from '../exceptions/SetupException.js'
import {ARCHITECTURES} from '../lib/machine.js'
import {run} from '../lib/process.js'
import type {ClusterSpec} from './ClusterSpec.js'
import type {Host} from './Host.js'

/**
 * Find the checksum of a file in a SHA256SUMS file
 * @param sums its content: a checksum, a space, "*" or a space, and a file name on each line
 * @param name
 */
export function findChecksum(sums: string, name: string): string | undefined {
    for (const line of sums.split('\n')) {
        const [, checksum, file] = line.match(/^([0-9a-f]{64}) [ *](.+)$/) ?? []
        if (file === name) return checksum
    }
    return undefined
}

/**
 * The cloud image the disks of the nodes are based on: downloaded once, verified, then never written to
 */
export class BaseImages extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Inject('spec')
    protected readonly spec: ClusterSpec

    @Inject('host')
    protected readonly host: Host

    /**
     * Where the image is downloaded from
     */
    public get url(): string {
        const release: string = this.spec.ubuntuRelease
        return this.spec.baseImageUrl
            ?? `https://cloud-images.ubuntu.com/${release}/current/${release}-server-cloudimg-${ARCHITECTURES[this.host.plan.architecture].image}.img`
    }

    /**
     * Where the image is in the storage
     */
    public get file(): string {
        return `${this.spec.storage}/base/${path.posix.basename(new URL(this.url).pathname)}`
    }

    /**
     * Refuse the disks made from another image, such as the ones of a volume used with the other architecture: their
     * overlays mean nothing on top of this one. Done before anything is downloaded
     */
    public async checkDisks(): Promise<void> {
        const nodes: string = `${this.spec.storage}/nodes`
        for (const node of await readdir(nodes).catch((): string[] => [])) {
            const disk: string = `${nodes}/${node}/disk.qcow2`
            if (!existsSync(disk)) continue
            const backing: string | undefined = await this.backingFile(disk)
            if (backing !== this.file) throw new SetupException(
                '{disk} is based on {backing}, but the guests ({architecture}) need {image}. Use another volume, set GUEST_ARCH to match, or reset the nodes by deleting {nodes}',
                {disk: disk, backing: backing ?? 'nothing', architecture: this.host.plan.architecture, image: this.file, nodes: nodes}
            )
        }
    }

    /**
     * The image a disk is based on
     * @param disk
     */
    public async backingFile(disk: string): Promise<string | undefined> {
        //-U: the disk of a running node is locked
        return (JSON.parse(await run('qemu-img', ['info', '-U', '--output=json', disk])) as Record<string, string | undefined>)['backing-filename']
    }

    /**
     * Download the image unless the storage has it
     * @param signal
     */
    public async ensure(signal: AbortSignal): Promise<void> {
        if (existsSync(this.file)) return
        const name: string = path.basename(this.file)
        const partial: string = `${this.file}.part`
        const sumsUrl: string = this.spec.baseImageSumsUrl ?? `https://cloud-images.ubuntu.com/${this.spec.ubuntuRelease}/current/SHA256SUMS`
        await mkdir(path.dirname(this.file), {recursive: true})
        //curl rather than fetch(): it follows the proxy of the environment, and tries again
        const expected: string | undefined = findChecksum(await run('curl', ['-fsSL', '--retry', '3', sumsUrl], signal), name)
        if (!expected) throw new SetupException('{sums} has no checksum for {name}', {sums: sumsUrl, name: name})
        this.log.info('Downloading the base image %s', this.url)
        const progress: NodeJS.Timeout = setInterval((): void => {
            stat(partial).then(({size}): void => this.log.info('Downloading the base image: %d MiB', Math.round(size / 1048576)), (): void => undefined)
        }, 10000)
        try {
            await run('curl', ['-fL', '--retry', '3', '--no-progress-meter', '-o', partial, this.url], signal)
        } finally {
            clearInterval(progress)
        }
        const hash: Hash = createHash('sha256')
        await pipeline(createReadStream(partial), hash, {signal: signal})
        if (hash.digest('hex') !== expected) throw new SetupException('The checksum of {url} is not the one of {sums}', {url: this.url, sums: sumsUrl})
        await rename(partial, this.file)
        this.log.info('Base image verified: %s', this.file)
    }
}
