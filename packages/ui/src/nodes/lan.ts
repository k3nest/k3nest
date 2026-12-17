import {useEffect, useState} from 'react'
import type {Reason} from 'shared'
import type {LanNetwork} from 'shared/lan'
import {reasonOf} from '../api/http'
import {orders, usePermission} from '../data/store'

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

const NONE: readonly LanNetwork[] = []

/**
 * The networks in which a virtual machine can have an address. None while it is not known, for who may not give one, and where the
 * container is in no other network than that of Docker: then the pages offer no address
 * @returns the reason, when they could not be read
 */
export function useLanNetworks(): { networks: readonly LanNetwork[], reason?: Reason } {
    const [networks, setNetworks] = useState<readonly LanNetwork[]>(NONE)
    const [reason, setReason] = useState<Reason>()
    const api: LanApi | undefined = orders().lan
    const may: boolean = usePermission('settings.network')
    useEffect(() => {
        if (!api || !may) return
        const stop: AbortController = new AbortController()
        api.networks(stop.signal).then((all: LanNetwork[]) => setNetworks(all.filter(({internal}: LanNetwork) => !internal)), (error: unknown) => stop.signal.aborted || setReason(reasonOf(error)))
        return () => stop.abort()
    }, [api, may])
    return {networks, reason}
}
