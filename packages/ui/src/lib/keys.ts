import {useEffect, useRef} from 'react'
import {look} from './look'

/**
 * Whether something is being typed, or a dialog is open: then single keys belong to it
 */
export function typing(target: EventTarget | null): boolean {
    return target instanceof Element && (target.matches('input, textarea, select, [contenteditable=""], [contenteditable="true"]') || !!target.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'))
}

/**
 * Calls back for a key pressed anywhere on the page. mod+k is Command K, or Ctrl K. Single keys can be switched off
 */
export function useKey(combination: string, act: () => void): void {
    const latest = useRef(act)
    useEffect(() => {
        latest.current = act
    })
    useEffect(() => {
        const mod: boolean = combination.startsWith('mod+')
        const key: string = mod ? combination.slice(4) : combination
        const listen = (event: KeyboardEvent): void => {
            if (event.defaultPrevented || event.isComposing || event.key.toLowerCase() !== key.toLowerCase()) return
            if (mod !== (event.metaKey || event.ctrlKey) || event.altKey) return
            //In a terminal Ctrl K clears the line, and so on: only Command is left to the page
            if (event.ctrlKey && event.target instanceof Element && event.target.closest('[data-terminal]')) return
            if (!mod && (typing(event.target) || !look().keys && key.length === 1)) return
            event.preventDefault()
            latest.current()
        }
        addEventListener('keydown', listen)
        return () => removeEventListener('keydown', listen)
    }, [combination])
}
