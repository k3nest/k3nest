/**
 * Put a text on the clipboard. Browsers give the new way to pages over HTTPS and of the machine itself only; k3nest is mostly
 * opened over HTTP from another one, where the old way has to do
 * @returns whether it is there
 */
export async function copyText(text: string): Promise<boolean> {
    try {
        if (navigator.clipboard) {
            await navigator.clipboard.writeText(text)
            return true
        }
    } catch {
        //Not allowed here: the old way may be
    }
    const before: Element | null = document.activeElement
    const area: HTMLTextAreaElement = document.createElement('textarea')
    area.value = text
    area.readOnly = true
    area.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0'
    //In an open window the focus may not leave it, so the text goes where the focus is
    ;(before?.closest('[role="dialog"], [role="menu"]') ?? document.body).append(area)
    try {
        area.focus({preventScroll: true})
        area.select()
        area.setSelectionRange(0, text.length)
        return document.execCommand('copy')
    } catch {
        return false
    } finally {
        area.remove()
        if (before instanceof HTMLElement) before.focus({preventScroll: true})
    }
}
