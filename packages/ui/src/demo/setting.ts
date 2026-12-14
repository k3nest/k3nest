import {useSyncExternalStore} from 'react'
import type {SampleOptions} from 'shared/samples'

/**
 * What the demonstration shows. Every part can be given in the address, such as ?demo-n=300&demo-scene=lostNode
 */
export interface Setting {
    n: number
    scene: SampleOptions['scene']
    layers: boolean
    link: 'up' | 'browser' | 'api'
    /**
     * Whether things change while one looks
     */
    live: boolean
    /**
     * Whether the panel is there: without it the pictures are those of the product
     */
    panel: boolean
}

const KEY: string = 'k3nest.demo.1'
const DEFAULT: Setting = {n: 50, scene: 'usual', layers: true, link: 'up', live: true, panel: true}
const SCENES: readonly string[] = ['calm', 'usual', 'everything', 'lostNode']
const listeners: Set<() => void> = new Set()
let current: Setting | undefined

function read(): Setting {
    let stored: Partial<Setting> = {}
    try {
        stored = JSON.parse(sessionStorage.getItem(KEY) ?? '{}') as Partial<Setting>
    } catch {
        //Then it starts with the usual
    }
    const query: URLSearchParams = new URLSearchParams(location.search)
    const given = (key: keyof Setting): string | null => query.get(`demo-${key}`)
    const n: number = Number(given('n') ?? NaN)
    const scene: string | null = given('scene')
    const link: string | null = given('link')
    return {
        ...DEFAULT, ...stored,
        ...Number.isInteger(n) && n >= 0 && n <= 1000 ? {n} : {},
        ...scene && SCENES.includes(scene) ? {scene: scene as Setting['scene']} : {},
        ...given('layers') ? {layers: given('layers') !== '0'} : {},
        ...link === 'up' || link === 'browser' || link === 'api' ? {link} : {},
        ...given('live') ? {live: given('live') !== '0'} : {},
        ...given('panel') ? {panel: given('panel') !== '0'} : {}
    }
}

export function setting(): Setting {
    return current ??= read()
}

export function change(next: Partial<Setting>): void {
    current = {...setting(), ...next}
    try {
        sessionStorage.setItem(KEY, JSON.stringify(current))
    } catch {
        //It holds until the page is closed
    }
    for (const listener of listeners) listener()
}

export function onSetting(listener: () => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
}

export function useSetting(): Setting {
    return useSyncExternalStore(onSetting, setting, () => DEFAULT)
}
