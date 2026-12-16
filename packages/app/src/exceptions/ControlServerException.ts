import {Exception} from 'lakutata'

/**
 * The control server of the network of the external nodes did not do what was asked. Its words never hold the key of the
 * API: it is only in a header
 */
export class ControlServerException extends Exception {
    public errno: string = 'E_CONTROL_SERVER'

    public readonly statusCode: number = 502

    /**
     * The HTTP status of the control server; 0 when it did not answer
     */
    public readonly status: number

    /**
     * What it said, or why there was no answer
     */
    public readonly detail: string

    constructor(template: string, params: Record<string, string | number>, status: number, detail: string) {
        super(template, params)
        this.status = status
        this.detail = detail
    }
}
