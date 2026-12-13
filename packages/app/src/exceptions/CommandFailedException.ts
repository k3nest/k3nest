import {Exception} from 'lakutata'

/**
 * A program the supervisor ran did not succeed
 */
export class CommandFailedException extends Exception {
    public errno: string = 'E_COMMAND_FAILED'
}
