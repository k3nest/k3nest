import {Component, DTO, type ILogger} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import {type FileHandle, mkdir, open, readdir, unlink} from 'node:fs/promises'
import path from 'node:path'
import type {Role} from 'shared'
import {Allowance} from '../lib/allowance.js'
import type {Session} from '../web/types.js'

/**
 * Something somebody did, or tried. The fields are all there is: no input of a request, and nothing secret, belongs here
 */
export interface AuditEvent {
    /**
     * What, such as session.open, node.remove or secret.read
     */
    action: string
    /**
     * What came of it: for a request to Kubernetes the HTTP status of its answer, 0 without one
     */
    result: 'done' | 'refused' | 'failed' | number
    /**
     * Who. Left out for somebody who is not signed in, and for the k3nest command
     */
    session?: Session
    /**
     * The account a sign-in was for, only when it exists: people type their password in the wrong field
     */
    name?: string
    by?: 'command'
    address?: string
    /**
     * On what: a node, a user, or a path of Kubernetes without its query
     */
    target?: string
    /**
     * Why it was refused or failed: a code
     */
    reason?: string
    operation?: string
    /**
     * Anything else that is no secret, such as how long a terminal was open
     */
    params?: Record<string, string | number>
}

const MONTH: RegExp = /^\d{4}-\d{2}\.jsonl$/

const MONTHS: number = 12

const SIZE: number = 64 * 1024 * 1024

/**
 * How much of a month may be used when somebody causes an entry: nobody can take the space of those who may do more
 */
const SHARES: Readonly<Record<'stranger' | Role, number>> = {stranger: 0.25, viewer: 0.5, operator: 0.75, administrator: 1}

/**
 * The entries of one kind within a minute. What is too much is counted, and noted as one entry: a wrong link tried a thousand
 * times must not hide a guessed password, nor fill the disk.
 *  strangers  of everybody who is not signed in, for each kind
 *  account    wrong passwords for one account that exists: never among the others
 *  person     what one person was refused, and their sign-ins
 *  object     what one person did to one object, or made of one kind in one namespace
 *  deeds      what one person did altogether
 *  unwritten  the lines in the log of the container for what the file does not take
 */
const ALLOWED: { strangers: number, account: number, person: number, object: number, deeds: number, unwritten: number } = {strangers: 20, account: 10, person: 20, object: 60, deeds: 1200, unwritten: 60}

/**
 * The entries that may wait for the disk: of one person, and of all. Who writes faster than the disk only delays themselves
 */
const WAITING: { person: number, all: number } = {person: 100, all: 1000}

const LENGTH: number = 300

type Cause = 'stranger' | Role

/**
 * A row of entries that are written one after the other
 */
interface Lane {
    turn: Promise<unknown>
    waiting: number
}

interface Line {
    text: string
    role: Cause
    /**
     * Whose place in the row it takes
     */
    owner: string
}

/**
 * Who did what, in a file for each month and in the log of the container, where nobody can remove it through the UI. A
 * failure to write is reported and stops nobody: a full disk must not keep the administrator out.
 *
 * What must not happen unnoticed waits for its entry, in a row of its own: however much is noted otherwise, it is not kept
 * waiting. The log of the container gets the lines that the file took, so it cannot grow faster; only when the disk fails, it
 * gets some of the others
 */
