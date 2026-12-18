import {afterEach, beforeEach, describe, it} from 'node:test'
import assert from 'node:assert'
import {Component, Container} from 'lakutata'
import {Logger} from 'lakutata/com/logger'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {PassThrough, type Readable} from 'node:stream'
import {setTimeout as sleep} from 'node:timers/promises'
import type {Finding, Operation, OperationStep, Plan} from 'shared'
import type {KubeObject} from 'shared/health'
import {ClusterSpec} from '../components/ClusterSpec.js'
import {Operations} from '../components/Operations.js'
import {VolumeMoves} from '../components/VolumeMoves.js'
import {ClusterDownException, type KubernetesAccess, KubernetesException} from '../lib/kubernetes.js'

const CLAIMS: string = '/api/v1/namespaces/shop/persistentvolumeclaims'
const VOLUMES: string = '/api/v1/persistentvolumes'
const SETS: string = '/apis/apps/v1/namespaces/shop/statefulsets'
const PODS: string = '/api/v1/namespaces/shop/pods'

/**
 * A cluster as far as a move needs it: local-path makes and deletes volumes, claims get theirs, a StatefulSet has its pod. The disks of the
 * nodes are texts by their place
 */
class World implements KubernetesAccess {
    public readonly objects: Map<string, KubeObject> = new Map()

    public readonly disks: Map<string, string> = new Map()

    public readonly calls: string[] = []

    public down: boolean = false

    /**
     * Whether what is started becomes ready
     */
    public starts: boolean = true

    #made: number = 0

    public put(path: string, object: object): KubeObject {
        const made: KubeObject = structuredClone(object) as KubeObject
        made.metadata.uid ??= `uid-${++this.#made}`
        this.objects.set(path, made)
        return made
    }

    public volume(name: string, node: string, claim: string): KubeObject {
        const place: string = `/var/lib/rancher/k3s/storage/${name}_shop_${claim}`
        return this.put(`${VOLUMES}/${name}`, {
            metadata: {name: name, annotations: {'pv.kubernetes.io/provisioned-by': 'rancher.io/local-path'}},
            spec: {
                local: {path: place}, persistentVolumeReclaimPolicy: 'Delete', claimRef: {name: claim, namespace: 'shop'},
                nodeAffinity: {required: {nodeSelectorTerms: [{matchExpressions: [{key: 'kubernetes.io/hostname', operator: 'In', values: [node]}]}]}}
            },
            status: {phase: 'Bound'}
        })
    }

    public async isReady(): Promise<boolean> {
        return !this.down
    }

    public async list(path: string): Promise<KubeObject[]> {
        this.answer()
        return [...this.objects].filter(([at]: [string, KubeObject]): boolean => at.startsWith(`${path}/`)).map(([, object]): KubeObject => structuredClone(object))
    }

    public async get(path: string): Promise<KubeObject | undefined> {
        this.answer()
        return structuredClone(this.objects.get(path))
    }

    public async create(path: string, object: object): Promise<KubeObject> {
        this.answer()
        const {name} = (object as KubeObject).metadata
        if (this.objects.has(`${path}/${name}`)) throw new KubernetesException('AlreadyExists', `${name} already exists`)
        const made: KubeObject = this.put(`${path}/${name}`, {...object, status: {phase: 'Pending'}})
        this.calls.push(`create ${this.short(name)}`)
        const wanted: string | undefined = made.spec!.volumeName as string | undefined
        if (wanted) {
            const volume: KubeObject = this.objects.get(`${VOLUMES}/${wanted}`)!
            const {name: kept, uid} = volume.spec!.claimRef as { name: string, uid?: string }
            if (kept === name && !uid) volume.status = made.status = {phase: 'Bound'}
        } else {
            const node: string = made.metadata.annotations!['volume.kubernetes.io/selected-node']
            const volume: KubeObject = this.volume(`pvc-new-${node}`, node, name)
            this.disks.set(`${node}:${volume.spec!.local.path}`, '')
            made.spec!.volumeName = volume.metadata.name
            made.status = {phase: 'Bound'}
        }
        return structuredClone(made)
    }

