import {judgePod, surroundings, type ClusterData, type KubeObject, type Surroundings} from '../health/index.js'
import {
    chanceOf, copyOf, hashOf, iso, mark, metricsOf, MINUTE, podOf, preparing, restartedPod, SECOND, settle, waits, warningOf, type Rollout
} from './objects.js'

/**
 * How many ticks the story takes until it begins again, with other workloads
 */
const CHAPTER: number = 14

/**
 * Remembers the image to go back to, on the Deployment whose new one cannot be pulled
 */
const BEFORE: string = 'k3nest.dev/sample-image-before'

/**
 * The Deployment that is told of, its pods, and what it was before
 */
interface Turn {
    object: KubeObject
    pods: KubeObject[]
}

/**
 * Move a sample on by one tick, as a watch would: what changes is a new object, all others stay the very same ones, and the
 * data given is not changed. In each tick
 *  - what is starting gets one step further, and what is ending is gone;
 *  - a rollout that is under way replaces one pod.
 * Beside that a story is told, again and again: a rollout begins (tick 1), a pod is started again (4, not every time), a
 * rollout to an image that does not exist (6), which is taken back (12). It is only about Deployments that are well. Pass 1, 2,
 * 3 and so on, and a time that goes on as it does outside: a few seconds each tick
 * @param data from sampleCluster(), or from this function
 * @param tick
 * @param now
 */
export function advanceSample(data: ClusterData, tick: number, now: Date): ClusterData {
    const time: number = Math.floor(now.getTime() / SECOND) * SECOND
    const around: Surroundings = surroundings(data, now)
    const namespace: string | undefined = data.pods?.[0]?.metadata.namespace
    if (!data.pods || !data.deployments || !namespace) return data
    const pods: Map<string, KubeObject[]> = new Map()
    for (const pod of data.pods) {
        const owner: string = pod.metadata.ownerReferences?.[0]?.name ?? ''
        const name: string = owner.slice(0, -1 - (pod.metadata.labels?.['pod-template-hash'] ?? '').length)
        pods.set(name, [...pods.get(name) ?? [], pod])
    }
    const changed: Map<string, Turn> = new Map()
    const warnings: KubeObject[] = []
    const turnOf = (object: KubeObject): Turn => {
        const known: Turn | undefined = changed.get(object.metadata.name)
        if (known) return known
        const turn: Turn = {object: copyOf(object), pods: [...pods.get(object.metadata.name) ?? []]}
        changed.set(object.metadata.name, turn)
        return turn
    }

    const deployments: KubeObject[] = data.deployments.filter((object: KubeObject): boolean => object.metadata.namespace === namespace)
    for (const object of deployments) {
        const own: KubeObject[] = pods.get(object.metadata.name) ?? []
        //One that was given up stays so
        if (object.status?.conditions?.some((condition: { type: string, status: string }): boolean => condition.type === 'Progressing' && condition.status === 'False')) continue
        if (proceeds(object, own, around)) proceed(turnOf(object), around, time)
    }

    const step: number = (tick - 1) % CHAPTER
    const chapter: number = Math.floor((tick - 1) / CHAPTER)
    const well: KubeObject[] = deployments.filter((object: KubeObject): boolean => !changed.has(object.metadata.name) && !object.metadata.annotations?.[BEFORE] && isWell(object, pods.get(object.metadata.name) ?? [], around))
    const pick = (role: string): KubeObject | undefined => well[Math.floor(chanceOf(`${role}/${chapter}`) * well.length)]
    if (step === 0) begin(turnOfWell(pick('rollout')), time, `${chapter + 2}.0.${chapter}`)
    //It stays worth a look for 10 minutes, so not every time
    if (step === 3 && chapter % 4 === 0) restart(turnOfWell(pick('restart')), time)
    if (step === 5) {
        const turn: Turn | undefined = turnOfWell(pick('problem'))
        if (turn) warnings.push(breakImage(turn, time))
    }
    if (step === 11) for (const object of deployments) if (object.metadata.annotations?.[BEFORE]) takeBack(turnOf(object), time)

    function turnOfWell(object: KubeObject | undefined): Turn | undefined {
        return object && turnOf(object)
    }

    if (!changed.size) return data
    const gone: Set<KubeObject> = new Set()
    const fresh: KubeObject[] = []
    for (const [name, turn] of changed) {
        for (const pod of pods.get(name) ?? []) if (!turn.pods.includes(pod)) gone.add(pod)
        for (const pod of turn.pods) if (!pods.get(name)?.includes(pod)) fresh.push(pod)
    }
    const left: Set<string> = new Set([...gone].map((pod: KubeObject): string => pod.metadata.name))
    return {
        ...data,
        deployments: data.deployments.map((object: KubeObject): KubeObject => object.metadata.namespace === namespace ? changed.get(object.metadata.name)?.object ?? object : object),
        pods: [...data.pods.filter((pod: KubeObject): boolean => !gone.has(pod)), ...fresh],
        ...(data.podMetrics ? {
            podMetrics: [
                ...data.podMetrics.filter((sample: KubeObject): boolean => !left.has(sample.metadata.name)),
                ...fresh.filter((pod: KubeObject): boolean => !!pod.status.containerStatuses?.[0].state.running).map((pod: KubeObject): KubeObject => metricsOf(pod, time))
            ]
        } : {}),
        //Kubernetes keeps them for an hour
        ...(data.warnings && warnings.length ? {warnings: [...data.warnings.filter((warning: KubeObject): boolean => time - Date.parse(warning.lastTimestamp) < 60 * MINUTE), ...warnings]} : {})
    }
}

