import {Component, type ILogger} from 'lakutata'
import {Inject} from 'lakutata/decorator/di'
import {existsSync} from 'node:fs'
import {mkdir, readFile} from 'node:fs/promises'
import path from 'node:path'
import type {Architecture} from 'shared'
import {K3S_SOURCES, type K3sSource, SOURCE_URL} from 'shared/releases'
import {SetupException} from '../exceptions/SetupException.js'
import {checksumOf, download, downloadText, findChecksum, throttled} from '../lib/download.js'
import {writeDurably} from '../lib/durableFile.js'
import {GITHUB_RELEASES, RELEASE_FILES, releasePlace, type ReleasePlace} from '../lib/k3s.js'
import {abortable} from '../lib/signals.js'
import type {ClusterSpec} from './ClusterSpec.js'
import type {NodeRegistry} from './NodeRegistry.js'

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
 * Called with the number of bytes of a file that are there, and how many there will be when it is known
 */
export type DownloadProgress = (done: number, total?: number) => void

/**
 * The k3s releases, downloaded once and kept in the storage: the nodes get them from the supervisor, never from the
 * internet
 */
export class K3sReleases extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Inject('spec')
    protected readonly spec: ClusterSpec

    @Inject('registry')
    protected readonly registry: NodeRegistry

    /**
     * The releases being prepared, with how many wait for each: it goes on until nobody does
     */
    readonly #pending: Map<string, { release: Promise<K3sRelease>, waiting: number, abort: AbortController }> = new Map()

    /**
     * The version the nodes are installed with: the one of the cluster once its server is installed, as an agent must not be
     * newer than its server; until then the one asked for
     */
    public async version(): Promise<string> {
        if (this.registry.server?.installation !== 'complete') return this.spec.k3sVersion
        return (await readFile(this.versionFile, 'utf8')).trim()
    }

    /**
     * Record the version of the cluster, when its server is installed
     * @param version
     */
    public async recordVersion(version: string): Promise<void> {
        await writeDurably(this.versionFile, `${version}\n`)
    }

    /**
     * Where the files are downloaded from: what was chosen in the settings, otherwise what the environment says
     */
    public async source(): Promise<K3sSource> {
        try {
            const {from, url} = JSON.parse(await readFile(this.sourceFile, 'utf8')) as { from: K3sSource['from'], url?: string }
            if (from === 'custom' ? SOURCE_URL.test(url ?? '') : K3S_SOURCES.includes(from)) return from === 'custom' ? {from: from, url: url!} : {from: from}
        } catch {
            //Nothing was chosen
        }
        return this.spec.k3sDownloadUrl === GITHUB_RELEASES ? {from: 'github'} : {from: 'custom', url: this.spec.k3sDownloadUrl}
    }

    /**
     * Choose another source, for the downloads that begin from now on. What the storage has stays as it is
     * @param source
     */
    public async setSource(source: K3sSource): Promise<void> {
        await mkdir(path.dirname(this.sourceFile), {recursive: true})
        await writeDurably(this.sourceFile, `${JSON.stringify(source)}\n`)
        this.log.info('k3s is downloaded from %s', source.from === 'custom' ? source.url : source.from)
    }

    protected get sourceFile(): string {
        return `${this.spec.storage}/k3s/source.json`
    }

    protected get versionFile(): string {
        return `${this.spec.clusterDirectory}/k3s-version`
    }

    /**
     * Get the release the nodes are installed with
     * @param architecture
     * @param signal
     * @param progress
     */
    public async current(architecture: Architecture, signal: AbortSignal, progress?: DownloadProgress): Promise<K3sRelease> {
        return this.ensure(await this.version(), architecture, signal, progress)
    }

    /**
     * Whether the storage has all the files of a release. They are verified when they are used
     * @param version
     * @param architecture
     */
    public has(version: string, architecture: Architecture): boolean {
        const {binary, images, sums} = RELEASE_FILES[architecture]
        const there = (name: string): boolean => existsSync(`${this.directory(version)}/${name}`)
        return [binary, sums, 'install.sh'].every(there) && Object.values(images).some(there)
    }

    /**
     * Get a release, downloading what the storage does not have. The nodes ask for it at the same time: it is done once
     * @param version
     * @param architecture
     * @param signal
     * @param progress of the download of the file that is being downloaded. Only of the first who asks
     */
    public async ensure(version: string, architecture: Architecture, signal: AbortSignal, progress?: DownloadProgress): Promise<K3sRelease> {
        const key: string = `${version} ${architecture}`
        let pending = this.#pending.get(key)
        if (!pending || pending.abort.signal.aborted) {
            const abort: AbortController = new AbortController()
            const begun = {release: this.prepare(version, architecture, abort.signal, progress), waiting: 0, abort: abort}
            const forget = (): void => {
                if (this.#pending.get(key) === begun) this.#pending.delete(key)
            }
            begun.release.then(forget, forget)
            this.#pending.set(key, pending = begun)
        }
        pending.waiting++
        try {
            return await abortable(pending.release, signal)
        } finally {
            if (!--pending.waiting) pending.abort.abort()
        }
    }

    protected directory(version: string): string {
        return `${this.spec.storage}/k3s/${version}`
    }

    protected async prepare(version: string, architecture: Architecture, signal: AbortSignal, progress?: DownloadProgress): Promise<K3sRelease> {
        const names = RELEASE_FILES[architecture]
        const directory: string = this.directory(version)
        const {url, archive, installers}: ReleasePlace = releasePlace(await this.source(), version, this.spec.k3sInstallerUrl)
        const wanted: string = names.images[archive]
        await mkdir(directory, {recursive: true})
        const sums: string = await this.text(`${directory}/${names.sums}`, [`${url}/${names.sums}`], signal, (content: string): boolean =>
            [names.binary, wanted].every((name: string): boolean => !!findChecksum(content, name)))
        //What is kept is verified too: it is about to be installed
        const kept = async (name: string): Promise<Artifact | undefined> => {
            const file: string = `${directory}/${name}`
            const checksum: string | undefined = findChecksum(sums, name)
            return checksum && existsSync(file) && await checksumOf(file, signal) === checksum ? {file: file, checksum: checksum} : undefined
        }
        const artifact = async (name: string): Promise<Artifact> => {
            const present: Artifact | undefined = await kept(name)
            if (present) return present
            const file: string = `${directory}/${name}`
            const checksum: string = findChecksum(sums, name)!
            this.log.info('Downloading k3s %s: %s', version, name)
            const report = throttled(10000, (done: number): void => this.log.info('Downloading k3s %s: %s, %d MiB', version, name, Math.round(done / 1048576)))
            await download(`${url}/${name}`, file, {
                signal: signal,
                checksum: checksum,
                progress: (done: number, total?: number): void => {
                    report(done)
                    progress?.(done, total)
                }
            })
            return {file: file, checksum: checksum}
        }
        const binary: Artifact = await artifact(names.binary)
        //The archive another source had is as good
        const images: Artifact = await kept(names.images[archive === 'zst' ? 'gz' : 'zst']) ?? await artifact(wanted)
        //The script of the same version, where the source has it. No checksum is published for it
        const installer: string = `${directory}/install.sh`
        await this.text(installer, installers, signal,
            (content: string): boolean => content.startsWith('#!') && content.includes('INSTALL_K3S_SKIP_DOWNLOAD'))
        return {version: version, binary: binary, images: images, installer: {file: installer, checksum: await checksumOf(installer, signal)}}
    }

    /**
     * A text of a release, for which no checksum is published. One that does not look like what it should be, such as the
     * empty file a power cut leaves, is downloaded again
     * @param file
     * @param urls where it may be, in this order
     * @param signal
     * @param valid
     */
    protected async text(file: string, [url, ...others]: string[], signal: AbortSignal, valid: (content: string) => boolean): Promise<string> {
        const present: string = await readFile(file, 'utf8').catch((): string => '')
        if (valid(present)) return present
        try {
            const content: string = await downloadText(url, signal)
            if (!valid(content)) throw new SetupException('{url} is not what it should be', {url: url})
            await writeDurably(file, content)
            return content
        } catch (error) {
            if (signal.aborted || !others.length) throw error
            return this.text(file, others, signal, valid)
        }
    }
}
