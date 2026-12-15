import {isAdministrator} from '../create/where'
import {useSnapshot} from '../data/store'
import type {Place} from './nav'

/**
 * The places this person has something to do in: what only administrators may see is no entry for the others
 */
export function usePlaces(all: readonly Place[]): readonly Place[] {
    const administrator: boolean = useSnapshot(isAdministrator)
    return administrator ? all : all.filter(({administrators}: Place) => !administrators)
}