function isNew(object: KubeObject, pod: KubeObject): boolean {
    return pod.metadata.labels?.['pod-template-hash'] === hashOf(object)
}

function isReady(pod: KubeObject): boolean {
    return !pod.metadata.deletionTimestamp && !!pod.status.conditions?.some((condition: { type: string, status: string }): boolean => condition.type === 'Ready' && condition.status === 'True')
}

function isStuck(pod: KubeObject): boolean {
    return /BackOff|Err|Invalid/.test(pod.status.containerStatuses?.[0].state.waiting?.reason ?? '')
}

/**
 * Whether something moves: a pod is on its way, or a rollout is not done
 */
function proceeds(object: KubeObject, pods: KubeObject[], around: Surroundings): boolean {
    if (pods.some(isStuck)) return pods.some((pod: KubeObject): boolean => pod.status.containerStatuses?.[0].state.waiting?.reason === 'ErrImagePull')
    return pods.some((pod: KubeObject): boolean => judgePod(pod, around).mark === 'progress' || (!pod.metadata.deletionTimestamp && !isNew(object, pod) && pod.status.phase === 'Running'))
}

function isWell(object: KubeObject, pods: KubeObject[], around: Surroundings): boolean {
    return pods.length > 0 && pods.length === object.spec.replicas && object.spec.strategy.type !== 'Recreate'
        && pods.every((pod: KubeObject): boolean => isNew(object, pod) && judgePod(pod, around).mark === 'ok')
}

/**
 * The status of a Deployment after its pods were changed
 */
function conclude({object, pods}: Turn, rollout: Rollout, time: number): void {
    settle('Deployment', object, pods, rollout, 0, time)
}

function proceed(turn: Turn, around: Surroundings, time: number): void {
    const {object} = turn
    let moved: boolean = false
    turn.pods = turn.pods.filter((pod: KubeObject): boolean => !pod.metadata.deletionTimestamp || judgePod(pod, around).mark !== 'progress').map((pod: KubeObject): KubeObject => {
        if (pod.status.containerStatuses?.[0].state.waiting?.reason === 'ErrImagePull') {
            const next: KubeObject = copyOf(pod)
            const image: string = object.spec.template.spec.containers[0].image
            waits(next, 'ImagePullBackOff', `Back-off pulling image "${image}": ${pod.status.containerStatuses[0].state.waiting.message}`, Date.parse(pod.metadata.creationTimestamp!))
            return next
        }
        if (judgePod(pod, around).mark !== 'progress') return pod
        moved = true
        return furtherOf(object, pod, time)
    })
    const old: KubeObject | undefined = turn.pods.find((pod: KubeObject): boolean => !isNew(object, pod) && isReady(pod))
    if (old && !moved && turn.pods.filter(isReady).length > object.spec.replicas) turn.pods = turn.pods.filter((pod: KubeObject): boolean => pod !== old)
    const fresh: KubeObject[] = turn.pods.filter((pod: KubeObject): boolean => isNew(object, pod))
    if (!moved && fresh.length < object.spec.replicas && !turn.pods.some(isStuck)) turn.pods.push(nextPod(turn, time))
    const progress: { lastUpdateTime?: string } | undefined = object.status?.conditions?.find((condition: { type: string }): boolean => condition.type === 'Progressing')
    const unavailable: { lastTransitionTime?: string, status?: string } | undefined = object.status?.conditions?.find((condition: { type: string }): boolean => condition.type === 'Available')
    conclude(turn, {
        changed: turn.pods.some((pod: KubeObject): boolean => !isNew(object, pod)) || !progress?.lastUpdateTime ? time : Date.parse(progress.lastUpdateTime),
        ...(unavailable?.status === 'False' ? {unavailable: Date.parse(unavailable.lastTransitionTime!)} : {})
    }, time)
}

