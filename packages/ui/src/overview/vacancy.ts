import {store, type Store} from '../lib/store'

const KEPT: string = 'k3nest.vacant'

function before(): boolean {
    try {
        return localStorage.getItem(KEPT) === 'shown'
    } catch {
        return false
    }
}

/**
 * Whether layers stand on the map in which nothing runs, to see the whole of it
 */
export const vacancy: Store<boolean> = store<boolean>(before())

export function showVacant(next: boolean): void {
    vacancy.set(next)
    try {
        localStorage.setItem(KEPT, next ? 'shown' : '')
    } catch {
        //It holds until the page is left
    }
}
