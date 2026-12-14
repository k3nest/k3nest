import type {LogChoice} from '../logs/LogView'

/**
 * Whose log is shown, as it stands in the address: <pod>/<container>, and /previous for the run before
 */
export function logOf({pod = '', container = '', previous}: LogChoice): string {
    return [pod, container, ...previous ? ['previous'] : []].join('/')
}

export function readLog(text: string | undefined): Partial<LogChoice> {
    const [pod, container, previous] = text?.split('/') ?? []
    return {...pod ? {pod} : {}, ...container ? {container} : {}, previous: previous === 'previous'}
}
