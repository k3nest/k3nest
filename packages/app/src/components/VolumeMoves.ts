import {Component, DTO, type ILogger} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import {setTimeout as sleep} from 'node:timers/promises'
import type {Finding, Operation, Plan} from 'shared'
import type {KubeObject} from 'shared/health'
import {BusyException, RefusedException} from '../exceptions/RefusedException.js'
import {StepException} from '../exceptions/StepException.js'
import {claimsOf, isFinished, isReady, livesOn} from '../lib/drain.js'
import {ClusterDownException, type KubernetesAccess, KubernetesException, NODES, VOLUMES} from '../lib/kubernetes.js'
import {claimAgain, claimBeside, emptyLines, freeLines, type MoveFacts, namesOf, nodeOf, placeOf, planMove, printLines, readLines, roomOf, sizeLines, stateLines, usersOf, type Workload, writeLines} from '../lib/moving.js'
import {isExternal} from '../lib/nodes.js'
import {hasReached, type StepContext} from '../lib/operations.js'
import type {NodeAccess} from './NodeAccess.js'
import {checkConfirmation, type Confirmation, type NodeLifecycle} from './NodeLifecycle.js'
import type {NodeRegistry} from './NodeRegistry.js'
import type {Operations} from './Operations.js'

/**
 * A volume as it is remembered: its place is on the disk of its node
 */
interface Place {
    name: string
    uid: string
    path: string
    /**
     * What was to become of its data with its claim
     */
    policy: string
}

/**
 * What an operation knows from its first step on, before anything has changed
 */
interface Held {
    claim: KubeObject
    from: string
    old: Place
    workloads: Workload[]
}

/**
 * Moves the data of a claim from one node to another, where it is on the disk of one node only: Kubernetes has no way to do that (user's
 * decision, 2026-12-18). The old volume is kept by all means until what uses the claim runs with the new one. Until the claim has its new
 * volume everything can be taken back, and after an interruption it goes on: nothing is lost by either
 */
