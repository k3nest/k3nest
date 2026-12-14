import {GatewayException} from '../exceptions/GatewayException.js'
import type {Session} from './types.js'

interface SlotLimits {
    /**
     * For one person, in all their sessions: anybody can open another session
     */
    person: number
    all: number
    /**
     * How many of all are kept for administrators: the others together must not keep them from what has to be done
     */
    reserved: number
}

/**
 * How much of something may be open at the same time, for one person and for all
 */
export class Slots {
    readonly #taken: Map<string, number> = new Map()

    #all: number = 0

    /**
     * Those of people who are no administrators
     */
    #others: number = 0

    /**
     * @param what its name in the error
     * @param limits
     */
    constructor(protected readonly what: string, protected readonly limits: SlotLimits) {
    }

    /**
     * Whether there is room for one more
     * @param session
     * @throws GatewayException when there is not
     */
    public check({identity}: Session): void {
        const {person, all, reserved} = this.limits
        const own: boolean = (this.#taken.get(identity.id) ?? 0) >= person
        const full: boolean = this.#all >= all || (identity.role !== 'administrator' && this.#others >= all - reserved)
        if (own || full) throw new GatewayException('E_LIMIT', 'Too much is open at the same time: {what}', {what: this.what, limit: own ? person : all})
    }

    /**
     * Take one
     * @param session
     * @returns gives it back; only the first call counts
     */
    public take(session: Session): () => void {
        this.check(session)
        const {id, role} = session.identity
        const other: number = role === 'administrator' ? 0 : 1
        this.#all++
        this.#others += other
        this.#taken.set(id, (this.#taken.get(id) ?? 0) + 1)
        let given: boolean = false
        return (): void => {
            if (given) return
            given = true
            this.#all--
            this.#others -= other
            const left: number = this.#taken.get(id)! - 1
            if (left) this.#taken.set(id, left)
            else this.#taken.delete(id)
        }
    }
}
