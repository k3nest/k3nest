/**
 * Tells an element where it begins, as --from, so that it can be as high as there is room below it. What stands above may come
 * later, or go, so it is looked at each time something around it gets another size
 * @param element
 * @returns what ends it: for a ref, or an effect
 */
export function belowHere(element: HTMLElement | null): (() => void) | undefined {
    if (!element) return undefined
    const observer: ResizeObserver = new ResizeObserver(() => {
        if (element.checkVisibility()) element.style.setProperty('--from', `${Math.round(element.getBoundingClientRect().top + scrollY)}px`)
    })
    for (let around: HTMLElement | null = element.parentElement; around; around = around.parentElement) observer.observe(around)
    return () => observer.disconnect()
}
