import {Component, type ILogger} from 'lakutata'
import {Inject} from 'lakutata/decorator/di'
import type {IncomingMessage, ServerResponse} from 'node:http'
import {Transform, type TransformCallback} from 'node:stream'
import type {Permission} from 'shared/access'
import type {PersonalApi} from '../components/ClusterApi.js'
import {GatewayException} from '../exceptions/GatewayException.js'
import type {KubeClient} from '../lib/kube/client.js'
import {complain} from '../lib/complain.js'
import {personOf} from '../lib/kube/headers.js'
import {type KubeCall, kubeCall} from '../lib/kube/path.js'
import {passOn, refuse, STALLED, tellable} from './answers.js'
import type {AuditSink, KubeAuditEntry} from './AuditSink.js'
import {endingWith} from './ending.js'
import {Slots} from './Slots.js'
import type {RawRoute, Session} from './types.js'

/**
 * Where the Kubernetes API is for a browser
 */
export const KUBE_ROUTE: string = '/api/k8s'

export const TABLE: string = 'application/json;as=Table;v=v1;g=meta.k8s.io'

/**
 * The limit of the API server itself, in bytes
 */
const LONGEST_BODY: number = 3 * 1024 * 1024

const OBJECT_TYPES: readonly string[] = ['application/json', 'application/yaml']

/**
 * What a body may be. A form of another site can send none of these without asking first
 */
const TYPES: Readonly<Record<string, readonly string[]>> = {
    POST: OBJECT_TYPES,
    PUT: OBJECT_TYPES,
    DELETE: ['application/json'],
    PATCH: ['application/json-patch+json', 'application/merge-patch+json', 'application/strategic-merge-patch+json', 'application/apply-patch+yaml']
}

/**
 * The APIs whose objects are questions, such as what a person may do: they are sent like a change, and change nothing. (A token
 * for an account is made in another one)
 */
const QUESTIONS: readonly string[] = ['authentication.k8s.io', 'authorization.k8s.io']

/**
 * Passes the requests of a browser on to Kubernetes, with the rights of the person, and the answers back. It reads neither:
 * this process owns the virtual machines, and a large list must not hold it up, nor fill its memory. Kubernetes decides
 * what the person may do
 */
export class KubeProxy extends Component implements RawRoute {
    public readonly permission: Permission = 'cluster.view'

    public readonly mediaTypes: readonly string[] = [...OBJECT_TYPES, ...TYPES.PATCH]

    @Inject('log')
    protected readonly log: ILogger

    @Inject('clusterApi')
    protected readonly api: PersonalApi

    @Inject('audit')
    protected readonly audit: AuditSink

    protected readonly slots: Slots = new Slots('requests', {person: 40, all: 200, reserved: 60})

    /**
     * Answer a request. It must not have been read yet
     * @param request its url begins with /api/k8s
     * @param response
     * @param session
     */
    public async handle(request: IncomingMessage, response: ServerResponse, session: Session): Promise<void> {
        let release: (() => void) | undefined
        try {
            release = this.slots.take(session)
            await this.pass(request, response, session)
        } catch (error) {
            //The browser is gone, or the answer broke off in the middle: there is nobody to tell, and nothing to report
            if (response.headersSent || response.destroyed || session.signal.aborted) return void response.destroy()
            refuse(response, tellable(error, this.log))
        } finally {
            release?.()
        }
    }

    protected async pass(request: IncomingMessage, response: ServerResponse, session: Session): Promise<void> {
        const url: string = request.url ?? ''
        if (!url.startsWith(`${KUBE_ROUTE}/`)) throw new GatewayException('E_KUBE_PATH', 'This is no path of Kubernetes')
        const call: KubeCall = kubeCall(request.method!, url.slice(KUBE_ROUTE.length))
        //Before the first byte of the body is read: while the API is down nothing is waited for
        const client: KubeClient = this.api.as(personOf(session.identity))
        const body: { stream: IncomingMessage | Transform, type: string } | undefined = this.bodyOf(request, call)
        request.setTimeout(STALLED, (): unknown => response.destroy())
        const answer: IncomingMessage | undefined = await client.send({
            method: call.method,
            url: call.url,
            headers: {
                Accept: call.secrets === 'list' ? TABLE : request.headers.accept,
                //What is looked into has to be readable
                'Accept-Encoding': call.secrets === 'list' ? undefined : request.headers['accept-encoding'] as string | undefined,
                'Content-Type': body?.type,
                'Content-Length': body && request.headers['content-length']
            },
            body: body?.stream,
            signal: endingWith(session, response)
        }).catch(async (error: Error): Promise<never> => {
            //It may have been done, or not
            await this.remember(call, session, 0)
            throw error
        })
        await this.remember(call, session, answer.statusCode!).catch((error: Error): never => {
            answer.destroy()
            throw error
        })
        if (answer.statusCode === 401) {
            answer.destroy()
            throw await this.api.refusal()
        }
        if (call.secrets === 'list' && answer.statusCode! < 300 && !await isTable(answer)) {
            answer.destroy()
            throw new GatewayException('E_CLUSTER_ANSWER', 'Kubernetes did not answer with a table of the Secrets')
        }
        await passOn(answer, response)
    }

