import {Component, type ILogger} from 'lakutata'
import {Inject} from 'lakutata/decorator/di'
import {existsSync} from 'node:fs'
import {readdir} from 'node:fs/promises'
import path from 'node:path'
import {SetupException} from '../exceptions/SetupException.js'
import {download, downloadText, findChecksum, throttled} from '../lib/download.js'
import {ARCHITECTURES} from '../lib/machine.js'
import {run} from '../lib/process.js'
import type {ClusterSpec} from './ClusterSpec.js'
import type {Host} from './Host.js'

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
     * @param progress called with the number of bytes there, and how many there will be when it is known
     */
    public async ensure(signal: AbortSignal, progress?: (done: number, total?: number) => void): Promise<void> {
        if (existsSync(this.file)) return
        const name: string = path.basename(this.file)
        const sumsUrl: string = this.spec.baseImageSumsUrl ?? `https://cloud-images.ubuntu.com/${this.spec.ubuntuRelease}/current/SHA256SUMS`
        const checksum: string | undefined = findChecksum(await downloadText(sumsUrl, signal), name)
        if (!checksum) throw new SetupException('{sums} has no checksum for {name}', {sums: sumsUrl, name: name})
        this.log.info('Downloading the base image %s', this.url)
        const report = throttled(10000, (done: number): void => this.log.info('Downloading the base image: %d MiB', Math.round(done / 1048576)))
        await download(this.url, this.file, {
            signal: signal,
            checksum: checksum,
            progress: (done: number, total?: number): void => {
                report(done)
                progress?.(done, total)
            }
        })
        this.log.info('Base image verified: %s', this.file)
    }
}
