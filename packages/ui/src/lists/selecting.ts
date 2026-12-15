import {setQuery, useQuery} from '../lib/address'
import {withLabel, type Selecting} from './terms'

/**
 * The selectors of the page. They stand in the address, so that a link shows the same
 */
export function useSelecting(): Selecting {
    const [labels, fields] = [useQuery('labels'), useQuery('fields')]
    return {...labels ? {labelSelector: labels} : {}, ...fields ? {fieldSelector: fields} : {}}
}

/**
 * Show only what has this label
 */
export const askFor = (key: string, value: string): void => setQuery({labels: withLabel(new URLSearchParams(location.search).get('labels') ?? undefined, key, value)})
