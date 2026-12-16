/**
 * An IPv4 address, nothing else
 */
export const LAN_ADDRESS: RegExp = /^((25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(?!$)|$)){4}$/

/**
 * A network of Docker that the container is in
 */
export interface LanNetwork {
    /**
     * Such as 192.168.1.0/24
     */
    subnet: string
    /**
     * The address of the container in it
     */
    own: string
    /**
     * A bridge of Docker: only the host itself gets there
     */
    internal: boolean
}
