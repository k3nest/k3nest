import {Exception} from 'lakutata'
import type {HelmCode} from 'shared/helm'

const STATUS: Readonly<Partial<Record<HelmCode, number>>> = {
    E_HELM_UNKNOWN: 404,
    E_HELM_FORBIDDEN: 403,
    E_HELM_REPOSITORY: 502,
    E_HELM_TIMEOUT: 504,
    E_HELM_STOPPED: 503,
    E_HELM_VALUES: 422,
    E_HELM_FAILED: 422
}

/**
 * Helm did not do what it was asked for. What it said about it goes to the administrator who asked, and never into the log: it may
 * quote a value
 */
export class HelmException extends Exception {
    public errno: HelmCode

    public readonly statusCode: number

    public readonly params: Record<string, string | number>

    /**
     * @param errno
     * @param said what Helm said
     */
    constructor(errno: HelmCode, said: string = '') {
        //What the browser is told besides the code is read from what the exception was made with
        super('Helm did not do it', said ? {said: said} : {})
        this.errno = errno
        this.statusCode = STATUS[errno] ?? 409
        this.params = said ? {said: said} : {}
    }
}
