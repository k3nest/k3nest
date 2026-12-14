import {Exception} from 'lakutata'

/**
 * A request to the control channel that does not come from the k3nest command
 */
export class ControlRefusedException extends Exception {
    public errno: string = 'E_CONTROL_REFUSED'

    public readonly statusCode: number = 401
}
