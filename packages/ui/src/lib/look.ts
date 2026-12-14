import {useSyncExternalStore} from 'react'
import {LOOK_KEY} from './lookScript'

export type Theme = 'system' | 'light' | 'dark'
export type Language = 'zh' | 'en'

/**
 * How the person wants the UI to look. It belongs to the browser, not to the account
 */
export interface Look {
    theme: Theme
    /**
     * Without it, the language of the browser
     */
    language?: Language
    transparency: boolean
    /**
     * Whether single keys work, such as / and ?
     */
    keys: boolean
}

const DEFAULT: Look = {theme: 'system', transparency: true, keys: true}
const listeners: Set<() => void> = new Set()
let current: Look | undefined

function read(): Look {
    try {
        return {...DEFAULT, ...JSON.parse(localStorage.getItem(LOOK_KEY) ?? '{}') as Partial<Look>}
    } catch {
        return DEFAULT
    }
}

export function look(): Look {
    return current ??= read()
}

export function setLook(change: Partial<Look>): void {
    current = {...look(), ...change}
    try {
        localStorage.setItem(LOOK_KEY, JSON.stringify(current))
    } catch {
        //A browser that stores nothing keeps it until the page is closed
    }
    apply(current)
    for (const listener of listeners) listener()
}

export function useLook(): Look {
    return useSyncExternalStore((listener: () => void) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
    }, look, () => DEFAULT)
}

export function languageOf(wanted: Look): Language {
    return wanted.language ?? (navigator.languages.find((tag: string) => /^(zh|en)/i.test(tag))?.toLowerCase().startsWith('zh') ? 'zh' : 'en')
}

function apply(wanted: Look): void {
    const root: DOMStringMap = document.documentElement.dataset
    if (wanted.theme === 'system') delete root.theme
    else root.theme = wanted.theme
    if (wanted.transparency) delete root.transparency
    else root.transparency = 'off'
    document.documentElement.lang = languageOf(wanted) === 'zh' ? 'zh-CN' : 'en'
}
