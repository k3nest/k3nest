import {Exception} from 'lakutata'

/**
 * What answers at the address of a node is not the machine that answered there before
 */
export class HostKeyChangedException extends Exception {
    public errno: string = 'E_HOST_KEY_CHANGED'
}
