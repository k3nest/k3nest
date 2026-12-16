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
 * It is a machine of somebody: k3nest neither starts nor rebuilds it, and it has no serial line here
 */
export class ExternalMachineException extends RefusedException {
    public errno: string = 'E_EXTERNAL'
}

/**
 * External nodes are members of the network: without it they are cut off
 */
export class TailnetInUseException extends RefusedException {
    public errno: string = 'E_TAILNET_IN_USE'
}

/**
 * There is no cluster yet: nobody has added a server
 */
export class NoServerException extends RefusedException {
    public errno: string = 'E_NO_SERVER'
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
 * The ranges for a new cluster are none, or have addresses in common
 */
export class RangesException extends RefusedException {
    public errno: string = 'E_RANGES'

    public readonly statusCode: number = 400
}

/**
 * A change of the structure lacks what belongs to its kind
 */
export class IncompleteChangeException extends RefusedException {
    public errno: string = 'E_INVALID_VALUE'

    public readonly statusCode: number = 400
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

/**
 * The container is in no network that has the address
 */
export class LanNetworkException extends RefusedException {
    public errno: string = 'E_LAN_NETWORK'
}

/**
 * The address means the network itself, all in it, or the container
 */
export class LanReservedException extends RefusedException {
    public errno: string = 'E_LAN_RESERVED'
}

/**
 * Somebody has the address already
 */
export class LanTakenException extends RefusedException {
    public errno: string = 'E_LAN_TAKEN'
}

/**
 * The control server gives the relays of Tailscale itself, which k3nest never uses
 */
export class OfficialRelaysException extends RefusedException {
    public errno: string = 'E_OFFICIAL_RELAYS'
}

/**
 * tailscale did not join the network, or tailscaled does not answer
 */
export class TailnetJoinException extends RefusedException {
    public errno: string = 'E_TAILNET_JOIN'
}

/**
 * The network of the external nodes is not set, or cannot be used here
 */
export class TailnetUnsetException extends RefusedException {
    public errno: string = 'E_TAILNET_UNSET'
}
