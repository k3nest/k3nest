import {afterEach, beforeEach, describe, it} from 'node:test'
import assert from 'node:assert'
import {Component, Container} from 'lakutata'
import {Logger} from 'lakutata/com/logger'
import {setImmediate as turn} from 'node:timers/promises'
import {ClusterSpec} from '../components/ClusterSpec.js'
import type {K3sState} from '../components/Provisioner.js'
import {Reconciler} from '../components/Reconciler.js'

const calls: string[] = []

class FakeNodes extends Component {
    /**
     * The nodes whose installation is recorded as complete
     */
    public readonly installed: Set<number> = new Set()

    public isIncomplete(index: number): boolean {
        return !this.installed.has(index)
    }

    public async discard(index: number, graceful: boolean): Promise<void> {
        calls.push(`discard ${index} ${graceful ? 'gracefully' : 'at once'}`)
    }

    public async start(index: number): Promise<void> {
        calls.push(`start ${index}`)
    }
}

class FakeProvisioner extends Component {
    public readonly states: Map<number, K3sState> = new Map()

    public finish: () => void

    public state(index: number): K3sState {
        return this.states.get(index)!
    }

    public fail(index: number, reason: string): void {
        calls.push(`fail ${index}: ${reason}`)
    }

    public async provision(index: number, _signal: AbortSignal): Promise<void> {
        calls.push(`provision ${index}`)
        await new Promise<void>((resolve: () => void): void => void (this.finish = resolve))
    }
}

class FakeGuestAccess extends Component {
    public disconnect(index: number): void {
        calls.push(`disconnect ${index}`)
    }
}

class FakeReleases extends Component {
    public failure: Error | undefined

    public async current(): Promise<void> {
        calls.push('release')
        if (this.failure) throw this.failure
    }
}

class FakeSeeds extends Component {
    public async write(index: number): Promise<void> {
        calls.push(`seed ${index}`)
    }
}

class FakeShutdown extends Component {
    public register(): void {
    }
}

class Unused extends Component {
}

/**
 * Does not bring a cluster up by itself
 */
class IdleReconciler extends Reconciler {
    protected async launched(): Promise<void> {
    }
}

describe('Rebuilding a node', (): void => {
    let container: Container
    let reconciler: Reconciler
    let provisioner: FakeProvisioner
    let nodes: FakeNodes

    beforeEach(async (): Promise<void> => {
        calls.length = 0
        container = new Container()
        await container.registerNamed('log', Logger, {level: 'silent'})
        await container.registerNamed('spec', ClusterSpec)
        await container.registerNamed('nodes', FakeNodes)
        await container.registerNamed('provisioner', FakeProvisioner)
        await container.registerNamed('guestAccess', FakeGuestAccess)
        await container.registerNamed('seeds', FakeSeeds)
        await container.registerNamed('shutdown', FakeShutdown)
        await container.registerNamed('k3sReleases', FakeReleases)
        for (const name of ['baseImages', 'secrets', 'network', 'dnsmasq', 'kubeconfig']) await container.registerNamed(name, Unused)
        provisioner = await container.get<FakeProvisioner>('provisioner')
        nodes = await container.get<FakeNodes>('nodes')
        reconciler = await container.set(IdleReconciler)
    })

    afterEach((): Promise<void> => container.destroy())

    it('replaces a node that failed, the server too', async (): Promise<void> => {
        for (const index of [1, 2]) {
            calls.length = 0
            provisioner.states.set(index, 'failed')
            reconciler.rebuild(index, false)
            assert.throws((): void => reconciler.rebuild(index, false), /being rebuilt already/)
            while (!calls.includes(`provision ${index}`)) await turn()
            assert.deepStrictEqual(calls, ['release', `discard ${index} at once`, `disconnect ${index}`, `seed ${index}`, `start ${index}`, `provision ${index}`])
            provisioner.finish()
        }
    })

    it('replaces an agent that is installed only when forced', async (): Promise<void> => {
        nodes.installed.add(2)
        provisioner.states.set(2, 'installed')
        assert.throws((): void => reconciler.rebuild(2, false), {errno: 'E_REFUSED', message: /--force/})
        assert.deepStrictEqual(calls, [])
        reconciler.rebuild(2, true)
        while (calls.length < 2) await turn()
        assert.deepStrictEqual(calls.slice(0, 2), ['release', 'discard 2 gracefully'])
    })

    it('replaces an agent that is installed but does not answer', async (): Promise<void> => {
        nodes.installed.add(2)
        provisioner.states.set(2, 'waiting for the node')
        assert.throws((): void => reconciler.rebuild(2, false), /--force/)
        //The supervisor waits for it, for ever
        let cancelled: boolean = false
        provisioner.provision = async (index: number, signal: AbortSignal): Promise<void> => {
            calls.push(`provision ${index}`)
            await new Promise((_: unknown, reject: (reason: unknown) => void): void => signal.addEventListener('abort', (): void => {
                cancelled = true
                reject(signal.reason)
            }))
        }
        const waiting: Promise<void> = (reconciler as unknown as { provision(index: number, signal: AbortSignal): Promise<void> }).provision(2, new AbortController().signal)
        reconciler.rebuild(2, true)
        await waiting
        assert.strictEqual(cancelled, true)
        while (calls.length < 7) await turn()
        assert.deepStrictEqual(calls, ['provision 2', 'release', 'discard 2 gracefully', 'disconnect 2', 'seed 2', 'start 2', 'provision 2'])
    })

    it('deletes nothing when the files of k3s cannot be had', async (): Promise<void> => {
        nodes.installed.add(2)
        ;(await container.get<FakeReleases>('k3sReleases')).failure = new Error('no route to host')
        reconciler.rebuild(2, true)
        while (calls.length < 1) await turn()
        for (let turns: number = 0; turns < 5; turns++) await turn()
        //Left as it was, and not called failed
        assert.deepStrictEqual(calls, ['release'])
        nodes.installed.clear()
        provisioner.states.set(2, 'failed')
        reconciler.rebuild(2, false)
        while (calls.length < 3) await turn()
        assert.deepStrictEqual(calls.slice(1), ['release', 'fail 2: it could not be rebuilt: no route to host'])
    })

    it('never replaces the server of a cluster, nor a node being installed', async (): Promise<void> => {
        nodes.installed.add(1)
        for (const state of ['installed', 'waiting for the node'] as K3sState[]) {
            provisioner.states.set(1, state)
            assert.throws((): void => reconciler.rebuild(1, true), /would destroy the cluster/)
        }
        for (const state of ['waiting for the node', 'copying', 'waiting for the server', 'installing'] as K3sState[]) {
            provisioner.states.set(2, state)
            assert.throws((): void => reconciler.rebuild(2, true), /is being installed/)
        }
        assert.deepStrictEqual(calls, [])
    })
})
