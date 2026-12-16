import type {MachineIntroduction, MachineOrder, Plan} from 'shared'

/**
 * External machines, where the supervisor has nodes. The password or key of an order goes from the fields into the requests
 * and nowhere else
 */
export interface MachinesApi {
    /**
     * The host key a machine shows, before anything is sent to it
     */
    introduce(host: string, port: number, signal?: AbortSignal): Promise<MachineIntroduction>
    /**
     * What adding it would do: it is entered with what was given, read and left as it was
     */
    plan(order: MachineOrder, signal?: AbortSignal): Promise<Plan>
    add(order: MachineOrder, plan: string): Promise<void>
}