export class VolumeMoves extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Inject('registry')
    protected readonly registry: NodeRegistry

    @Inject('operations')
    protected readonly operations: Operations

    @Inject('kubernetes')
    protected readonly kubernetes: KubernetesAccess

    @Inject('nodeAccess')
    protected readonly nodeAccess: NodeAccess

    @Inject('lifecycle')
    protected readonly lifecycle: Pick<NodeLifecycle, 'checkOpen'>

    /**
     * How long Kubernetes may take for a volume, and what uses the claim to end and to start, in milliseconds
     */
    @Configurable(DTO.Number().integer().min(1))
    protected readonly patience: number = 10 * 60000

    @Configurable(DTO.Number().integer().min(1))
    protected readonly interval: number = 2000

    protected async init(): Promise<void> {
        this.operations.define('volume.move', {
            steps: {
                holdVolume: (context: StepContext): Promise<void> => this.hold(context),
                stopWorkloads: (context: StepContext): Promise<void> => this.stop(context),
                newVolume: (context: StepContext): Promise<void> => this.makeVolume(context),
                copyVolume: (context: StepContext): Promise<void> => this.copy(context),
                compareVolume: (context: StepContext): Promise<void> => this.compare(context),
                bindVolume: (context: StepContext): Promise<void> => this.bind(context),
                startWorkloads: (context: StepContext): Promise<void> => this.start(context),
                releaseVolume: (context: StepContext): Promise<void> => this.release(context)
            },
            undo: (context: StepContext): Promise<void> => this.takeBack(context),
            onFailure: async (context: StepContext): Promise<'ask'> => {
                //What was started and given up for good says nothing more
                if (context.memory.held) {
                    const {workloads, old, from} = heldOf(context)
                    context.log(`as long as this is not decided: the data is at ${old.path} on ${from}${workloads.length ? `, and these may stand still: ${namesOf(workloads)}` : ''}`)
                }
                return 'ask'
            },
            //What uses the claim stands still meanwhile, and no step destroys anything that is not there twice
            onRestart: async (): Promise<'go on'> => 'go on'
        })
    }

    /**
     * What moving a claim would do, changing nothing
     */
    public async plan(namespace: string, name: string, to: string, signal: AbortSignal): Promise<Plan> {
        return (await this.look(namespace, name, to, signal)).plan
    }

    /**
     * Move a claim, as a person ordered it after having seen the plan
     */
    public async move(namespace: string, name: string, to: string, confirmation: Confirmation, signal: AbortSignal): Promise<Operation> {
        const {plan, from, stops} = await this.look(namespace, name, to, signal)
        const blocker: Finding | undefined = plan.findings.find(({level}: Finding): boolean => level === 'blocker')
        if (blocker?.code === 'NODE_BUSY') throw new BusyException('{node} has an operation that is not over: {kind} ({operation})', {...blocker.params})
        if (blocker) throw new RefusedException('{claim} cannot be moved: {code}', {claim: `${namespace}/${name}`, code: blocker.code})
        checkConfirmation(plan, name, confirmation)
        this.log.warn('The claim %s/%s is moved from %s to %s, as ordered', namespace, name, from, to)
        return this.operations.start({kind: 'volume.move', node: from!, claim: {namespace: namespace, name: name, to: to}, by: confirmation.by, steps: plan.steps, input: {namespace: namespace, name: name, to: to, stops: stops}, lane: 'room'})
    }

    protected async look(namespace: string, name: string, to: string, signal: AbortSignal): Promise<{ plan: Plan, stops: string, from?: string }> {
        this.lifecycle.checkOpen()
        this.registry.get(to)
        const names: string[] = this.registry.nodes.map(({name: one}): string => one)
        const claim: KubeObject | undefined = await this.kubernetes.get(pathOf(namespace, name), signal)
        const volume: KubeObject | undefined = claim?.spec?.volumeName ? await this.kubernetes.get(`${VOLUMES}/${claim.spec.volumeName}`, signal) : undefined
        const [nodes, pods, owners] = await Promise.all([this.kubernetes.list(NODES, signal), this.podsIn(namespace, signal), this.ownersIn(namespace, signal)])
        const from: string | undefined = volume && nodeOf(volume, names)
        const place: string | undefined = volume && placeOf(volume)
        const up = (node: string): boolean => nodes.some((one: KubeObject): boolean => one.metadata.name === node && isReady(one))
        const asked = (node: string, lines: string[], read: (said: string) => number | undefined): Promise<number | undefined> => up(node)
            ? this.nodeAccess.runAsRoot(node, lines, {signal: signal, timeout: 60000}).then(read, (): undefined => signal.throwIfAborted() as undefined) : Promise.resolve(undefined)
        const [size, free] = from && place && from !== to ? await Promise.all([asked(from, sizeLines(place), sizeOf), asked(to, freeLines(), roomOf)]) : []
        //What else the pods with the claim have on that node
        const beside: ReadonlySet<string> = new Set(pods.filter((pod: KubeObject): boolean => !isFinished(pod) && claimsOf(pod).includes(`${namespace}/${name}`)).flatMap(claimsOf).filter((one: string): boolean => one !== `${namespace}/${name}`))
        const [volumes, claims] = from && beside.size ? await Promise.all([this.kubernetes.list(VOLUMES, signal), this.kubernetes.list(pathOf(namespace), signal)]) : [[], []]
        const tied: string[] = claims.filter(({metadata, spec}: KubeObject): boolean => beside.has(`${namespace}/${metadata.name}`) && volumes.some((one: KubeObject): boolean => one.metadata.name === spec?.volumeName && livesOn(one, from!))).map(({metadata}: KubeObject): string => metadata.name)
        const facts: MoveFacts = {
            namespace: namespace, name: name, to: to, nodes: nodes, pods: pods, users: usersOf(`${namespace}/${name}`, pods, owners), tied: tied,
            ...claim ? {claim: claim} : {}, ...volume ? {volume: volume} : {}, ...from ? {from: from} : {},
            ...size === undefined ? {} : {size: size}, ...free === undefined ? {} : {free: free},
            busy: [...new Set([...from ? [from] : [], to])].flatMap((node: string): Finding[] => {
                const {id, kind}: Partial<Operation> = this.operations.of(node) ?? {}
                return id && kind ? [{code: 'NODE_BUSY', level: 'blocker', group: 'cluster', params: {node: node, operation: id, kind: kind}}] : []
            })
        }
        return {plan: planMove(facts), stops: namesOf(facts.users.workloads), ...from ? {from: from} : {}}
    }

    // ------------------------------------------------------------------------------------------------------- steps

    /**
     * First the volume is kept, whatever becomes of its claim; and everything is written down that is needed to put it back
     */
    protected async hold(context: StepContext): Promise<void> {
        const {namespace, name} = context.input as Record<string, string>
        if (!context.memory.held) {
            const claim: KubeObject | undefined = await this.ask(context, (signal: AbortSignal): Promise<KubeObject | undefined> => this.kubernetes.get(pathOf(namespace, name), signal))
            const volume: KubeObject | undefined = claim?.spec?.volumeName ? await this.ask(context, (signal: AbortSignal): Promise<KubeObject | undefined> => this.kubernetes.get(`${VOLUMES}/${claim.spec!.volumeName}`, signal)) : undefined
            const path: string | undefined = volume && placeOf(volume)
            if (!claim || !volume || !path || nodeOf(volume, [context.node]) !== context.node) throw new StepException('E_MOVE_CHANGED', '{claim} has another volume than when this was ordered', {claim: `${namespace}/${name}`})
            const [pods, owners] = await this.ask(context, (signal: AbortSignal): Promise<KubeObject[][]> => Promise.all([this.podsIn(namespace, signal), this.ownersIn(namespace, signal)]))
            const {workloads, others} = usersOf(`${namespace}/${name}`, pods, owners)
            if (others.length || namesOf(workloads) !== context.input.stops || workloads.some(({operated, drops}): boolean => operated || drops)) throw new StepException('E_MOVE_CHANGED', '{claim} is used by others than when this was ordered', {claim: `${namespace}/${name}`})
            const held: Held = {
                claim: claim, from: context.node,
                old: {name: volume.metadata.name, uid: volume.metadata.uid!, path: path, policy: String(volume.spec?.persistentVolumeReclaimPolicy ?? 'Delete')},
                workloads: workloads.map(({kind, name: one, replicas}): Workload => ({kind: kind, name: one, replicas: replicas}))
            }
            await context.remember({held: held})
        }
        await this.keep(context, heldOf(context).old.name, 'Retain')
    }

    protected async stop(context: StepContext): Promise<void> {
        const {namespace} = context.input as Record<string, string>
        for (const workload of heldOf(context).workloads) await this.scale(context, workload, 0)
        for (const deadline: number = Date.now() + this.patience; (await this.using(context)).length;) {
            if (Date.now() > deadline) throw new StepException('E_MOVE_STILL_USED', 'pods in {namespace} still use the claim after {minutes} minutes', {namespace: namespace, minutes: Math.round(this.patience / 60000)})
            await sleep(this.interval, undefined, {signal: context.signal})
        }
    }

    protected async makeVolume(context: StepContext): Promise<void> {
        const {namespace, to} = context.input as Record<string, string>
        const {claim} = heldOf(context)
        const name: string = besideOf(context)
        const found = (): Promise<KubeObject | undefined> => this.ask(context, (signal: AbortSignal): Promise<KubeObject | undefined> => this.kubernetes.get(pathOf(namespace, name), signal))
        if (!await found()) await this.make(context, claimBeside(claim, name, to, context.operation.id))
        for (const deadline: number = Date.now() + this.patience; ; await sleep(this.interval, undefined, {signal: context.signal})) {
            const made: KubeObject | undefined = await found()
            if (made?.status?.phase === 'Bound') {
                const volume: KubeObject | undefined = await this.ask(context, (signal: AbortSignal): Promise<KubeObject | undefined> => this.kubernetes.get(`${VOLUMES}/${made.spec!.volumeName}`, signal))
                const path: string | undefined = volume && placeOf(volume)
                if (!volume || !path || nodeOf(volume, [to]) !== to) throw new StepException('E_MOVE_VOLUME', 'the new volume is not on {node}', {node: to})
                await context.remember({fresh: {name: volume.metadata.name, uid: volume.metadata.uid!, path: path, policy: 'Delete'} satisfies Place})
                await this.keep(context, volume.metadata.name, 'Retain')
                return
            }
            if (Date.now() > deadline) throw new StepException('E_MOVE_VOLUME', 'Kubernetes made no volume on {node} within {minutes} minutes', {node: to, minutes: Math.round(this.patience / 60000)})
        }
    }

    /**
     * From one node to the other as one stream through the container, which writes nothing of it. Each time from the start, into an empty
     * directory
     */
    protected async copy(context: StepContext): Promise<void> {
        const {to} = context.input as Record<string, string>
        const {from, old} = heldOf(context)
        const fresh: Place = freshOf(context)
        //Somebody may have started it since, and what it writes meanwhile would be missing
        await this.guard(context)
        await this.stop(context)
        await this.reach(context, from, to)
        const packed: boolean = [from, to].some((node: string): boolean => isExternal(this.registry.get(node)))
        const size: number = sizeOf(await this.nodeAccess.runAsRoot(from, sizeLines(old.path), {signal: context.signal, timeout: 600000})) ?? 0
        const broken: AbortController = new AbortController()
        const signal: AbortSignal = AbortSignal.any([context.signal, broken.signal])
        const give = (error: unknown): never => {
            broken.abort(error)
            throw error
        }
        const {output, ended} = await this.nodeAccess.readAsRoot(from, readLines(old.path, packed), signal)
        const done: PromiseSettledResult<unknown>[] = await Promise.allSettled([
            ended.catch(give),
            this.nodeAccess.runAsRoot(to, writeLines(fresh.path, packed), {input: output, signal: signal, timeout: 600000, progress: (bytes: number): void => context.progress(size ? Math.min(bytes, size) : bytes, size || undefined, 'bytes')}).catch(give)
        ])
        context.signal.throwIfAborted()
        if (!done.some(({status}): boolean => status === 'rejected')) return
        //A disk that is full is not left like that until somebody decides
        await this.nodeAccess.runAsRoot(to, emptyLines(fresh.path), {signal: context.signal, timeout: 120000}).catch((): void => context.signal.throwIfAborted())
        //The first of them is the cause, the other only its consequence
        throw broken.signal.reason
    }

    /**
     * Read both again: what was written down is what counts. A copy that is different is made once more, so that trying again helps
     */
    protected async compare(context: StepContext): Promise<void> {
        const {to} = context.input as Record<string, string>
        const {from, old} = heldOf(context)
        for (let again: boolean = false; ; again = true) {
            await this.reach(context, from, to)
            const [there, here] = await Promise.all([[from, old.path], [to, freshOf(context).path]].map(([node, path]: string[]): Promise<string> => this.nodeAccess.runAsRoot(node, printLines(path), {signal: context.signal})))
            if (isPrint(there) && there === here) return context.remember({print: there.split('\n')[0]})
            if (again) throw new StepException('E_MOVE_DIFFERENT', 'the copy on {node} is not the same as the original on {from}', {node: to, from: from})
            await this.copy(context)
        }
    }

    /**
     * Give the claim its new volume. It cannot be changed, so it is deleted and made again under its name; what is there says how far this
     * has come. Once the claim is gone nobody can use the old volume any more: if anything was written to it since the copy was compared,
     * the claim gets it back
     */
    protected async bind(context: StepContext): Promise<void> {
        const {namespace, name} = context.input as Record<string, string>
        const {claim, old, from} = heldOf(context)
        const fresh: Place = freshOf(context)
        const read = (one: string): Promise<KubeObject | undefined> => this.ask(context, (signal: AbortSignal): Promise<KubeObject | undefined> => this.kubernetes.get(pathOf(namespace, one), signal))
        const changed = (): StepException => new StepException('E_MOVE_CHANGED', '{claim} has another volume than when this was ordered', {claim: `${namespace}/${name}`})
        const untouched = async (): Promise<boolean> => {
            await this.reach(context, from)
            return (await this.nodeAccess.runAsRoot(from, stateLines(old.path), {signal: context.signal})).split('\n')[0] === context.memory.print
        }
        const current: KubeObject | undefined = await read(name)
        if (current?.spec?.volumeName !== fresh.name) {
            if (current && current.spec?.volumeName !== old.name) throw changed()
            await this.guard(context)
            if (current) {
                await this.stop(context)
                if (!await untouched()) await this.compare(context)
            }
            for (const one of [besideOf(context), name]) await this.remove(context, one)
            if (!await untouched()) {
                await this.give(context, old, claimAgain(claim, old.name))
                throw new StepException('E_MOVE_WRITTEN', 'something has written to {claim} since it was copied: the claim has its former volume again', {claim: `${namespace}/${name}`})
            }
            await this.give(context, fresh, claimAgain(claim, fresh.name))
        }
        for (const deadline: number = Date.now() + this.patience; ; await sleep(Math.min(this.interval, 1000), undefined, {signal: context.signal})) {
            const found: KubeObject | undefined = await read(name)
            if (found && found.spec?.volumeName !== fresh.name) throw changed()
            if (found?.status?.phase === 'Bound') return
            if (Date.now() > deadline) throw new StepException('E_MOVE_VOLUME', '{claim} did not get its new volume', {claim: `${namespace}/${name}`})
        }
    }

    /**
     * Start what was stopped, and wait until it runs: until then the old data stays. Somebody may say that this is enough, where it does not
     * start for another reason
     */
    protected async start(context: StepContext): Promise<void> {
        const {namespace} = context.input as Record<string, string>
        const {workloads} = heldOf(context)
        for (const workload of workloads) await this.scale(context, workload, workload.replicas)
        for (let since: number = Date.now(); ; await sleep(this.interval, undefined, {signal: context.signal})) {
            const ready: boolean[] = await Promise.all(workloads.map(async (workload: Workload): Promise<boolean> => {
                const found: KubeObject | undefined = await this.ask(context, (signal: AbortSignal): Promise<KubeObject | undefined> => this.kubernetes.get(pathOfWorkload(namespace, workload), signal))
                return !found || Number(found.status?.readyReplicas ?? 0) >= Math.min(workload.replicas, Number(found.spec?.replicas ?? 1))
            }))
            if (ready.every(Boolean)) return
            if (Date.now() - since < this.patience) continue
            const waiting: string = workloads.filter((_: Workload, i: number): boolean => !ready[i]).map(({name}: Workload): string => name).join(', ')
            if (await context.ask({code: 'WAIT_MOVE_START', params: {names: waiting}, raw: `${waiting} is not ready`}, ['retry', 'force']) === 'force') return
            since = Date.now()
        }
    }

    /**
     * What becomes of the data with its claim is as it was. The old volume goes with its directory, which its provisioner deletes
     */
    protected async release(context: StepContext): Promise<void> {
        const {namespace, name} = context.input as Record<string, string>
        const {from, old} = heldOf(context)
        const claim: KubeObject | undefined = await this.ask(context, (signal: AbortSignal): Promise<KubeObject | undefined> => this.kubernetes.get(pathOf(namespace, name), signal))
        const volume: KubeObject | undefined = await this.ask(context, (signal: AbortSignal): Promise<KubeObject | undefined> => this.kubernetes.get(`${VOLUMES}/${freshOf(context).name}`, signal))
        //Somebody has deleted it or made another one: nobody has the new volume then, and the old one is all there is
        if (!isOn(claim, freshOf(context)) || !volume || volume.metadata.deletionTimestamp) return context.log(`the claim does not have its new volume any more, so nothing is deleted: the data is at ${old.path} on ${from}`)
        await this.keep(context, freshOf(context).name, old.policy)
        await this.drop(context, old, from)
        this.log.info('The claim %s/%s is on %s now', context.input.namespace, context.input.name, context.input.to)
    }

    /**
     * Until the claim has its new volume: the new one goes, and everything is as it was
     */
    protected async takeBack(context: StepContext): Promise<void> {
        const {namespace, name, to} = context.input as Record<string, string>
        if (!context.memory.held) return
        const {old, from, workloads} = heldOf(context)
        const beside: KubeObject | undefined = await this.ask(context, (signal: AbortSignal): Promise<KubeObject | undefined> => this.kubernetes.get(pathOf(namespace, besideOf(context)), signal))
        if (beside) {
            const volume: string | undefined = beside.spec?.volumeName as string | undefined
            if (volume) await this.keep(context, volume, 'Delete')
            await this.ask(context, (signal: AbortSignal): Promise<boolean> => this.kubernetes.delete(pathOf(namespace, besideOf(context)), signal, beside.metadata.uid))
        } else if (context.memory.fresh) await this.drop(context, freshOf(context), to)
        //Somebody has deleted the claim meanwhile: its volume is only there because it is kept, and would go with the policy it had
        const claim: KubeObject | undefined = await this.ask(context, (signal: AbortSignal): Promise<KubeObject | undefined> => this.kubernetes.get(pathOf(namespace, name), signal))
        if (isOn(claim, old)) await this.keep(context, old.name, old.policy)
        else context.log(`the claim is not there any more, so its volume is kept: the data is at ${old.path} on ${from}`)
        if (hasReached(context.operation, 'stopWorkloads')) for (const workload of workloads) await this.scale(context, workload, workload.replicas)
    }

    // ------------------------------------------------------------------------------------------------------- parts of the steps

    /**
     * See that both volumes are there and are kept, whatever an attempt to take this back has done
     */
    protected async guard(context: StepContext): Promise<void> {
        for (const {name, uid} of [heldOf(context).old, freshOf(context)]) {
            const found: KubeObject | undefined = await this.ask(context, (signal: AbortSignal): Promise<KubeObject | undefined> => this.kubernetes.get(`${VOLUMES}/${name}`, signal))
            if (found?.metadata.uid !== uid || found.metadata.deletionTimestamp || !await this.keep(context, name, 'Retain')) throw new StepException('E_MOVE_CHANGED', 'the volume {volume} is not there any more', {volume: name})
        }
    }

    /**
     * Delete a claim of this operation, and wait until it is gone
     */
    protected async remove(context: StepContext, name: string): Promise<void> {
        const {namespace} = context.input as Record<string, string>
        const read = (): Promise<KubeObject | undefined> => this.ask(context, (signal: AbortSignal): Promise<KubeObject | undefined> => this.kubernetes.get(pathOf(namespace, name), signal))
        const found: KubeObject | undefined = await read()
        if (!found) return
        await this.ask(context, (signal: AbortSignal): Promise<boolean> => this.kubernetes.delete(pathOf(namespace, name), signal, found.metadata.uid))
        for (const deadline: number = Date.now() + this.patience; (await read())?.metadata.uid === found.metadata.uid; await sleep(Math.min(this.interval, 1000), undefined, {signal: context.signal})) {
            if (Date.now() > deadline) throw new StepException('E_MOVE_STILL_USED', 'something in {namespace} still holds the claim', {namespace: namespace})
        }
    }

    /**
     * Keep a volume for the claim, and for no other one that asks for a volume like it, and make the claim
     */
    protected async give(context: StepContext, {name: volume}: Place, claim: KubeObject): Promise<void> {
        const {namespace, name} = claim.metadata
        await this.ask(context, (signal: AbortSignal): Promise<void> => this.kubernetes.patch(`${VOLUMES}/${volume}`, {spec: {claimRef: {apiVersion: 'v1', kind: 'PersistentVolumeClaim', namespace: namespace, name: name, uid: null, resourceVersion: null}}}, signal))
        await this.make(context, claim)
    }

    /**
     * Make a claim. When the answer to a former try was lost, it is there already: whoever waits for it sees whether it is the right one
     */
    protected async make(context: StepContext, claim: KubeObject): Promise<void> {
        await this.ask(context, (signal: AbortSignal): Promise<KubeObject> => this.kubernetes.create(pathOf(claim.metadata.namespace!), claim, signal)).catch((error: unknown): void => {
            if (!(error instanceof KubernetesException) || error.errno !== 'K8S_AlreadyExists') throw error
        })
    }

    // ------------------------------------------------------------------------------------------------------- asking

    /**
     * Ask Kubernetes, for as long as it takes to answer
     */
    protected async ask<T>(context: StepContext, question: (signal: AbortSignal) => Promise<T>): Promise<T> {
        for (let waited: boolean = false; ; await sleep(this.interval, undefined, {signal: context.signal})) {
            try {
                const answer: T = await question(context.signal)
                if (waited) context.waiting()
                return answer
            } catch (error) {
                if (!(error instanceof ClusterDownException)) throw error
                waited = true
                context.waiting({code: 'WAIT_API', raw: error.message})
            }
        }
    }

    /**
     * After a restart a node may take a while
     */
    protected async reach(context: StepContext, ...nodes: string[]): Promise<void> {
        await Promise.all(nodes.map((node: string): Promise<void> => this.nodeAccess.waitUntilReachable(node, context.signal, this.patience)))
    }

    protected podsIn(namespace: string, signal: AbortSignal): Promise<KubeObject[]> {
        return this.kubernetes.list(`/api/v1/namespaces/${namespace}/pods`, signal)
    }

    /**
     * A list does not say of its objects what they are
     */
    protected async ownersIn(namespace: string, signal: AbortSignal): Promise<KubeObject[]> {
        return (await Promise.all((['ReplicaSet', 'Deployment', 'StatefulSet'] as const).map(async (kind): Promise<KubeObject[]> =>
            (await this.kubernetes.list(`/apis/apps/v1/namespaces/${namespace}/${kind.toLowerCase()}s`, signal)).map((object: KubeObject): KubeObject => ({...object, kind: kind}))))).flat()
    }

    /**
     * The pods that have the claim
     */
    protected async using(context: StepContext): Promise<KubeObject[]> {
        const {namespace, name} = context.input as Record<string, string>
        return (await this.ask(context, (signal: AbortSignal): Promise<KubeObject[]> => this.podsIn(namespace, signal))).filter((pod: KubeObject): boolean => !isFinished(pod) && claimsOf(pod).includes(`${namespace}/${name}`))
    }

    /**
     * One that was deleted meanwhile needs neither to be stopped nor to be started
     */
    protected async scale(context: StepContext, workload: Workload, replicas: number): Promise<void> {
        const path: string = pathOfWorkload(String(context.input.namespace), workload)
        await this.ask(context, async (signal: AbortSignal): Promise<void> => {
            if (await this.kubernetes.get(path, signal)) await this.kubernetes.patch(path, {spec: {replicas: replicas}}, signal)
        })
    }

    /**
     * Say what becomes of the data of a volume when its claim goes
     * @returns false when there is no such volume any more
     */
    protected async keep(context: StepContext, volume: string, policy: string): Promise<boolean> {
        return this.ask(context, (signal: AbortSignal): Promise<void> => this.kubernetes.patch(`${VOLUMES}/${volume}`, {spec: {persistentVolumeReclaimPolicy: policy}}, signal)).then((): boolean => true, (error: unknown): boolean => {
            if (error instanceof KubernetesException && error.errno === 'K8S_NotFound') return false
            throw error
        })
    }

    /**
     * Have a volume without a claim deleted with its directory. That it takes long holds nothing up
     */
    protected async drop(context: StepContext, {name, uid, path}: Place, node: string): Promise<void> {
        const read = (): Promise<KubeObject | undefined> => this.ask(context, (signal: AbortSignal): Promise<KubeObject | undefined> => this.kubernetes.get(`${VOLUMES}/${name}`, signal))
        if ((await read())?.metadata.uid !== uid) return
        await this.keep(context, name, 'Delete')
        for (const deadline: number = Date.now() + Math.min(this.patience, 120000); Date.now() < deadline; await sleep(this.interval, undefined, {signal: context.signal})) if ((await read())?.metadata.uid !== uid) return
        context.log(`${name} is still there: its data is at ${path} on ${node}`)
        this.log.warn('The volume %s was not deleted yet. Its data is at %s on %s', name, path, node)
    }
}

const pathOf = (namespace: string, name?: string): string => `/api/v1/namespaces/${namespace}/persistentvolumeclaims${name ? `/${name}` : ''}`

const pathOfWorkload = (namespace: string, {kind, name}: Workload): string => `/apis/apps/v1/namespaces/${namespace}/${kind.toLowerCase()}s/${name}`

const sizeOf = (said: string): number | undefined => Number(said.match(/^\s*(\d+)/)?.[1] ?? NaN) || undefined

/**
 * Whether both sums are there: a command that failed on both sides would be the same too
 */
const isPrint = (said: string): boolean => /^[0-9a-f]{64}\s.*\n[0-9a-f]{64}\s/.test(said)

const heldOf = ({memory}: StepContext): Held => memory.held as Held

const freshOf = ({memory}: StepContext): Place => memory.fresh as Place

/**
 * Whether the claim is there and has this volume
 */
const isOn = (claim: KubeObject | undefined, {name}: Place): boolean => !!claim && !claim.metadata.deletionTimestamp && claim.spec?.volumeName === name

/**
 * The name of the claim that has the new volume until the claim itself gets it
 */
const besideOf = ({input, operation}: StepContext): string => `${String(input.name).slice(0, 200)}-${operation.id}`
