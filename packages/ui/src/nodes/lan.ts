import type {LanNetwork} from 'shared/lan'

/**
 * The addresses of the virtual machines in the local network
 */
export interface LanApi {
    /**
     * The networks the container is in
     */
    networks(signal?: AbortSignal): Promise<LanNetwork[]>
    /**
     * @param address none to take it away
     */
    set(node: string, address: string | undefined): Promise<unknown>
}

/**
 * What connects the container to the local network, with what only the person knows in angle brackets. The priority keeps the way to the
 * internet where it is: Docker goes by the names of the networks otherwise (seen, 2026-12-16)
 * @param names of what is to be filled in
 */
export const connectCommands = (names: { subnet: string, gateway: string, card: string, address: string, container: string }): string =>
    `docker network create -d macvlan --subnet <${names.subnet}> --gateway <${names.gateway}> -o parent=<${names.card}> k3nest-lan
docker network connect --gw-priority -1 --ip <${names.address}> k3nest-lan <${names.container}>`
