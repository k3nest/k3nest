import {Component, type ILogger} from 'lakutata'
import {Inject} from 'lakutata/decorator/di'
import type {IncomingMessage} from 'node:http'
import type {KubeStatus} from 'shared/live'
import {warningsIn} from 'shared/security'
import {GatewayException} from '../exceptions/GatewayException.js'
import {KubeException} from '../exceptions/KubeException.js'
import {type KubeClient, readAnswer, statusOf} from '../lib/kube/client.js'
import {exec, type ExecOutcome} from '../lib/kube/exec.js'
import {personOf} from '../lib/kube/headers.js'
import {type KubeCall, kubeCall, kubeChannel} from '../lib/kube/path.js'
import type {AuditSink} from '../web/AuditSink.js'
import {endingOf} from '../web/ending.js'
import {entryOf} from '../web/KubeProxy.js'
import {Slots} from '../web/Slots.js'
import type {Session} from '../web/types.js'
import type {PersonalApi} from './ClusterApi.js'

/**
 * The longest answer that is read, and the longest body that is sent, in bytes. Both are whole in the memory of the process that owns the
 * virtual machines
 */
const LONGEST: number = 3 * 1024 * 1024

export interface KubeOrder {
    method?: string
    /**
     * Of the API of Kubernetes, with its query
     */
    url: string
    type?: string
    body?: string
    accept?: string
    /**
     * How long the answer may be, where it is longer than usual
     */
    longest?: number
}

export interface KubeReply<T> {
    value: T
    warnings: string[]
}

/**
 * What a program of an AI asks of Kubernetes: with the rights of its account and never with those of the supervisor, by the same rules as
 * the requests of the pages, and into the same audit log
 */
export class PersonalKube extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Inject('clusterApi')
    protected readonly api: PersonalApi

    @Inject('audit')
    protected readonly audit: AuditSink

    protected readonly slots: Slots = new Slots('requests', {person: 20, all: 50, reserved: 20})

    /**
     * Ask for something in JSON
     * @param session
     * @param order
     * @param signal
     * @throws KubeException when Kubernetes refuses
     */
    public async json<T>(session: Session, order: KubeOrder, signal: AbortSignal): Promise<KubeReply<T>> {
        const {text, warnings} = await this.text(session, order, signal)
        try {
            return {value: JSON.parse(text) as T, warnings: warnings}
        } catch {
            throw new GatewayException('E_CLUSTER_ANSWER', 'The answer of Kubernetes is no JSON')
        }
    }

    public async text(session: Session, {method = 'GET', url, type, body, accept, longest = LONGEST}: KubeOrder, signal: AbortSignal): Promise<{ text: string, warnings: string[] }> {
        const call: KubeCall = kubeCall(method, url)
        if (body !== undefined && Buffer.byteLength(body) > LONGEST) throw new GatewayException('E_TOO_LARGE', 'The body is longer than {limit} bytes', {limit: LONGEST})
        const client: KubeClient = this.api.as(personOf(session.identity))
        const release: () => void = this.slots.take(session)
        const ending = endingOf(session, signal)
        try {
            const answer: IncomingMessage = await client.send({
                method: call.method,
                url: call.url,
                headers: {Accept: accept ?? 'application/json', ...body === undefined ? {} : {'Content-Type': type ?? 'application/json', 'Content-Length': String(Buffer.byteLength(body))}},
                body: body,
                signal: ending.signal
            }).catch((error: Error): never => {
                //It may have been done, or not
                this.remember(call, session, 0)
                throw error
            })
            this.remember(call, session, answer.statusCode!)
            if (answer.statusCode === 401) {
                answer.destroy()
                throw await this.api.refusal()
            }
            const text: string = (await readAnswer(answer, longest)).toString('utf8')
            if (answer.statusCode! >= 300) throw new KubeException(statusOf(answer.statusCode!, text) as KubeStatus)
            return {text: text, warnings: warningsIn(answer.headers.warning as string | undefined)}
        } finally {
            ending.release()
            release()
        }
    }

    /**
     * Run a command in a container
     */
    public async exec(session: Session, pod: { namespace: string, name: string, container?: string }, command: readonly string[], limits: { time: number, length: number }, signal: AbortSignal): Promise<ExecOutcome> {
        const query: URLSearchParams = new URLSearchParams([...pod.container ? [['container', pod.container]] : [], ['stdout', '1'], ['stderr', '1'], ...command.map((word: string): [string, string] => ['command', word])] as [string, string][])
        const {url, path} = kubeChannel(`/api/v1/namespaces/${encodeURIComponent(pod.namespace)}/pods/${encodeURIComponent(pod.name)}/exec?${query}`)
        const client: KubeClient = this.api.as(personOf(session.identity))
        const release: () => void = this.slots.take(session)
        const ending = endingOf(session, signal)
        let runs: boolean = false
        //Not the command: there may be a password in it
        const note = (result: number): void => this.audit.record({session: session, action: 'kube.exec.open', target: path, result: result, params: {...pod.container ? {container: pod.container} : {}, program: 'mcp'}})
        try {
            //Noted as soon as it runs: who ends the call then does not end the command
            return await exec(client, url, limits, ending.signal, (): void => {
                runs = true
                note(101)
            })
        } catch (error) {
            if (!runs) note(error instanceof KubeException ? error.code : 0)
            throw error
        } finally {
            ending.release()
            release()
        }
    }

    /**
     * Only what was changed: the values of a Secret never leave here, so nobody has looked at one
     */
    protected remember(call: KubeCall, session: Session, result: number): void {
        const entry = call.method === 'GET' ? undefined : entryOf(call, session, result)
        if (entry) this.audit.record({...entry, params: {...entry.params, program: 'mcp'}})
    }
}
