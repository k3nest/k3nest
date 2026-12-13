import {Component, type ILogger} from 'lakutata'
import {Inject} from 'lakutata/decorator/di'
import {existsSync} from 'node:fs'
import {mkdir, readFile, rename, writeFile} from 'node:fs/promises'
import {SetupException} from '../exceptions/SetupException.js'
import {checksumOf, download, downloadText, findChecksum} from '../lib/download.js'
import {RELEASE_FILES} from '../lib/k3s.js'
import type {ClusterSpec} from './ClusterSpec.js'
import type {Host} from './Host.js'
import type {Nodes} from './Nodes.js'

/**
 * A file in the storage, with its SHA-256
 */
export interface Artifact {
    file: string
    checksum: string
}

/**
 * What a node is installed with
 */
export interface K3sRelease {
    version: string
    binary: Artifact
    /**
     * The archive of the images k3s itself runs
     */
    images: Artifact
    installer: Artifact
}

/**
 * The k3s releases, downloaded once and kept in the storage: the nodes get them from the supervisor, never from the
 * internet
 */
export class K3sReleases extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Inject('spec')
    protected readonly spec: ClusterSpec

    @Inject('host')
    protected readonly host: Host

    @Inject('nodes')
    protected readonly nodes: Nodes

    readonly #pending: Map<string, Promise<K3sRelease>> = new Map()

    /**
     * The version the nodes are installed with: the one of the cluster once its server is installed, as an agent must not be
     * newer than its server; until then the one asked for
     */
    public async version(): Promise<string> {
        if (this.nodes.isIncomplete(1)) return this.spec.k3sVersion
        return (await readFile(this.versionFile, 'utf8')).trim()
    }

    /**
     * Record the version of the cluster, when its server is installed
     * @param version
     */
    public async recordVersion(version: string): Promise<void> {
        await writeFile(`${this.versionFile}.tmp`, `${version}\n`)
        await rename(`${this.versionFile}.tmp`, this.versionFile)
    }

    protected get versionFile(): string {
        return `${this.spec.clusterDirectory}/k3s-version`
    }

    /**
     * Get the release the nodes are installed with
     * @param signal
     */
    public async current(signal: AbortSignal): Promise<K3sRelease> {
        return this.ensure(await this.version(), signal)
    }

    /**
     * Get a release, downloading what the storage does not have. The nodes ask for it at the same time: it is done once
     * @param version
     * @param signal
     */
    public ensure(version: string, signal: AbortSignal): Promise<K3sRelease> {
        let release: Promise<K3sRelease> | undefined = this.#pending.get(version)
        if (!release) {
            release = this.prepare(version, signal).finally((): unknown => this.#pending.delete(version))
            this.#pending.set(version, release)
        }
        return release
    }

    protected async prepare(version: string, signal: AbortSignal): Promise<K3sRelease> {
        const names = RELEASE_FILES[this.host.plan.architecture]
        const directory: string = `${this.spec.storage}/k3s/${version}`
        const tag: string = encodeURIComponent(version)
        const url: string = `${this.spec.k3sDownloadUrl}/${tag}`
        await mkdir(directory, {recursive: true})
        const sums: string = await this.text(`${directory}/${names.sums}`, `${url}/${names.sums}`, signal, (content: string): boolean =>
            [names.binary, names.images].every((name: string): boolean => !!findChecksum(content, name)))
        const artifact = async (name: string): Promise<Artifact> => {
            const file: string = `${directory}/${name}`
            const checksum: string = findChecksum(sums, name)!
            //What is kept is verified too: it is about to be installed
            if (existsSync(file) && await checksumOf(file, signal) === checksum) return {file: file, checksum: checksum}
            this.log.info('Downloading k3s %s: %s', version, name)
            await download(`${url}/${name}`, file, {
                signal: signal,
                checksum: checksum,
                progress: (size: number): void => this.log.info('Downloading k3s %s: %s, %d MiB', version, name, size)
            })
            return {file: file, checksum: checksum}
        }
        const binary: Artifact = await artifact(names.binary)
        const images: Artifact = await artifact(names.images)
        //The script of the same version. No checksum is published for it
        const installer: string = `${directory}/install.sh`
        await this.text(installer, this.spec.k3sInstallerUrl ?? `https://raw.githubusercontent.com/k3s-io/k3s/${tag}/install.sh`, signal,
            (content: string): boolean => content.startsWith('#!') && content.includes('INSTALL_K3S_SKIP_DOWNLOAD'))
        return {version: version, binary: binary, images: images, installer: {file: installer, checksum: await checksumOf(installer, signal)}}
    }

    /**
     * A text of a release, for which no checksum is published. One that does not look like what it should be, such as the
     * empty file a power cut leaves, is downloaded again
     */
    protected async text(file: string, url: string, signal: AbortSignal, valid: (content: string) => boolean): Promise<string> {
        const present: string = await readFile(file, 'utf8').catch((): string => '')
        if (valid(present)) return present
        const content: string = await downloadText(url, signal)
        if (!valid(content)) throw new SetupException('{url} is not what it should be', {url: url})
        await writeFile(`${file}.tmp`, content)
        await rename(`${file}.tmp`, file)
        return content
    }
}
