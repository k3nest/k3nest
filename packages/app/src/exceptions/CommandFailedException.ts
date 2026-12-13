import {Exception} from 'lakutata'

/**
 * A program the supervisor ran did not succeed
 */
export class CommandFailedException extends Exception {
    public errno: string = 'E_COMMAND_FAILED'

    /**
     * The exit status of the program; undefined when it could not be started, or was killed
     */
    public exitStatus?: number

    /**
     * What the program said, without the command
     */
    public reason?: string
}
