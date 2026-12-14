import {Component} from 'lakutata'
import {Inject} from 'lakutata/decorator/di'
import {mkdir, rm, writeFile} from 'node:fs/promises'
import {renderSeed, type Seed} from '../lib/seed.js'
import type {ClusterSpec} from './ClusterSpec.js'
import type {NodeRegistry} from './NodeRegistry.js'
import type {Secrets} from './Secrets.js'

/**
 * Writes the cloud-init seeds of the nodes, which the SeedServer serves
 */
export class Seeds extends Component {
    @Inject('spec')
    protected readonly spec: ClusterSpec

    @Inject('registry')
    protected readonly registry: NodeRegistry

    @Inject('secrets')
    protected readonly secrets: Secrets

    /**
     * Write the seed of a node
     * @param name
     */
    public async write(name: string): Promise<void> {
        const directory: string = `${this.spec.seedDirectory}/${name}`
        await mkdir(directory, {recursive: true, mode: 0o700})
        const seed: Seed = renderSeed(this.spec, name, this.registry.nodes, await this.secrets.publicKey())
        for (const [file, content] of Object.entries(seed)) await writeFile(`${directory}/${file}`, content, {mode: 0o600})
    }

    /**
     * Delete the seed of a node
     * @param name
     */
    public async remove(name: string): Promise<void> {
        await rm(`${this.spec.seedDirectory}/${name}`, {recursive: true, force: true})
    }
}
