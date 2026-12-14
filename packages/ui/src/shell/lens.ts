import {useSyncExternalStore} from 'react'

/*
 * Looking at the page through one node: what runs on it stays, the rest fades. One rule for the whole page does it, so that
 * three hundred tiles need not be drawn again while the pointer goes over the nodes
 */
let lens: string | undefined
/**
 * Chosen to stay, not only while the pointer is there
 */
let fixed: boolean = false
let sheet: CSSStyleSheet | undefined
const listeners: Set<() => void> = new Set()

export function setLens(node: string | undefined, stay: boolean = false): void {
    if (!stay && fixed) return
    fixed = stay && !!node
    lens = node
    if (!sheet) {
        sheet = new CSSStyleSheet()
        document.adoptedStyleSheets.push(sheet)
    }
    const name: string = node ? CSS.escape(node) : ''
    sheet.replaceSync(node ? `
        [data-nodes]:not([data-nodes~="${name}"]) { opacity: .28 }
        [data-nodes] [data-node]:not([data-node="${name}"]) { opacity: .22 }
        [data-node="${name}"][data-cell="ok"] { background: var(--accent-text) }
        [data-only="${name}"] [data-tile] { box-shadow: inset 0 0 0 1.5px var(--accent-text) !important }
        :is([data-form="row"], [data-form="short"])[data-only="${name}"] [data-tile] { box-shadow: inset 3px 0 0 var(--accent-text) !important }
    ` : '')
    for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
}

/**
 * The node that was chosen to stay, not the one the pointer is on
 */
export function useLens(): string | undefined {
    return useSyncExternalStore(subscribe, () => fixed ? lens : undefined, () => undefined)
}
