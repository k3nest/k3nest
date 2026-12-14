import s from './Shell.module.css'

/**
 * A stand-in for the logo, which is not final: a stack of machines, the front one in the colour of the brand
 */
export function BrandMark({size = 24}: { size?: number }) {
    return (
        <svg width={size} height={size} viewBox="0 0 24 24" className={s.mark} aria-hidden>
            <rect x="2" y="2" width="12.5" height="12.5" rx="3.2" fill="var(--line-2)"/>
            <rect x="5.2" y="5.2" width="12.5" height="12.5" rx="3.2" fill="var(--off)" stroke="var(--page)" strokeWidth="1.2"/>
            <rect x="8.6" y="8.6" width="13.4" height="13.4" rx="3.6" fill="var(--brand)" stroke="var(--page)" strokeWidth="1.2"/>
            <g fill="var(--on-brand)">
                <circle cx="13" cy="17.6" r="1.5"/>
                <circle cx="17.6" cy="17.6" r="1.5"/>
                <circle cx="15.3" cy="13.4" r="1.5"/>
            </g>
        </svg>
    )
}
