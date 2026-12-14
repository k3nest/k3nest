import {Exception} from 'lakutata'

/**
 * A ticket was asked for something k3nest does not open
 */
export class UnknownTargetException extends Exception {
    public errno: string = 'E_TARGET_UNKNOWN'

    public readonly statusCode: number = 404
}