export class Audit extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Configurable(DTO.String().required())
    protected readonly directory: string

    /**
     * What is only noted, what somebody waits for, and what an administrator waits for
     */
    readonly #lanes: Readonly<Record<'noted' | 'confirmed' | 'administrators', Lane>> = {
        noted: {turn: Promise.resolve(), waiting: 0},
        confirmed: {turn: Promise.resolve(), waiting: 0},
        administrators: {turn: Promise.resolve(), waiting: 0}
    }

    /**
     * How many entries of each person wait to be noted
     */
    readonly #owners: Map<string, number> = new Map()

    /**
     * By what an entry that was too much would have said
     */
    readonly #allowance: Allowance = new Allowance(ALLOWED.strangers)

    /**
     * The same for what was done: whoever does a lot must not use up the kinds of the others
     */
    readonly #deeds: Allowance = new Allowance(ALLOWED.object, 60000, 10000)

    readonly #unwritten: Allowance = new Allowance(ALLOWED.unwritten)

    #failure: string | undefined

    /**
     * The shares of this month that were reported as used up
     */
    readonly #usedUp: Set<string> = new Set()

    /**
     * The month whose file is prepared
     */
    #month: { name: string, ready: Promise<void> } | undefined

    #timer: NodeJS.Timeout | undefined

    protected async init(): Promise<void> {
        this.#timer = setInterval((): void => this.settle(), 10000).unref()
    }

    protected async destroy(): Promise<void> {
        clearInterval(this.#timer)
        this.settle(true)
        await this.written()
    }

    /**
     * Why nothing can be written at the moment
     */
    public get failure(): string | undefined {
        return this.#failure
    }

    /**
     * Note something. It does not wait for the disk, and nothing is stopped when that fails
     * @param event
     */
    public record(event: AuditEvent): void {
        if (!this.isAllowed(event)) return
        void this.enter(this.#lanes.noted, this.lineOf(event)).then((failure: string | undefined): void => {
            if (failure === undefined) return
            for (const {over} of this.#unwritten.settle()) this.log.warn('[audit] %d more entries were not written', over)
            if (this.#unwritten.take('unwritten')) this.log.warn('[audit] not in the file: %s', this.lineOf(event).text)
        })
    }

    /**
     * Note something that must not happen unnoticed, such as showing a Secret. It happens only once this is done
     * @param event
     * @returns resolves once it is on the disk
     * @throws {Error} when it cannot be
     */
    public async confirm(event: AuditEvent): Promise<void> {
        const line: Line = this.lineOf(event)
        const failure: string | undefined = await this.enter(line.role === 'administrator' ? this.#lanes.administrators : this.#lanes.confirmed, line, true)
        if (failure !== undefined) throw new Error(`The audit log cannot be written: ${failure}`)
    }

    /**
     * Resolves when everything noted so far is written, or has failed
     */
    public async written(): Promise<void> {
        await Promise.all(Object.values(this.#lanes).map(({turn}: Lane): Promise<unknown> => turn))
    }

    /**
     * Note how many entries were too much
     * @param all also of the minute that has not ended
     */
    protected settle(all: boolean = false): void {
        for (const {kind, over} of [...this.#allowance.settle(all), ...this.#deeds.settle(all)]) {
            const {role = 'stranger', ...event}: { role?: Cause } = kind ? JSON.parse(kind) : {action: 'others'}
            void this.enter(this.#lanes.noted, {
                text: JSON.stringify({time: new Date().toISOString(), ...event, ...(role === 'stranger' ? {} : {role: role}), more: over}),
                role: role,
                owner: ''
            })
        }
    }

    /**
     * Whether an entry is written for itself. Otherwise it is counted with the others like it
     * @param event
     */
    protected isAllowed({action, result, reason, session, name, by, target, params}: AuditEvent): boolean {
        if (by) return true
        if (!session) return this.#allowance.take(JSON.stringify({action: action, result: result, reason: reason, name: name}), name ? ALLOWED.account : ALLOWED.strangers)
        const {id, name: person, role} = session.identity
        const who: object = {id: id, name: person, role: role}
        const kind: string = JSON.stringify({action: action, result: result, reason: reason, ...who})
        const done: boolean = typeof result === 'number' ? result > 0 && result < 400 : result === 'done'
        //Who signs in again and again does nothing with it
        if (!done || action.startsWith('session.')) return this.#allowance.take(kind, ALLOWED.person)
        //The same thing done to the same object again and again is told with its number. Everything else is told by itself, as
        //far as one person can do it by hand or with a program that means no harm
        if (!this.#deeds.take(JSON.stringify({action: action, result: result, target: target?.slice(0, LENGTH), method: params?.method, ...who}))) return false
        if (!this.#deeds.take(kind, ALLOWED.deeds)) return false
        if ((this.#owners.get(id) ?? 0) < WAITING.person) return true
        this.#deeds.take(kind, 0)
        return false
    }

    protected lineOf(event: AuditEvent): Line {
        const {session, ...rest} = event
        const identity = session?.identity
        const entry: Record<string, unknown> = {
            ...rest.params,
            time: new Date().toISOString(),
            action: rest.action,
            result: rest.result,
            id: identity?.id,
            name: identity?.name ?? rest.name,
            role: identity?.role,
            emergency: identity?.emergency || undefined,
            session: session?.id,
            by: rest.by,
            address: rest.address,
            target: rest.target,
            reason: rest.reason,
            operation: rest.operation
        }
        return {
            text: JSON.stringify(entry, (_key: string, value: unknown): unknown => typeof value === 'string' && value.length > LENGTH ? `${value.slice(0, LENGTH)}…` : value),
            role: identity?.role ?? (rest.by ? 'administrator' : 'stranger'),
            owner: identity?.id ?? ''
        }
    }

    /**
     * Write a line when it is its turn
     * @param lane
     * @param line
     * @param safe whether it has to be on the disk, and not only with the system
     * @returns why it could not be written
     */
    protected enter(lane: Lane, line: Line, safe: boolean = false): Promise<string | undefined> {
        if (lane.waiting >= WAITING.all) {
            const reason: string = 'the disk does not keep up'
            this.report(reason)
            return Promise.resolve(reason)
        }
        const {owner} = line
        lane.waiting++
        if (!safe) this.#owners.set(owner, (this.#owners.get(owner) ?? 0) + 1)
        const result: Promise<string | undefined> = lane.turn.then(async (): Promise<string | undefined> => {
            try {
                const refused: string | undefined = await this.write(line, safe)
                if (refused === undefined) this.log.info('[audit] %s', line.text)
                return refused
            } catch (error) {
                this.report((error as Error).message)
                return (error as Error).message
            } finally {
                lane.waiting--
                if (!safe) {
                    const left: number = this.#owners.get(owner)! - 1
                    if (left) this.#owners.set(owner, left)
                    else this.#owners.delete(owner)
                }
            }
        })
        lane.turn = result
        return result
    }

    /**
     * Add a line to the file of the month. Several rows do this at the same time: the system puts each line at the end, whole
     * @param line
     * @param safe
     * @returns why there is no room for it
     * @throws {Error} when the disk refuses it, or the month is full for everybody
     */
    protected async write({text, role}: Line, safe: boolean): Promise<string | undefined> {
        const month: string = `${new Date().toISOString().slice(0, 7)}.jsonl`
        await this.prepare(month)
        const file: FileHandle = await open(path.join(this.directory, month), 'a', 0o600).catch((error: Error): never => {
            this.#month = undefined
            throw error
        })
        try {
            const {size} = await file.stat()
            if (size + Buffer.byteLength(text) + 1 > SIZE * SHARES[role]) {
                if (SHARES[role] === 1) throw new Error(`${month} is full`)
                //Nothing is broken: the rest is kept for those who may do more
                if (!this.#usedUp.has(role)) this.log.warn('The audit log of this month has no more room for entries of the role %s: what they do from now on is in the log of the container only, as far as there is not too much of it', role)
                this.#usedUp.add(role)
                return `${month} has no more room for the role ${role}`
            }
            await file.appendFile(`${text}\n`)
            if (safe) await file.datasync()
        } finally {
            await file.close()
        }
        if (this.#failure) this.log.info('The audit log is written again')
        this.#failure = undefined
        return undefined
    }

    /**
     * Have the directory, and no file that is too old, once for each month
     * @param month the name of its file
     */
    protected prepare(month: string): Promise<void> {
        if (this.#month?.name !== month) {
            const ready: Promise<void> = (async (): Promise<void> => {
                await mkdir(this.directory, {recursive: true, mode: 0o700})
                await this.forget(month)
                this.#usedUp.clear()
            })()
            this.#month = {name: month, ready: ready}
            ready.catch((): void => {
                if (this.#month?.ready === ready) this.#month = undefined
            })
        }
        return this.#month.ready
    }

    /**
     * Remove the files older than a year
     * @param month the file of this month
     */
    protected async forget(month: string): Promise<void> {
        const files: string[] = (await readdir(this.directory)).filter((name: string): boolean => MONTH.test(name) && name !== month).sort()
        for (const name of files.slice(0, Math.max(0, files.length + 1 - MONTHS))) {
            await unlink(path.join(this.directory, name))
            this.log.info('Removed the audit log %s: they are kept for %d months', name, MONTHS)
        }
    }

    /**
     * Once for each reason, not for each entry
     * @param reason
     */
    protected report(reason: string): void {
        if (this.#failure !== reason) this.log.error('The audit log cannot be written in %s: %s. Some of the entries are in the log of the container', this.directory, reason)
        this.#failure = reason
    }
}
