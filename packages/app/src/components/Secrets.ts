import {Component, type ILogger} from 'lakutata'
import {Inject} from 'lakutata/decorator/di'
import {randomBytes} from 'node:crypto'
import {existsSync} from 'node:fs'
import {chmod, mkdir, readFile} from 'node:fs/promises'
import {SetupException} from '../exceptions/SetupException.js'
import {writeDurably} from '../lib/durableFile.js'
import type {ClusterTokens} from '../lib/k3s.js'
import {run} from '../lib/process.js'
import type {ClusterSpec} from './ClusterSpec.js'

/**
 * The secrets of the cluster, generated once and kept in the storage. They are never logged, nor given as arguments to a
 * program
 */
export class Secrets extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Inject('spec')
    protected readonly spec: ClusterSpec

    /**
     * The tokens, once they were read: what is written to a file or shown is searched for them
     */
    #tokens: ClusterTokens | undefined

    /**
     * The key the supervisor enters the guests with
     */
    public get privateKeyFile(): string {
        return `${this.spec.clusterDirectory}/ssh/id_ed25519`
    }

    /**
     * Generate the secrets of a new cluster. Those of one that exists are never made again: others would not open it
     * @param exists whether there is a cluster
     */
    public async ensure(exists: boolean): Promise<void> {
        for (const directory of [this.spec.clusterDirectory, `${this.spec.clusterDirectory}/ssh`]) {
            await mkdir(directory, {recursive: true})
            await chmod(directory, 0o700)
        }
        for (const file of ['token', 'agent-token']) {
            const path: string = `${this.spec.clusterDirectory}/${file}`
            if ((await readFile(path, 'utf8').catch((): string => '')).trim()) continue
            if (exists) {
                this.log.error('%s is missing: no node can join until it is restored', path)
                continue
            }
            await writeDurably(path, randomBytes(24).toString('hex'))
            this.log.info('Generated a cluster token: %s', path)
        }
        if (!existsSync(this.privateKeyFile)) {
            if (exists) throw new SetupException('{file} is missing: the nodes cannot be entered without it. Restore it', {file: this.privateKeyFile})
            await run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'k3nest', '-f', this.privateKeyFile])
            this.log.info('Generated the SSH key of the nodes: %s', this.privateKeyFile)
        }
        //From here on they are taken out of what is kept and shown
        await this.tokens().catch((): void => undefined)
    }

    /**
     * What the nodes join the cluster with
     */
    public async tokens(): Promise<ClusterTokens> {
        const read = async (file: string): Promise<string> => {
            const token: string = (await readFile(`${this.spec.clusterDirectory}/${file}`, 'utf8')).trim()
            if (!token) throw new Error(`${this.spec.clusterDirectory}/${file} is empty`)
            return token
        }
        return this.#tokens ??= {server: await read('token'), agent: await read('agent-token')}
    }

    /**
     * A text without the tokens, should it have them: what a program in a node prints is not ours
     * @param text
     */
    public redact(text: string): string {
        return Object.values(this.#tokens ?? {}).reduce((result: string, token: string): string => result.replaceAll(token, '***'), text)
    }

    public async publicKey(): Promise<string> {
        return (await readFile(`${this.privateKeyFile}.pub`, 'utf8')).trim()
    }
}
