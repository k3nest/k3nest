import {Component, DTO, type ILogger} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import {mkdir, readFile, stat} from 'node:fs/promises'
import path from 'node:path'
import type {Access} from 'shared/access'
import {SYSTEM_NAMESPACES} from 'shared/credentials'
import {AccessException} from '../exceptions/AccessException.js'
import {RefusedException} from '../exceptions/RefusedException.js'
import {writeDurably} from '../lib/durableFile.js'

/**
 * What somebody may do, and how the directory named them when it was last asked
 */
export interface RightsRecord extends Access {
    readonly name: string
    readonly displayName: string
    /**
     * An administrator because the LDAP server outside says so (LDAP_ADMIN_FILTER), and only as long as it does: see
     * OutsideAccounts.settle()
     */
    readonly byFilter?: true
}

/**
 * Who may do what, in a file of k3nest: the directory, built in or outside, only says who somebody is (user's decision,
 * 2026-12-16). By the id of the person, so that a new account of an old name has nothing
 *
 * Emits changed when somebody got or lost something
 */
export class Rights extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Configurable(DTO.String().required())
    protected readonly file: string

    #records: ReadonlyMap<string, RightsRecord> | undefined

    protected async init(): Promise<void> {
        try {
            const text: string | undefined = await this.read(this.file)
            if (text === undefined && await this.read(this.copy) !== undefined) throw new Error('it is missing, but there is a copy of it')
            this.#records = this.recordsIn(text ?? '{}')
        } catch (error) {
            //Not taken for an empty one: the next change would write over it
            this.log.error('Who may do what cannot be read from %s, nobody can sign in with a password: %s. k3nest admin link still opens the UI; k3nest admin restore-accounts takes the copy', this.file, (error as Error).message)
        }
    }

    /**
     * As it was after the last change: a file that is damaged is replaced by it when somebody says so
     */
    protected get copy(): string {
        return `${this.file}.bak`
    }

    protected async read(file: string): Promise<string | undefined> {
        return readFile(file, 'utf8').catch((error: NodeJS.ErrnoException): undefined => {
            if (error.code === 'ENOENT') return undefined
            throw error
        })
    }

    protected recordsIn(text: string): ReadonlyMap<string, RightsRecord> {
        return new Map(Object.entries(JSON.parse(text) as Record<string, RightsRecord>))
    }

    /**
     * Put the copy in the place of a file that cannot be read
     * @returns when the copy was made
     */
    public async restore(): Promise<string> {
        try {
            const text: string = await readFile(this.copy, 'utf8')
            const records: ReadonlyMap<string, RightsRecord> = this.recordsIn(text)
            const {mtime} = await stat(this.copy)
            await writeDurably(this.file, text)
            this.#records = records
            this.emit('changed')
            this.log.warn('Who may do what was restored as it was at %s', mtime.toISOString())
            return mtime.toISOString()
        } catch (error) {
            throw new RefusedException('There is no copy of the rights that can be used: {reason}', {reason: (error as Error).message})
        }
    }

    public get available(): boolean {
        return !!this.#records
    }

    public of(id: string): RightsRecord | undefined {
        return this.records.get(id)
    }

    public all(): [id: string, record: RightsRecord][] {
        return [...this.records]
    }

    /**
     * The namespaces that some operator may change. Never those of the system: who can change what runs there has the whole cluster
     */
    public get namespaces(): string[] {
        return [...new Set([...this.#records?.values() ?? []].flatMap(({role, namespaces}: RightsRecord): string[] => role === 'operator' ? namespaces : []))].filter((name: string): boolean => !SYSTEM_NAMESPACES.includes(name)).sort()
    }

    /**
     * Give somebody other rights, or none. Once this returns, it is on the disk. One at a time: see People.inTurn()
     * @param id
     * @param record
     */
    public async set(id: string, record: RightsRecord | undefined): Promise<void> {
        const next: Map<string, RightsRecord> = new Map(this.records)
        if (record) next.set(id, {...record, namespaces: record.role === 'operator' ? [...new Set(record.namespaces)].sort() : []})
        else next.delete(id)
        const text: string = JSON.stringify(Object.fromEntries(next), undefined, 2)
        try {
            await mkdir(path.dirname(this.file), {recursive: true, mode: 0o700})
            await writeDurably(this.file, text)
        } catch (error) {
            this.log.error('Who may do what cannot be written: %s', (error as Error).message)
            throw new AccessException('E_ACCOUNTS')
        }
        this.#records = next
        await writeDurably(this.copy, text).catch((error: Error): void => this.log.error('No copy could be made of who may do what: %s. Restoring it would bring back an older state', error.message))
        this.emit('changed')
    }

    protected get records(): ReadonlyMap<string, RightsRecord> {
        if (!this.#records) throw new AccessException('E_ACCOUNTS')
        return this.#records
    }
}
