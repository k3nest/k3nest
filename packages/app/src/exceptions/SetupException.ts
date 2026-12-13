import {Exception} from 'lakutata'

/**
 * The cluster cannot be brought up with the options or the devices the container was given. The message says what to change
 */
export class SetupException extends Exception {
    public errno: string = 'E_SETUP'
}
