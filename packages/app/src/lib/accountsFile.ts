import {DN, type DirectoryChange, type DirectoryEntry, type LDIFContentRecord, LDAPUnavailableException, type LDIFRecord, MemoryBackend, parseLDIF, ResultCode, type Schema, stringifyLDIF, type WriteContext} from '@lakutata/ldap-engine'
import {createHash} from 'node:crypto'
import {readFile, stat} from 'node:fs/promises'
import {writeDurably} from './durableFile.js'

const HEADER: RegExp = /^# k3nest accounts 1 sha256:([0-9a-f]{64})\n([\s\S]*)$/

/**
 * What the engine notes at a sign-in: the failures and the last success. Not its other internal writes, among which is every
 * change of a password
 */
const SIGN_IN_STATE: ReadonlySet<string> = new Set(['pwdfailuretime', 'pwdlastsuccess', 'pwdgraceusetime', 'pwdaccountlockedtime'])

function digest(text: string): string {
    return createHash('sha256').update(text).digest('hex')
}

/**
 * The entries of the directory, in memory and in one file. The memory backend of the engine, which writes the whole file
 * after each change and answers only then: good for hundreds of people, and without a database, whose native code could take
 * the virtual machines down with it.
 *
 * Takes a failed change back through two protected fields of the engine: its version is pinned, AccountsFile.spec.ts tells
 * when that stops working
 */
export class AccountsFile extends MemoryBackend {
    readonly #file: string

    /**
     * The change being written
     */
    #turn: Promise<void> = Promise.resolve()

    /**
     * The file being written
     */
    #disk: Promise<void> = Promise.resolve()

    #copyFailure: string | undefined

    /**
     * Whether the changes wait for the end of together()
     */
    #waiting: boolean = false

    constructor(suffix: string, file: string) {
        super(suffix)
        this.#file = file
    }

    /**
     * Where a copy is kept, as new as the last change somebody made
     */
    public get copy(): string {
        return `${this.#file}.bak`
    }

    /**
     * Read the file
     * @param schema
     * @returns false when there is none, nor a copy: this is the first start
     * @throws {Error} when it is damaged, or only the copy is there: nothing is changed
     */
    public async open(schema: Schema): Promise<boolean> {
        const text: string | undefined = await this.#read(this.#file)
        //One that cannot be read is made anew, as long as the file is good
        const copy: string | Error | undefined = await this.#read(this.copy).catch((error: Error): Error => error)
        if (text === undefined) {
            if (copy === undefined) return false
            throw new Error(`${this.#file} is missing, but there is a copy of it: ${this.copy}`)
        }
        this.load(AccountsFile.read(this.#file, text), schema)
        if (copy !== text) await this.#keepCopy(text)
        return true
    }

    /**
     * Why the copy is older than the file
     */
    public get copyFailure(): string | undefined {
        return this.#copyFailure
    }

    async #read(file: string): Promise<string | undefined> {
        return readFile(file, 'utf8').catch((error: NodeJS.ErrnoException): undefined => {
            if (error.code === 'ENOENT') return undefined
            throw error
        })
    }

    /**
     * Keep a copy of what the file has now. Without it nobody is kept out, but an older one would bring back old passwords and
     * people who were removed: that it could not be made is reported
     * @param text
     */
    async #keepCopy(text: string): Promise<void> {
        this.#copyFailure = await writeDurably(this.copy, text).then((): undefined => undefined, (error: Error): string => error.message)
    }

    /**
     * Read a copy, without using it
     * @param file the accounts file
     * @returns its text, and when it was made
     * @throws {Error} when it is damaged as well
     */
    public static async readCopy(file: string): Promise<{ text: string, madeAt: Date }> {
        const [text, {mtime}] = await Promise.all([readFile(`${file}.bak`, 'utf8'), stat(`${file}.bak`)])
        AccountsFile.read(`${file}.bak`, text)
        return {text: text, madeAt: mtime}
    }

    /**
     * The entries of a file
     * @param file for the error
     * @param text
     */
    public static read(file: string, text: string): DirectoryEntry[] {
        const [, sum, body] = HEADER.exec(text) ?? []
        if (sum === undefined || digest(body) !== sum) throw new Error(`${file} is damaged: its content does not match its checksum`)
        return parseLDIF(body)
            .filter((record: LDIFRecord): record is LDIFContentRecord => record.changeType === 'content')
            .map((record: LDIFContentRecord): DirectoryEntry => ({dn: DN.parse(record.dn), attributes: record.attributes}))
    }

    /**
     * Make several changes and write them at once: all of them are kept, or none
     * @param changes
     */
    public async together<T>(changes: () => Promise<T>): Promise<T> {
        await this.#turn
        const before: DirectoryEntry[] = this.entries()
        this.#waiting = true
        try {
            const result: T = await changes()
            await this.#save(true)
            return result
        } catch (error) {
            this.#restore(before)
            throw error
        } finally {
            this.#waiting = false
        }
    }

    public override add(context: WriteContext, entry: DirectoryEntry): Promise<void> {
        return this.#write((): Promise<void> => super.add(context, entry))
    }

    /**
     * The state of a sign-in stays in memory when the disk refuses it, until the next change takes it along: a full disk must
     * not keep anybody out
     */
    public override modify(context: WriteContext, dn: DN, changes: DirectoryChange[]): Promise<void> {
        const state: boolean = context.internal && changes.every((change: DirectoryChange): boolean => SIGN_IN_STATE.has(change.attribute.type.toLowerCase()))
        return this.#write((): Promise<void> => super.modify(context, dn, changes), state)
    }

    public override delete(context: WriteContext, dn: DN, options: { subtree: boolean }): Promise<void> {
        return this.#write((): Promise<void> => super.delete(context, dn, options))
    }

    public override modifyDN(context: WriteContext, dn: DN, entry: DirectoryEntry): Promise<void> {
        return this.#write((): Promise<void> => super.modifyDN(context, dn, entry))
    }

    /**
     * Make a change and write it, one at a time. It is taken back when it cannot be written
     * @param change
     * @param optional whether it stays in memory then
     */
    #write(change: () => Promise<void>, optional: boolean = false): Promise<void> {
        const result: Promise<void> = this.#turn.then(async (): Promise<void> => {
            const before: DirectoryEntry[] = this.entries()
            await change()
            if (this.#waiting) return
            try {
                //What a sign-in notes is not worth a second file each time
                await this.#save(!optional)
            } catch (error) {
                if (optional) return
                this.#restore(before)
                throw error
            }
        })
        this.#turn = result.catch((): void => undefined)
        return result
    }

    #restore(entries: DirectoryEntry[]): void {
        this.stored.clear()
        this.children.clear()
        this.load(entries, this.schema)
    }

    /**
     * Write the entries as they are at this moment, after what is being written already
     * @param copy whether somebody changed something: the copy has to have it too
     */
    #save(copy: boolean): Promise<void> {
        const body: string = stringifyLDIF(this.entries().map((entry: DirectoryEntry): LDIFContentRecord => ({
            changeType: 'content',
            dn: entry.dn.toString(),
            attributes: entry.attributes
        })))
        const text: string = `# k3nest accounts 1 sha256:${digest(body)}\n${body}`
        const result: Promise<void> = this.#disk.then(async (): Promise<void> => {
            await writeDurably(this.#file, text).catch((error: Error): never => {
                throw new LDAPUnavailableException(ResultCode.unavailable, `The accounts cannot be written: ${error.message}`)
            })
            if (copy) await this.#keepCopy(text)
        })
        this.#disk = result.catch((): void => undefined)
        return result
    }
}
