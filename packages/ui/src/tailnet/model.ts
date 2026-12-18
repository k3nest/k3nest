import type {Plan} from 'shared'
import type {HeadscaleOrder, TailnetExport, TailnetTest, TailnetView} from 'shared/tailnet'

/**
 * What the page sends: the key of the API only when a new one was typed
 */
export interface TailnetInput {
    url: string
    /**
     * Only where somebody gave one
     */
    name?: string
    key?: string
    /**
     * The certificate its own one comes from, where that is not one every system knows
     */
    authority?: string
}

/**
 * The network of the external nodes, where the supervisor has one
 */
export interface TailnetApi {
    view(signal?: AbortSignal): Promise<TailnetView>
    /**
     * What the settings would give, changing nothing
     */
    test(input: TailnetInput, signal?: AbortSignal): Promise<TailnetTest>
    /**
     * Take the settings: the container joins in the background
     */
    set(input: TailnetInput): Promise<TailnetView>
    retry(): Promise<TailnetView>
    /**
     * Leave the network and forget the settings and the key
     */
    forget(): Promise<TailnetView>
    /**
     * What connects another k3nest to the network, shown this once
     */
    export(): Promise<TailnetExport>
    /**
     * What installing headscale on a host would do, changing nothing there
     */
    planHost(order: HeadscaleOrder): Promise<Plan>
    /**
     * @param order
     * @param plan the hash of the one that was shown
     */
    installHost(order: HeadscaleOrder, plan: string): Promise<void>
}

/**
 * The input as it is sent: the key only where one was typed
 */
export const inputOf = (url: string, name: string, key: string, authority: string = ''): TailnetInput => ({url: url.trim(), ...name.trim() ? {name: name.trim()} : {}, ...key.trim() ? {key: key.trim()} : {}, ...authority.trim() ? {authority: `${authority.trim()}\n`} : {}})

export const sameInput = (one: TailnetInput | undefined, other: TailnetInput): boolean => !!one && one.url === other.url && one.name === other.name && one.key === other.key && one.authority === other.authority
