import {Exception} from 'lakutata'

/**
 * What was asked for is not done, as things are. The message says why, and what would do
 */
export class RefusedException extends Exception {
    public errno: string = 'E_REFUSED'
}
