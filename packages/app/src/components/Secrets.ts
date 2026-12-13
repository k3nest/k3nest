import {Component, type ILogger} from 'lakutata'
import {Inject} from 'lakutata/decorator/di'
import {randomBytes} from 'node:crypto'
import {existsSync} from 'node:fs'
import {chmod, mkdir, readFile, rename, writeFile} from 'node:fs/promises'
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

    protected get tokenFile(): string {
        return `${this.spec.clusterDirectory}/token`
    }

    /**
     * The key the supervisor enters the guests with
     */
    public get privateKeyFile(): string {
        return `${this.spec.clusterDirectory}/ssh/id_ed25519`
    }

    /**
     * Generate what the storage does not have
     */
    public async ensure(): Promise<void> {
        for (const directory of [this.spec.clusterDirectory, `${this.spec.clusterDirectory}/ssh`]) {
            await mkdir(directory, {recursive: true})
            await chmod(directory, 0o700)
        }
        if (!await this.token().catch((): string => '')) {
            //Written aside, then renamed: a container killed at this point leaves no truncated token
            const temporary: string = `${this.tokenFile}.tmp`
            await writeFile(temporary, randomBytes(24).toString('hex'), {mode: 0o600})
            await rename(temporary, this.tokenFile)
            this.log.info('Generated the cluster token: %s', this.tokenFile)
        }
        if (!existsSync(this.privateKeyFile)) {
            await run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'k3nest-dev', '-f', this.privateKeyFile])
            this.log.info('Generated the SSH key of the nodes: %s', this.privateKeyFile)
        }
    }

    /**
     * The token the nodes join the cluster with
     */
    public async token(): Promise<string> {
        return (await readFile(this.tokenFile, 'utf8')).trim()
    }

    public async publicKey(): Promise<string> {
        return (await readFile(`${this.privateKeyFile}.pub`, 'utf8')).trim()
    }
}
