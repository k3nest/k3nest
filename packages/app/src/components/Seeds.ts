import {Component, type ILogger} from 'lakutata'
import {Inject} from 'lakutata/decorator/di'
import {mkdir, writeFile} from 'node:fs/promises'
import {renderSeed} from '../lib/seed.js'
import type {ClusterSpec} from './ClusterSpec.js'
import type {Secrets} from './Secrets.js'

/**
 * Writes the cloud-init seeds of the nodes, which the SeedServer serves
 */
export class Seeds extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Inject('spec')
    protected readonly spec: ClusterSpec

    @Inject('secrets')
    protected readonly secrets: Secrets

    /**
     * Write the seed of a node. It carries the cluster token: only root can read it
     * @param index
     */
    public async write(index: number): Promise<void> {
        const directory: string = `${this.spec.seedDirectory}/${this.spec.nodeName(index)}`
        await mkdir(directory, {recursive: true, mode: 0o700})
        const seed = renderSeed(this.spec, index, {token: await this.secrets.token(), publicKey: await this.secrets.publicKey()})
        for (const [file, content] of Object.entries(seed)) await writeFile(`${directory}/${file}`, content, {mode: 0o600})
        this.log.info('%s: seed written (%s, k3s %s)', this.spec.nodeName(index), index === 1 ? 'server' : 'agent', this.spec.k3sVersion)
    }
}
