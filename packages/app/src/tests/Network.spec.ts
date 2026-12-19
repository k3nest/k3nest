import {afterEach, beforeEach, describe, it} from 'node:test'
import assert from 'node:assert'
import {Container} from 'lakutata'
import {Logger} from 'lakutata/com/logger'
import {mkdirSync, mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {ClusterSpec} from '../components/ClusterSpec.js'
import {Network} from '../components/Network.js'
import {hostInterface} from '../lib/interfaces.js'

/**
 * Whatever the machine is that runs the tests: one with Docker has the interface docker0
 */
class NetworkOfContainer extends Network {
    protected hostInterface(): Promise<string | undefined> {
        return Promise.resolve(undefined)
    }
}

class NetworkOfHost extends Network {
    protected hostInterface(): Promise<string | undefined> {
        return Promise.resolve('docker0')
    }
}

describe('Network', (): void => {
    let directory: string

    beforeEach((): void => void (directory = mkdtempSync(path.join(tmpdir(), 'k3n-'))))

    afterEach((): void => rmSync(directory, {recursive: true}))

    it('knows the network of the host by what a container never has', async (): Promise<void> => {
        const add = (name: string): void => void mkdirSync(path.join(directory, name), {recursive: true})
        assert.strictEqual(await hostInterface(path.join(directory, 'nothing')), undefined)
        //A container, also with our bridge in it
        for (const name of ['lo', 'eth0', 'k3br0/bridge', 'k3tap1']) add(name)
        assert.strictEqual(await hostInterface(directory), undefined)
        add('enp3s0/device')
        assert.strictEqual(await hostInterface(directory), 'enp3s0')
        rmSync(path.join(directory, 'enp3s0'), {recursive: true})
        add('docker0')
        assert.strictEqual(await hostInterface(directory), 'docker0')
    })

    const build = async (ports: Record<string, number>, kind: typeof Network = NetworkOfContainer): Promise<Network> => {
        const container: Container = new Container()
        await container.registerNamed('log', Logger, {level: 'silent'})
        await container.registerNamed('spec', ClusterSpec, ports)
        return container.build(kind, {ownPorts: {UI_PORT: 80, CONTROL_PORT: 7070}}).finally((): Promise<void> => container.destroy())
    }

    it('refuses the network of the host', async (): Promise<void> => {
        await assert.rejects(build({}, NetworkOfHost), {errno: 'E_SETUP', message: /docker0 is there/})
    })

    it('refuses to forward a port that something else uses', async (): Promise<void> => {
        const {forwardedPorts} = await build({apiPort: 7443})
        assert.deepStrictEqual(forwardedPorts, [['API_PORT', 7443, 6443]], 'nothing of what runs in the cluster')
        await assert.rejects(build({apiPort: 7070}), {errno: 'E_SETUP', message: /API_PORT is 7070, and so is CONTROL_PORT/})
        await assert.rejects(build({apiPort: 80}), {errno: 'E_SETUP', message: /API_PORT is 80, and so is UI_PORT/})
    })
})
