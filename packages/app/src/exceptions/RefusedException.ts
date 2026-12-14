import {Exception} from 'lakutata'

/**
 * What was asked for is not done, as things are. The code and the message say why
 */
export class RefusedException extends Exception {
    public errno: string = 'E_REFUSED'

    public readonly statusCode: number = 409
}

/**
 * There is no such node
 */
export class NodeUnknownException extends RefusedException {
    public errno: string = 'E_NODE_UNKNOWN'

    public readonly statusCode: number = 404
}

/**
 * There is no such operation
 */
export class OperationUnknownException extends RefusedException {
    public errno: string = 'E_OPERATION_UNKNOWN'

    public readonly statusCode: number = 404
}

/**
 * Another operation has the node
 */
export class BusyException extends RefusedException {
    public errno: string = 'E_BUSY'
}

/**
 * The node is the only server: without it there is no cluster
 */
export class OnlyServerException extends RefusedException {
    public errno: string = 'E_ONLY_SERVER'
}

/**
 * The plan that was accepted is not the one of now
 */
export class PlanChangedException extends RefusedException {
    public errno: string = 'E_PLAN_CHANGED'
}

/**
 * Something would be lost that was not accepted, or the name of the node was not given
 */
export class NotConfirmedException extends RefusedException {
    public errno: string = 'E_NOT_CONFIRMED'
}

/**
 * The choice is not one of those the operation offers now
 */
export class ChoiceException extends RefusedException {
    public errno: string = 'E_CHOICE'
}

/**
 * The operation has passed the step after which there is no way back, or never had one
 */
export class NotCancellableException extends RefusedException {
    public errno: string = 'E_NOT_CANCELLABLE'
}

/**
 * There is no room for the node on this host
 */
export class CapacityException extends RefusedException {
    public errno: string = 'E_CAPACITY'

    public readonly statusCode: number = 422
}

/**
 * The supervisor is not ready for it yet, or not any more
 */
export class NotNowException extends RefusedException {
    public errno: string = 'E_STARTING'

    public readonly statusCode: number = 503
}