    public async patch(path: string, changes: object): Promise<void> {
        this.answer()
        const object: KubeObject | undefined = this.objects.get(path)
        if (!object) throw new KubernetesException('NotFound', path)
        const {spec} = changes as { spec: Record<string, any> } // eslint-disable-line @typescript-eslint/no-explicit-any
        const before: string = JSON.stringify(object.spec)
        Object.assign(object.spec!, spec)
        for (const [key, value] of Object.entries(object.spec!.claimRef ?? {})) if (value === null) delete object.spec!.claimRef[key]
        //What was so already is no news
        if (JSON.stringify(object.spec) !== before) this.calls.push(`${this.short(object.metadata.name)} ${Object.entries(spec).map(([key, value]): string => key === 'claimRef' ? `for ${value.name}` : String(value)).join()}`)
        if (path.startsWith(SETS)) this.run(object)
        if (path.startsWith(VOLUMES)) this.clear(path, object)
    }

    public async delete(path: string, _signal: AbortSignal, uid?: string): Promise<boolean> {
        this.answer()
        const object: KubeObject | undefined = this.objects.get(path)
        if (!object || uid && object.metadata.uid !== uid) return false
        this.calls.push(`delete ${this.short(object.metadata.name)}`)
        this.objects.delete(path)
        const at: string = `${VOLUMES}/${object.spec!.volumeName}`
        const volume: KubeObject | undefined = this.objects.get(at)
        if (volume) {
            volume.status = {phase: 'Released'}
            this.clear(at, volume)
        }
        return true
    }

    public async evict(): Promise<never> {
        throw new Error('nothing is evicted here')
    }

    /**
     * The pod of the StatefulSet comes and goes with its replicas
     */
    public run(set: KubeObject): void {
        const replicas: number = Number(set.spec!.replicas)
        set.status = {readyReplicas: this.starts ? replicas : 0}
        if (!replicas) this.objects.delete(`${PODS}/db-0`)
        else this.put(`${PODS}/db-0`, {
            metadata: {name: 'db-0', namespace: 'shop', ownerReferences: [{kind: 'StatefulSet', name: 'db', controller: true}]},
            spec: {volumes: [{persistentVolumeClaim: {claimName: 'data'}}]}, status: {phase: 'Running'}
        })
    }

    /**
     * local-path deletes what nobody has, with its directory
     */
    protected clear(path: string, volume: KubeObject): void {
        if (volume.status?.phase !== 'Released' || volume.spec!.persistentVolumeReclaimPolicy !== 'Delete') return
        this.objects.delete(path)
        for (const place of this.disks.keys()) if (place.endsWith(volume.spec!.local.path as string)) this.disks.delete(place)
    }

    /**
     * Without the number of the operation in it
     */
    protected short(name: string): string {
        return name.replace(/^data-.+$/, 'beside')
    }

    protected answer(): void {
        if (this.down) throw new ClusterDownException('The Kubernetes API does not answer: {reason}', {reason: 'connection refused'})
    }
}

