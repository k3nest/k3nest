import {useCallback, useState, type RefCallback} from 'react'

/**
 * The width of an element in steps: how many of the limits it has reached. It is drawn again only when a limit is passed
 */
export function useSteps(limits: readonly number[]): [RefCallback<HTMLElement>, number | undefined] {
    const [step, setStep] = useState<number>()
    const ref = useCallback((element: HTMLElement | null) => {
        if (!element) return
        const measure = (): void => setStep(limits.filter((limit: number) => element.clientWidth >= limit).length)
        measure()
        const observer: ResizeObserver = new ResizeObserver(measure)
        observer.observe(element)
        return () => observer.disconnect()
    }, [limits])
    return [ref, step]
}
