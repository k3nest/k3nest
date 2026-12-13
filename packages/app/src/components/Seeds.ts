import {Component} from 'lakutata'
import {Inject} from 'lakutata/decorator/di'
import {mkdir, writeFile} from 'node:fs/promises'
import {renderSeed, type Seed} from '../lib/seed.js'
import type {ClusterSpec} from './ClusterSpec.js'
import type {Secrets} from './Secrets.js'

/**
 * Writes the cloud-init seeds of the nodes, which the SeedServer serves
 */
export class Seeds extends Component {
    @Inject('spec')
    protected readonly spec: ClusterSpec

    @Inject('secrets')
    protected readonly secrets: Secrets

    /**
     * Write the seed of a node
     * @param index
     */
    public async write(index: number): Promise<void> {
        const directory: string = `${this.spec.seedDirectory}/${this.spec.nodeName(index)}`
        await mkdir(directory, {recursive: true, mode: 0o700})
        const seed: Seed = renderSeed(this.spec, index, await this.secrets.publicKey())
        for (const [file, content] of Object.entries(seed)) await writeFile(`${directory}/${file}`, content, {mode: 0o600})
    }
}
