import type {TailnetTest, TailnetView} from 'shared/tailnet'

/**
 * What the page sends: the key of the API only when a new one was typed
 */
export interface TailnetInput {
    url: string
    name: string
    key?: string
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
}

/**
 * The input as it is sent: the key only where one was typed
 */
export const inputOf = (url: string, name: string, key: string): TailnetInput => ({url: url.trim(), name: name.trim(), ...key.trim() ? {key: key.trim()} : {}})

export const sameInput = (one: TailnetInput | undefined, other: TailnetInput): boolean => !!one && one.url === other.url && one.name === other.name && one.key === other.key