describe('Moving a volume', {timeout: 30000}, (): void => {
    const signal: AbortSignal = new AbortController().signal
    let directory: string
    let world: World
    let operations: Operations
    let moves: VolumeMoves
    let room: { size: number, free: number }
    /**
     * Spoils what is written on the other node, or fails
     */
    let spoil: ((text: string) => string) | undefined
    let copying: (() => Promise<void>) | undefined

    /**
     * A supervisor that starts on the same storage
     */
    async function open(): Promise<void> {
        const container: Container = new Container()
        await container.registerNamed('log', Logger, {level: 'silent'})
        await container.registerNamed('spec', ClusterSpec, {storage: directory})
        class Secrets extends Component {
            public redact(text: string): string {
                return text
            }
        }
        class Registry extends Component {
            public nodes: object[] = ['node1', 'node2', 'cloud'].map((name: string) => ({name: name, kind: name === 'cloud' ? 'external' : 'vm'}))

            public get(name: string): object {
                const found: object | undefined = this.nodes.find((node: object): boolean => (node as { name: string }).name === name)
                if (!found) throw new Error(`there is no ${name}`)
                return found
            }
        }
        class Lifecycle extends Component {
            public checkOpen(): void {
            }
        }
        const kubernetes: World = world
        class Kubernetes extends Component {
            public list = (path: string): Promise<KubeObject[]> => kubernetes.list(path)
            public get = (path: string): Promise<KubeObject | undefined> => kubernetes.get(path)
            public create = (path: string, object: object): Promise<KubeObject> => kubernetes.create(path, object)
            public patch = (path: string, changes: object): Promise<void> => kubernetes.patch(path, changes)
            public delete = (path: string, _signal: AbortSignal, uid?: string): Promise<boolean> => kubernetes.delete(path, _signal, uid)
        }
        const placeIn = (lines: string[]): string => lines.join(' ').match(/\/var\/lib\/rancher\/k3s\/storage\/[\w.-]+/)![0]
        class Access extends Component {
            public async waitUntilReachable(): Promise<void> {
            }

            public async runAsRoot(node: string, lines: string[], {input}: { input?: Readable } = {}): Promise<string> {
                if (lines[0].startsWith('df')) return `     Avail 1B-blocks\n${room.free + 1000}  10000\n`
                if (lines[0].startsWith('du')) return `${room.size}\t${placeIn(lines)}\n`
                const at: string = `${node}:${placeIn(lines)}`
                if (!input && lines[0].startsWith('find')) return void world.disks.set(at, '') as unknown as string
                const sum: string = `${Buffer.from(world.disks.get(at) ?? '').toString('hex').padStart(64, '0').slice(-64)}  -\n`
                //What anything looks like, and for the whole comparison the contents too
                if (!input) return lines.some((line: string): boolean => line.includes('xargs')) ? `${sum}${sum}` : sum
                let text: string = ''
                for await (const part of input) text += String(part)
                world.disks.set(at, spoil ? spoil(text) : text)
                return ''
            }

            public async readAsRoot(node: string, lines: string[]): Promise<{ output: Readable, ended: Promise<void> }> {
                const output: PassThrough = new PassThrough()
                const ended: Promise<void> = (async (): Promise<void> => {
                    await copying?.()
                    output.end(world.disks.get(`${node}:${placeIn(lines)}`))
                })()
                ended.catch((): void => void output.end())
                return {output: output, ended: ended}
            }
        }
        await container.registerNamed('secrets', Secrets)
        await container.registerNamed('registry', Registry)
        await container.registerNamed('lifecycle', Lifecycle)
        await container.registerNamed('kubernetes', Kubernetes)
        await container.registerNamed('nodeAccess', Access)
        await container.registerNamed('operations', Operations, {progressInterval: 1})
        operations = await container.get<Operations>('operations')
        moves = await container.set(VolumeMoves, {patience: 300, interval: 2})
        await operations.load()
    }

    beforeEach(async (): Promise<void> => {
        directory = mkdtempSync(path.join(tmpdir(), 'k3nest-moves-'))
        world = new World()
        room = {size: 1000, free: 5000}
        spoil = undefined
        copying = undefined
        for (const [name, architecture] of [['node1', 'arm64'], ['node2', 'arm64'], ['cloud', 'amd64']]) world.put(`/api/v1/nodes/${name}`, {metadata: {name: name, labels: {'kubernetes.io/hostname': name}}, status: {conditions: [{type: 'Ready', status: 'True'}], nodeInfo: {architecture: architecture}}})
        const volume: KubeObject = world.volume('pvc-old', 'node1', 'data')
        world.disks.set(`node1:${volume.spec!.local.path}`, 'all the data')
        world.put(`${CLAIMS}/data`, {
            metadata: {name: 'data', namespace: 'shop', labels: {app: 'db'}, annotations: {'example.com/owner': 'ada', 'pv.kubernetes.io/bind-completed': 'yes'}, ownerReferences: [{apiVersion: 'apps/v1', kind: 'StatefulSet', name: 'db', uid: 'uid-db'}]},
            spec: {accessModes: ['ReadWriteOnce'], resources: {requests: {storage: '1Gi'}}, storageClassName: 'local-path', volumeName: 'pvc-old'}, status: {phase: 'Bound'}
        })
        world.run(world.put(`${SETS}/db`, {metadata: {name: 'db', namespace: 'shop'}, spec: {replicas: 1}}))
        await open()
    })

    afterEach(async (): Promise<void> => {
        world.down = false
        await operations.stop()
        rmSync(directory, {recursive: true, force: true})
    })

    const order = async (to: string = 'node2'): Promise<Operation> => {
        const {hash}: Plan = await moves.plan('shop', 'data', to, signal)
        return moves.move('shop', 'data', to, {by: {kind: 'user', name: 'ada'}, plan: hash, allow: []}, signal)
    }

    const claim = (): KubeObject => world.objects.get(`${CLAIMS}/data`)!

    const disk = (node: string): string[] => [...world.disks].filter(([at]: [string, string]): boolean => at.startsWith(`${node}:`)).map(([, text]: [string, string]): string => text)

    const codes = ({findings}: Plan, level: Finding['level'] = 'blocker'): string[] => findings.filter((one: Finding): boolean => one.level === level).map(({code}: Finding): string => code)

    const untouched = (): void => {
        assert.deepStrictEqual([claim().spec!.volumeName, disk('node1'), disk('node2')], ['pvc-old', ['all the data'], []])
        assert.strictEqual(world.objects.get(`${VOLUMES}/pvc-old`)!.spec!.persistentVolumeReclaimPolicy, 'Delete')
        assert.strictEqual(world.objects.get(`${SETS}/db`)!.spec!.replicas, 1)
        assert.strictEqual([...world.objects.keys()].filter((at: string): boolean => at.startsWith(CLAIMS)).length, 1)
    }

    it('keeps the volume before anything stops, and deletes it after everything runs', async (): Promise<void> => {
        const plan: Plan = await moves.plan('shop', 'data', 'node2', signal)
        assert.deepStrictEqual([plan.startable, plan.confirm, codes(plan, 'warning'), codes(plan, 'note')], [true, 'simple', ['MOVE_STOPS'], ['MOVE_SIZE']])
        const {id, node, claim: about} = await order()
        assert.deepStrictEqual([node, about], ['node1', {namespace: 'shop', name: 'data', to: 'node2'}])
        assert.deepStrictEqual([operations.of('node1')?.id, operations.of('node2')?.id], [id, id], 'both nodes are taken')
        assert.strictEqual((await operations.settled(id)).state, 'succeeded')
        assert.deepStrictEqual(world.calls, [
            'pvc-old Retain', 'db 0', 'create beside', 'pvc-new-node2 Retain', 'delete beside', 'delete data', 'pvc-new-node2 for data', 'create data', 'db 1', 'pvc-new-node2 Delete', 'pvc-old Delete'
        ])
        assert.deepStrictEqual([disk('node1'), disk('node2')], [[], ['all the data']])
        //All that was on the claim, but for what Kubernetes wrote about its former volume
        const {metadata, spec, status} = claim()
        assert.deepStrictEqual([metadata.labels, metadata.annotations, metadata.ownerReferences, spec!.volumeName, spec!.resources, status!.phase],
            [{app: 'db'}, {'example.com/owner': 'ada'}, [{apiVersion: 'apps/v1', kind: 'StatefulSet', name: 'db', uid: 'uid-db'}], 'pvc-new-node2', {requests: {storage: '1Gi'}}, 'Bound'])
    })

    it('says why it cannot be done, and what is different there', async (): Promise<void> => {
        const why = async (to: string = 'node2'): Promise<string[]> => codes(await moves.plan('shop', 'data', to, signal))
        assert.deepStrictEqual(await why('node1'), ['MOVE_SAME_NODE'])
        assert.deepStrictEqual(codes(await moves.plan('shop', 'data', 'cloud', signal), 'warning'), ['MOVE_ARCHITECTURE', 'MOVE_STOPS'])
        room.free = 900
        assert.deepStrictEqual(await why(), ['MOVE_NO_ROOM'])
        room.free = 5000
        const set: KubeObject = world.objects.get(`${SETS}/db`)!
        set.spec!.persistentVolumeClaimRetentionPolicy = {whenScaled: 'Delete'}
        assert.deepStrictEqual(await why(), ['MOVE_DROPS_CLAIMS'])
        delete set.spec!.persistentVolumeClaimRetentionPolicy
        set.metadata.ownerReferences = [{kind: 'Database', name: 'x', controller: true}]
        assert.deepStrictEqual(await why(), ['MOVE_OPERATED'])
        delete set.metadata.ownerReferences
        //Another local volume of the same pod, and a pod that asks for a node by its affinity
        const other: KubeObject = world.volume('pvc-wal', 'node1', 'wal')
        world.put(`${CLAIMS}/wal`, {metadata: {name: 'wal', namespace: 'shop'}, spec: {volumeName: 'pvc-wal'}, status: {phase: 'Bound'}})
        const pod: KubeObject = world.objects.get(`${PODS}/db-0`)!
        pod.spec!.volumes.push({persistentVolumeClaim: {claimName: 'wal'}})
        assert.deepStrictEqual(await why(), ['MOVE_TIED'])
        other.spec!.nodeAffinity.required.nodeSelectorTerms[0].matchExpressions[0].values = ['node2']
        assert.deepStrictEqual(await why(), [])
        pod.spec!.affinity = {nodeAffinity: {requiredDuringSchedulingIgnoredDuringExecution: {nodeSelectorTerms: [{matchExpressions: [{key: 'kubernetes.io/hostname', operator: 'NotIn', values: ['node2']}]}]}}}
        assert.deepStrictEqual(await why(), ['MOVE_CANNOT_RUN'])
        delete pod.spec!.affinity
        pod.spec!.volumes = [{name: 'x', ephemeral: {}}, {persistentVolumeClaim: {claimName: 'data'}}]
        world.put(`${PODS}/lonely`, {metadata: {name: 'lonely', namespace: 'shop'}, spec: {volumes: [{persistentVolumeClaim: {claimName: 'data'}}], nodeSelector: {disk: 'fast'}}, status: {phase: 'Running'}})
        assert.deepStrictEqual(await why(), ['MOVE_OTHER_PODS', 'MOVE_CANNOT_RUN'])
        world.objects.delete(`${PODS}/lonely`)
        //What is in a path goes into a command of root
        for (const place of ['/var/lib/x;reboot', '/var/lib/../../etc', '/var/lib/$(id)', '/']) {
            world.objects.get(`${VOLUMES}/pvc-old`)!.spec!.local = {path: place}
            assert.deepStrictEqual(await why(), ['MOVE_NOT_LOCAL'], place)
        }
        world.objects.get(`${VOLUMES}/pvc-old`)!.spec = {nfs: {server: 'nas', path: '/x'}}
        assert.deepStrictEqual(await why(), ['MOVE_NOT_LOCAL'])
        world.objects.delete(`${CLAIMS}/data`)
        assert.deepStrictEqual(await why(), ['MOVE_UNBOUND'])
        await assert.rejects(moves.move('shop', 'data', 'node2', {by: {kind: 'user', name: 'ada'}, plan: 'old', allow: []}, signal), {errno: 'E_REFUSED', message: /MOVE_UNBOUND/})
    })

    it('can be taken back until the claim has its new volume', async (): Promise<void> => {
        let go: () => void = (): void => undefined
        copying = (): Promise<void> => new Promise<void>((resolve: () => void): void => void (go = resolve))
        const {id} = await order()
        while (operations.get(id).steps.find(({code}: OperationStep): boolean => code === 'copyVolume')!.state !== 'running') await sleep(2)
        assert.strictEqual(world.objects.has(`${PODS}/db-0`), false)
        await operations.decide(id, 'cancel')
        go()
        assert.strictEqual((await operations.settled(id)).state, 'cancelled')
        untouched()
    })

    it('never gives the claim a copy that is different', async (): Promise<void> => {
        spoil = (text: string): string => text.slice(1)
        const {id} = await order()
        const failed: Operation = await operations.settled(id)
        assert.deepStrictEqual([failed.state, failed.error?.code, claim().spec!.volumeName, disk('node1')], ['failed', 'E_MOVE_DIFFERENT', 'pvc-old', ['all the data']])
        await operations.decide(id, 'restore')
        assert.strictEqual((await operations.settled(id)).state, 'cancelled')
        untouched()
    })

    const late = (): void => {
        world.put(`${PODS}/late`, {metadata: {name: 'late', namespace: 'shop'}, spec: {volumes: [{persistentVolumeClaim: {claimName: 'data'}}]}, status: {phase: 'Running'}})
        const at: string = [...world.disks.keys()].find((place: string): boolean => place.startsWith('node1:'))!
        world.disks.set(at, 'all the data, and more')
    }

    it('copies again what was written after the copy, whoever wrote it', async (): Promise<void> => {
        let copies: number = 0
        spoil = (text: string): string => {
            if (++copies === 1) late()
            return text
        }
        const {id} = await order()
        //A pod that nobody stops still has it
        assert.deepStrictEqual([(await operations.settled(id)).error?.code, claim().spec!.volumeName], ['E_MOVE_STILL_USED', 'pvc-old'])
        world.objects.delete(`${PODS}/late`)
        await operations.decide(id, 'retry')
        assert.strictEqual((await operations.settled(id)).state, 'succeeded')
        assert.deepStrictEqual([claim().spec!.volumeName, disk('node1'), disk('node2')], ['pvc-new-node2', [], ['all the data, and more']])
    })

    it('gives the claim its former volume again when something was written at the last moment', async (): Promise<void> => {
        //A pod that came after the last look, and ended before the claim went
        const remove = world.delete.bind(world)
        let written: boolean = false
        world.delete = async (path: string, stop: AbortSignal, uid?: string): Promise<boolean> => {
            if (path === `${CLAIMS}/data` && !written) {
                written = true
                late()
                world.objects.delete(`${PODS}/late`)
            }
            return remove(path, stop, uid)
        }
        const {id} = await order()
        assert.deepStrictEqual([(await operations.settled(id)).error?.code, claim().spec!.volumeName, claim().status!.phase, disk('node1')], ['E_MOVE_WRITTEN', 'pvc-old', 'Bound', ['all the data, and more']])
        await operations.decide(id, 'retry')
        assert.strictEqual((await operations.settled(id)).state, 'succeeded')
        assert.deepStrictEqual([claim().spec!.volumeName, disk('node1'), disk('node2')], ['pvc-new-node2', [], ['all the data, and more']])
    })

    it('keeps both volumes also after a way back that has failed', async (): Promise<void> => {
        spoil = (text: string): string => text.slice(1)
        const {id} = await order()
        assert.strictEqual((await operations.settled(id)).error?.code, 'E_MOVE_DIFFERENT')
        //The old volume is to go with its claim again, and then the API refuses something
        const patch = world.patch.bind(world)
        world.patch = async (path: string, changes: object): Promise<void> => {
            await patch(path, changes)
            if (path.startsWith(SETS)) throw new KubernetesException('InternalError', 'etcdserver: request timed out')
        }
        const beside: string = [...world.objects.keys()].find((at: string): boolean => at.startsWith(`${CLAIMS}/data-`))!
        world.delete = async (path: string): Promise<boolean> => {
            assert.strictEqual(path, beside)
            throw new KubernetesException('InternalError', 'etcdserver: request timed out')
        }
        await operations.decide(id, 'restore')
        const failed: Operation = await operations.settled(id)
        assert.deepStrictEqual([failed.state, world.objects.get(`${VOLUMES}/pvc-new-node2`)!.spec!.persistentVolumeReclaimPolicy], ['failed', 'Delete'])
        world.patch = patch
        delete (world as Partial<World>).delete
        spoil = undefined
        await operations.decide(id, failed.choices!.includes('continue') ? 'continue' : 'retry')
        assert.strictEqual((await operations.settled(id)).state, 'succeeded')
        assert.deepStrictEqual([claim().spec!.volumeName, disk('node1'), disk('node2')], ['pvc-new-node2', [], ['all the data']])
    })

    it('deletes nothing when the claim is not the one it has made any more', async (): Promise<void> => {
        world.starts = false
        const {id} = await order()
        while (operations.get(id).state !== 'waiting') await sleep(5)
        world.objects.delete(`${CLAIMS}/data`)
        await operations.decide(id, 'force')
        assert.strictEqual((await operations.settled(id)).state, 'succeeded')
        assert.deepStrictEqual([disk('node1'), world.objects.get(`${VOLUMES}/pvc-old`)!.spec!.persistentVolumeReclaimPolicy], [['all the data'], 'Retain'])
    })

    it('keeps the old data when it is taken back and somebody has deleted the claim meanwhile', async (): Promise<void> => {
        spoil = (text: string): string => text.slice(1)
        const {id} = await order()
        assert.strictEqual((await operations.settled(id)).error?.code, 'E_MOVE_DIFFERENT')
        await world.delete(`${CLAIMS}/data`, signal)
        await operations.decide(id, 'restore')
        assert.strictEqual((await operations.settled(id)).state, 'cancelled')
        assert.deepStrictEqual([disk('node1'), disk('node2'), world.objects.get(`${VOLUMES}/pvc-old`)!.spec!.persistentVolumeReclaimPolicy], [['all the data'], [], 'Retain'])
    })

    it('keeps the old data when the new volume is not there any more', async (): Promise<void> => {
        world.starts = false
        const {id} = await order()
        while (operations.get(id).state !== 'waiting') await sleep(5)
        world.objects.get(`${VOLUMES}/pvc-new-node2`)!.metadata.deletionTimestamp = new Date().toISOString()
        await operations.decide(id, 'force')
        assert.strictEqual((await operations.settled(id)).state, 'succeeded')
        assert.deepStrictEqual([disk('node1'), world.objects.get(`${VOLUMES}/pvc-old`)!.spec!.persistentVolumeReclaimPolicy], [['all the data'], 'Retain'])
    })

    it('keeps the old data until what uses it runs, or somebody says that it is enough', async (): Promise<void> => {
        world.starts = false
        const {id} = await order()
        while (operations.get(id).state !== 'waiting') await sleep(5)
        assert.deepStrictEqual([operations.get(id).waitingFor?.code, operations.get(id).choices, disk('node1'), claim().spec!.volumeName], ['WAIT_MOVE_START', ['retry', 'force'], ['all the data'], 'pvc-new-node2'])
        await operations.decide(id, 'force')
        assert.strictEqual((await operations.settled(id)).state, 'succeeded')
        assert.deepStrictEqual(disk('node1'), [])
    })

    it('goes on after an end of the supervisor, wherever that was', async (): Promise<void> => {
        for (const at of ['stopWorkloads', 'newVolume', 'copyVolume', 'compareVolume', 'bindVolume', 'startWorkloads', 'releaseVolume'] as const) {
            const {id} = await order(claim().spec!.volumeName === 'pvc-new-node2' ? 'node1' : 'node2')
            //The API goes away as soon as the step has begun, wherever in it that is
            const watch = (operation: Operation): void => {
                if (operation.id === id && operation.steps.find(({code}: OperationStep): boolean => code === at)!.state === 'running') world.down = true
            }
            operations.events.on('changed', watch)
            while (operations.get(id).state !== 'waiting' && !['succeeded', 'failed'].includes(operations.get(id).state)) await sleep(2)
            operations.events.off('changed', watch)
            await operations.stop()
            world.down = false
            await open()
            await operations.resume()
            assert.strictEqual((await operations.settled(id)).state, 'succeeded', at)
            const here: string = claim().spec!.volumeName === 'pvc-new-node2' ? 'node2' : 'node1'
            assert.deepStrictEqual([disk('node1').length + disk('node2').length, disk(here), claim().status!.phase, world.objects.get(`${SETS}/db`)!.spec!.replicas], [1, ['all the data'], 'Bound', 1], at)
        }
    })
})
