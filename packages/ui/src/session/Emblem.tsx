import {useId} from 'react'

/**
 * The mark in large. What lies between its tiles is cut out of them, and not painted in the colour of the ground as in BrandMark:
 * here it lies on glass
 */
export function Emblem() {
    const id: string = useId()
    return (
        <svg viewBox="2 2 20 20" aria-hidden>
            <defs>
                <mask id={`${id}back`}><path fill="#FFF" d="M0 0h24v24H0z"/><rect x="4.6" y="4.6" width="13.7" height="13.7" rx="3.8" fill="#000"/></mask>
                <mask id={`${id}middle`}><path fill="#FFF" d="M0 0h24v24H0z"/><rect x="8" y="8" width="14.6" height="14.6" rx="4.2" fill="#000"/></mask>
            </defs>
            <rect x="2" y="2" width="12.5" height="12.5" rx="3.2" fill="#C3C9D4" mask={`url(#${id}back)`}/>
            <rect x="5.8" y="5.8" width="11.3" height="11.3" rx="2.6" fill="#717988" mask={`url(#${id}middle)`}/>
            <rect x="9.2" y="9.2" width="12.2" height="12.2" rx="3" fill="var(--brand)"/>
            <g fill="var(--on-brand)"><circle cx="13" cy="17.6" r="1.5"/><circle cx="17.6" cy="17.6" r="1.5"/><circle cx="15.3" cy="13.4" r="1.5"/></g>
        </svg>
    )
}
