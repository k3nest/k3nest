/**
 * A moment, by a clock that nobody can set and by the one on the wall
 */
export interface Moment {
    readonly steady: number
    readonly wall: number
}

/**
 * Milliseconds of a clock that only goes forward. For what must not last longer when the time of the machine is set back
 */
export function steady(): number {
    return performance.now()
}

export function moment(): Moment {
    return {steady: steady(), wall: Date.now()}
}

/**
 * How long ago a moment was. The longer one of both clocks counts: the one on the wall may have been set back, and the steady
 * one stands still while the machine sleeps
 * @param since
 */
export function elapsed(since: Moment): number {
    return Math.max(steady() - since.steady, Date.now() - since.wall)
}