    /**
     * The body, if one is sent, cut off at the limit
     */
    protected bodyOf(request: IncomingMessage, call: KubeCall): { stream: IncomingMessage | Transform, type: string } | undefined {
        const announced: string | undefined = request.headers['content-length']
        const present: boolean = request.headers['transfer-encoding'] !== undefined || Number(announced ?? 0) > 0
        if (!present) return undefined
        const type: string = (request.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase()
        if (!TYPES[call.method]?.includes(type)) throw new GatewayException('E_KUBE_TYPE', 'A body of this type is not passed on')
        const tooLarge = (): GatewayException => new GatewayException('E_TOO_LARGE', 'The body is longer than {limit} bytes', {limit: LONGEST_BODY})
        if (Number(announced ?? 0) > LONGEST_BODY) throw tooLarge()
        if (announced !== undefined) return {stream: request, type: type}
        let length: number = 0
        const counted: Transform = new Transform({
            transform: (chunk: Buffer, _encoding: BufferEncoding, done: TransformCallback): void => {
                length += chunk.length
                done(length > LONGEST_BODY ? tooLarge() : null, chunk)
            }
        })
        request.on('close', (): unknown => request.readableEnded || counted.destroy())
        return {stream: request.pipe(counted), type: type}
    }

    /**
     * Write down what was changed, and who asked for a Secret. Whether Kubernetes gives its values is known only when it has
     * answered: then nothing of the answer has been read yet. It is held back, and passed on once its entry, with what came of
     * it, is on the disk. A refusal holds no values: it is noted like any other, and waits for nothing
     * @param call
     * @param session
     * @param result the status of the answer, 0 without one
     */
    protected async remember(call: KubeCall, session: Session, result: number): Promise<void> {
        const entry: KubeAuditEntry | undefined = entryOf(call, session, result)
        if (!entry) return
        if (!call.ofSecrets || result < 200 || result >= 300) return this.audit.record(entry)
        await this.audit.confirm(entry).catch((error: Error): never => {
            complain(this.log, 'The audit log cannot be written, so a Secret is not shown: %s', error.message)
            if (call.method === 'GET') throw new GatewayException('E_AUDIT', 'The audit log cannot be written')
            throw new GatewayException('E_AUDIT', 'It was done, but is not shown, as the audit log cannot be written', {done: 1})
        })
    }
}

/**
 * What is written down of a request: a change, or somebody who looks at a Secret
 * @param call
 * @param session
 * @param result the status of the answer, 0 without one
 * @returns undefined for what is not worth an entry
 */
export function entryOf(call: KubeCall, session: Session, result: number): KubeAuditEntry | undefined {
    const reads: boolean = call.method === 'GET'
    if ((reads && call.secrets !== 'one') || (!reads && QUESTIONS.includes(call.resource?.group ?? ''))) return undefined
    return {
        session: session,
        action: reads ? 'kube.secret.read' : 'kube.write',
        target: call.path,
        result: result,
        //A dry run writes nothing, but its answer shows the object
        params: {...(reads ? {} : {method: call.method}), ...(call.query.has('dryRun') ? {dryRun: 'All'} : {})}
    }
}

/**
 * Whether an answer begins as a table does. What was read of it is put back
 */
async function isTable(answer: IncomingMessage): Promise<boolean> {
    const wanted: number = 32
    const chunks: Buffer[] = []
    let length: number = 0
    const beginning: Buffer = await new Promise((resolve: (beginning: Buffer) => void, reject: (error: Error) => void): void => {
        const finish = (): void => {
            answer.off('readable', look).off('end', finish).off('error', reject)
            const read: Buffer = Buffer.concat(chunks)
            //At once: a short answer that was read to its end would be over in a moment
            if (!answer.readableEnded) answer.unshift(read)
            resolve(read)
        }
        const look = (): void => {
            for (let chunk: Buffer | null = answer.read(); chunk; chunk = answer.read()) {
                chunks.push(chunk)
                length += chunk.length
                if (length >= wanted) return finish()
            }
        }
        answer.on('readable', look).on('end', finish).on('error', reject)
    })
    return /^\s*{\s*"kind"\s*:\s*"Table"/.test(beginning.subarray(0, 64).toString('latin1'))
}
