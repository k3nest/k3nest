import type {Socket} from 'node:net'

/**
 * A connection that was let in
 */
export interface Place {
    readonly address: string
    /**
     * Of a trusted reverse proxy: many people share it, so it is neither counted by its address nor closed for another one
     */
    readonly proxy: boolean
    /**
     * What has to be closed: the connection itself, or the TLS on it
     */
    socket: Socket
    /**
     * Who has shown on it that they are signed in
     */
    person?: string
    administrator?: boolean
}

export interface PlaceLimits {
    /**
     * The connections nobody has signed in on yet
     */
    strangers: number
    /**
     * Those from one address
     */
    address: number
    /**
     * The connections of people who are signed in, and of proxies
     */
    people: number
    /**
     * Those of one person
     */
    person: number
    /**
     * How many of those for people are kept for administrators: the others together must not keep them from what has to be done
     */
    reserved: number
}

/**
 * More connections than the browsers of a few people open without signing in. Below this, nobody is singled out for their
 * number: else somebody with many addresses, and few connections from each, could get those closed who sign in
 */
const USUAL: number = 50

/**
 * The places at the door. Who comes in cannot be told apart before the first request: so nobody is turned away, but when there
 * are too many strangers, the one who has been there longest without signing in has to leave: from the address with the most,
 * if those are far more than a few browsers need, otherwise of all. Whoever holds connections only loses them to the next one; and the
 * places of people who are signed in are not touched
 */
export class Places {
    readonly #strangers: Map<string, Set<Place>> = new Map()

    /**
     * All of them, the oldest first
     */
    readonly #waiting: Set<Place> = new Set()

    readonly #people: Map<string, number> = new Map()

    #known: number = 0

    /**
     * Those of administrators among them
     */
    #administrators: number = 0

    /**
     * @param limits
     * @param onFull is told when a stranger has to leave
     */
    constructor(protected readonly limits: PlaceLimits, protected readonly onFull: (address: string, strangers: number) => void = (): void => undefined) {
    }

    /**
     * The connections there are
     */
    public get size(): number {
        return this.#waiting.size + this.#known
    }

    /**
     * Let a connection in
     * @param socket
     * @param address
     * @param proxy
     * @returns undefined when there is no place, which happens only to proxies
     */
    public take(socket: Socket, address: string, proxy: boolean): Place | undefined {
        const place: Place = {socket: socket, address: address, proxy: proxy}
        if (proxy) {
            if (!this.hasRoom(false)) return undefined
            this.#known++
            return place
        }
        const [oldest] = this.#strangers.get(address) ?? []
        if (oldest && this.#strangers.get(address)!.size >= this.limits.address) this.leave(oldest)
        else if (this.#waiting.size >= this.limits.strangers) this.leave(this.next())
        //Only now: it may have been emptied
        const own: Set<Place> = this.#strangers.get(address) ?? new Set()
        this.#strangers.set(address, own.add(place))
        this.#waiting.add(place)
        return place
    }

    /**
     * Somebody has shown on a connection that they are signed in. It stays a stranger's when they have too many already
     * @param place
     * @param person
     * @param administrator
     */
    public recognise(place: Place, person: string, administrator: boolean): void {
        if (place.proxy || place.person !== undefined) return
        const count: number = this.#people.get(person) ?? 0
        if (count >= this.limits.person || !this.hasRoom(administrator) || !this.forget(place)) return
        place.person = person
        place.administrator = administrator
        this.#people.set(person, count + 1)
        this.#known++
        if (administrator) this.#administrators++
    }

    /**
     * A connection has ended
     * @param place
     */
    public give(place: Place): void {
        if (place.proxy) this.#known--
        else if (place.person === undefined) this.forget(place)
        else {
            this.#known--
            if (place.administrator) this.#administrators--
            const left: number = this.#people.get(place.person)! - 1
            if (left) this.#people.set(place.person, left)
            else this.#people.delete(place.person)
        }
    }

    protected hasRoom(administrator: boolean): boolean {
        const {people, reserved} = this.limits
        return this.#known < people && (administrator || this.#known - this.#administrators < people - reserved)
    }

    /**
     * Who has to leave next, when there are too many strangers
     */
    protected next(): Place {
        let most: Set<Place> | undefined
        for (const own of this.#strangers.values()) if (own.size > Math.max(USUAL, most?.size ?? 0)) most = own
        const [oldest] = most ?? this.#waiting
        return oldest
    }

    protected leave(place: Place): void {
        this.forget(place)
        this.onFull(place.address, this.#waiting.size + 1)
        place.socket.destroy()
    }

    /**
     * @param place
     * @returns false when it is not among the strangers any more
     */
    protected forget(place: Place): boolean {
        if (!this.#waiting.delete(place)) return false
        const own: Set<Place> = this.#strangers.get(place.address)!
        own.delete(place)
        if (!own.size) this.#strangers.delete(place.address)
        return true
    }
}