/**
 * A pod one step further: it gets a node, its image, then it runs, then it is ready
 */
function furtherOf(object: KubeObject, pod: KubeObject, time: number): KubeObject {
    const created: number = Date.parse(pod.metadata.creationTimestamp!)
    const next: KubeObject = copyOf(pod)
    const waiting: boolean = !!pod.status.containerStatuses?.[0].state.waiting
    if (!pod.spec.nodeName) {
        next.spec.nodeName = 'node1'
        const shape: KubeObject = podOf('Deployment', object, pod.metadata.name, 'node1', created)
        next.status = shape.status
        preparing(next, time, 'image')
        return next
    }
    const shape: KubeObject = podOf('Deployment', object, pod.metadata.name, pod.spec.nodeName, created)
    if (waiting) {
        next.status = shape.status
        next.status.containerStatuses[0].state = {running: {startedAt: iso(time)}}
        next.status.containerStatuses[0].ready = false
        for (const type of ['Ready', 'ContainersReady']) mark(next, type, 'False', time, {reason: 'ContainersNotReady'})
        return next
    }
    for (const status of next.status.containerStatuses) status.ready = status.started = true
    for (const type of ['Ready', 'ContainersReady']) mark(next, type, 'True', time)
    return next
}

function nextPod({object, pods}: Turn, time: number): KubeObject {
    const node: string = pods[0]?.spec.nodeName ?? 'node1'
    const pod: KubeObject = podOf('Deployment', object, `${time}/${pods.length}`, node, time)
    preparing(pod, time, 'image')
    return pod
}

/**
 * Give a Deployment another image, and make the first pod of it
 */
function change({object}: Turn, image: string): void {
    const {metadata, spec} = object
    metadata.generation = (metadata.generation ?? 1) + 1
    metadata.annotations = {...metadata.annotations, 'deployment.kubernetes.io/revision': String(Number(metadata.annotations?.['deployment.kubernetes.io/revision'] ?? 1) + 1)}
    spec.template.spec.containers[0].image = image
}

function imageOf(object: KubeObject): string {
    return object.spec.template.spec.containers[0].image
}

function begin(turn: Turn | undefined, time: number, tag: string): void {
    if (!turn) return
    change(turn, `${imageOf(turn.object).replace(/@.*$|:[^/:]+$/, '')}:${tag}`)
    turn.pods.push(nextPod(turn, time))
    conclude(turn, {changed: time}, time)
}

function restart(turn: Turn | undefined, time: number): void {
    if (!turn) return
    const pod: KubeObject = copyOf(turn.pods[0])
    restartedPod(pod, pod.status.containerStatuses[0].restartCount + 1, time - 10 * SECOND, {exitCode: 1, reason: 'Error'})
    turn.pods[0] = pod
}

function breakImage(turn: Turn, time: number): KubeObject {
    const {object} = turn
    const before: string = imageOf(object)
    const image: string = `${before.replace(/@.*$|:[^/:]+$/, '')}:not-there`
    change(turn, image)
    object.metadata.annotations![BEFORE] = before
    const pod: KubeObject = nextPod(turn, time)
    const message: string = `rpc error: code = NotFound desc = failed to pull and unpack image "${image}": failed to resolve reference "${image}": ${image}: not found`
    waits(pod, 'ErrImagePull', message, time)
    turn.pods.push(pod)
    conclude(turn, {changed: time}, time)
    return warningOf({kind: 'Pod', object: pod}, 'Failed', `Failed to pull image "${image}": ${message}`, 1, time, time)
}

function takeBack(turn: Turn, time: number): void {
    const {object} = turn
    change(turn, object.metadata.annotations![BEFORE])
    delete object.metadata.annotations![BEFORE]
    //The pods that stayed are of the version that is the newest again
    turn.pods = turn.pods.filter((pod: KubeObject): boolean => isNew(object, pod))
    conclude(turn, {changed: time}, time)
}
